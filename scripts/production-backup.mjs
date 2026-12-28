import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { createClient } from "@supabase/supabase-js";

const PAGE_SIZE = 100;
// Supabase's pooler certificate chains to this private root, which Node does not trust by default.
const SUPABASE_CA_PATH = fileURLToPath(new URL("./supabase-ca-2021.crt", import.meta.url));

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function redact(value, secrets) {
  return secrets.reduce(
    (result, secret) => result.replaceAll(secret, "[REDACTED]"),
    value,
  );
}

function run(command, args, secrets) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout = (stdout + chunk).slice(-64_000);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-64_000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(stdout.trim());
        return;
      }
      const details = redact(stderr || stdout, secrets);
      reject(new Error(`${command} exited with code ${code}.${details ? `\n${details}` : ""}`));
    });
  });
}

async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

export function assertSessionPoolerUrl(dbUrl, projectRef) {
  const endpoint = new URL(dbUrl);
  if (
    !["postgres:", "postgresql:"].includes(endpoint.protocol) ||
    !endpoint.hostname.endsWith(".pooler.supabase.com") ||
    decodeURIComponent(endpoint.username) !== `postgres.${projectRef}` ||
    endpoint.port !== "5432"
  ) {
    throw new Error(
      "SUPABASE_DB_URL must be the expected project's session pooler URL (port 5432).",
    );
  }
}

export function objectPath(root, storagePath) {
  if (
    !storagePath ||
    storagePath.startsWith("/") ||
    storagePath.split("/").some((part) => part === "." || part === "..")
  ) {
    throw new Error("Unsafe Storage object path encountered.");
  }
  const resolvedRoot = path.resolve(root);
  const resolvedPath = path.resolve(resolvedRoot, storagePath);
  if (!resolvedPath.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error("Storage object path escapes backup directory.");
  }
  return resolvedPath;
}

// Counts rows per table from the COPY blocks of a pg_dump data file, so the
// manifest matches the dump exactly. COPY text format escapes newlines, so each
// data line is one row.
export async function copyRowCounts(lines) {
  const counts = {};
  let table = null;
  for await (const line of lines) {
    if (table) {
      if (line === "\\.") table = null;
      else counts[table] += 1;
      continue;
    }
    const match = /^COPY (\S+) .*FROM stdin;$/.exec(line);
    if (match) {
      table = match[1].replaceAll('"', "");
      counts[table] = 0;
    }
  }
  if (table) throw new Error("Data dump ends inside a COPY block.");
  return counts;
}

async function listStorageObjects(storage, prefix = "") {
  const items = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await storage
      .from("attachments")
      .list(prefix, {
        limit: PAGE_SIZE,
        offset,
        sortBy: { column: "name", order: "asc" },
      });
    if (error) throw new Error(`Could not list attachments Storage: ${error.message}`);

    for (const item of data ?? []) {
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.id === null && item.metadata === null) {
        items.push(...(await listStorageObjects(storage, name)));
      } else {
        items.push(name);
      }
    }

    if ((data?.length ?? 0) < PAGE_SIZE) break;
  }
  return items.sort();
}

async function copyStorageObjects(storage, names, destination) {
  const records = [];
  for (const name of names) {
    const { data, error } = await storage.from("attachments").download(name);
    if (error) {
      throw new Error(`Could not download an attachment Storage object: ${error.message}`);
    }

    const outputPath = objectPath(destination, name);
    await mkdir(path.dirname(outputPath), { recursive: true, mode: 0o700 });
    await writeFile(outputPath, Buffer.from(await data.arrayBuffer()), { mode: 0o600 });
    records.push({
      path: name,
      size: (await stat(outputPath)).size,
      sha256: await sha256File(outputPath),
    });
  }
  return records;
}

// roles.sql and schema.sql are reference copies for drift checks; a restore
// rebuilds structure from migrations and loads data.sql (docs/backup-recovery.md).
async function createDatabaseDumps(workspace, dbUrl, secrets) {
  const dumpDirectory = path.join(workspace, "database");
  await mkdir(dumpDirectory, { mode: 0o700 });
  const dumps = {
    "roles.sql": ["--role-only"],
    "schema.sql": [],
    "data.sql": [
      "--data-only",
      "--use-copy",
      // Vector-bucket tables are unused and not writable by postgres, so a restore would fail on them.
      "--exclude",
      "storage.buckets_vectors,storage.vector_indexes",
    ],
  };
  const records = {};
  for (const [filename, flags] of Object.entries(dumps)) {
    const fullPath = path.join(dumpDirectory, filename);
    await run(
      "npx",
      ["--no-install", "supabase", "db", "dump", "--db-url", dbUrl, ...flags, "--file", fullPath],
      secrets,
    );
    records[filename] = {
      size: (await stat(fullPath)).size,
      sha256: await sha256File(fullPath),
    };
  }
  const rowCounts = await copyRowCounts(
    readline.createInterface({
      input: createReadStream(path.join(dumpDirectory, "data.sql")),
      crlfDelay: Infinity,
    }),
  );
  return { records, rowCounts };
}

async function upload(encryptedFile, config, secrets) {
  const size = (await stat(encryptedFile)).size;
  const sha256 = await sha256File(encryptedFile);
  const key = `${config.date}/${config.runId}.tar.gz.age`;
  const endpoint = `https://${config.accountId}.r2.cloudflarestorage.com`;
  await run(
    "aws",
    [
      "s3",
      "cp",
      encryptedFile,
      `s3://${config.bucket}/${key}`,
      "--endpoint-url",
      endpoint,
      "--only-show-errors",
      "--metadata",
      `sha256=${sha256}`,
    ],
    secrets,
  );

  const head = JSON.parse(
    await run(
      "aws",
      [
        "s3api",
        "head-object",
        "--bucket",
        config.bucket,
        "--key",
        key,
        "--endpoint-url",
        endpoint,
        "--output",
        "json",
      ],
      secrets,
    ),
  );
  if (Number(head.ContentLength) !== size || head.Metadata?.sha256 !== sha256) {
    throw new Error("Uploaded R2 object does not match the local encrypted archive.");
  }
  return key;
}

async function main() {
  const projectRef = requiredEnv("SUPABASE_PROJECT_REF");
  const dbUrl = requiredEnv("SUPABASE_DB_URL");
  assertSessionPoolerUrl(dbUrl, projectRef);

  const recipient = requiredEnv("AGE_RECIPIENT");
  if (!recipient.startsWith("age1")) throw new Error("AGE_RECIPIENT is not an age public recipient.");

  const accountId = requiredEnv("R2_ACCOUNT_ID");
  const bucket = requiredEnv("R2_BUCKET");
  if (!/^[a-f0-9]{32}$/.test(accountId)) {
    throw new Error("R2_ACCOUNT_ID must be a 32-character Cloudflare account ID.");
  }
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error("R2_BUCKET must be a valid bucket name.");
  }
  const secrets = [
    dbUrl,
    requiredEnv("SUPABASE_SECRET_KEY"),
    requiredEnv("AWS_ACCESS_KEY_ID"),
    requiredEnv("AWS_SECRET_ACCESS_KEY"),
  ];
  const config = {
    accountId,
    bucket,
    date: new Date().toISOString().slice(0, 10),
    runId: `${requiredEnv("GITHUB_RUN_ID")}-${requiredEnv("GITHUB_RUN_ATTEMPT")}`,
  };

  const workspace = await mkdtemp(path.join(os.tmpdir(), "ssl-data-backup-"));
  const archivePath = `${workspace}.tar.gz`;
  const encryptedPath = `${archivePath}.age`;

  try {
    const supabase = createClient(`https://${projectRef}.supabase.co`, process.env.SUPABASE_SECRET_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const buckets = await supabase.storage.listBuckets();
    if (buckets.error) {
      throw new Error(`Could not read Storage bucket metadata: ${buckets.error.message}`);
    }
    const attachmentBucket = buckets.data?.find((item) => item.id === "attachments");
    if (!attachmentBucket || attachmentBucket.public) {
      throw new Error("The private attachments bucket is missing or unexpectedly public.");
    }

    const database = await createDatabaseDumps(workspace, dbUrl, secrets);

    const db = new pg.Client({
      connectionString: dbUrl,
      ssl: { ca: await readFile(SUPABASE_CA_PATH, "utf8"), rejectUnauthorized: true },
      connectionTimeoutMillis: 15_000,
    });
    await db.connect();
    let migrations;
    let attachmentPaths;
    try {
      migrations = (
        await db.query("select version from supabase_migrations.schema_migrations order by version")
      ).rows.map((row) => row.version);
      attachmentPaths = (
        await db.query("select storage_path from core.attachments order by storage_path")
      ).rows.map((row) => row.storage_path);
    } finally {
      await db.end();
    }

    // Objects are listed after rows are read, so an upload that stores its object
    // before its row cannot fail this check mid-backup.
    const attachmentDirectory = path.join(workspace, "attachments");
    await mkdir(attachmentDirectory, { mode: 0o700 });
    const objects = await copyStorageObjects(
      supabase.storage,
      await listStorageObjects(supabase.storage),
      attachmentDirectory,
    );
    const objectPaths = new Set(objects.map((record) => record.path));
    const missing = attachmentPaths.filter((storagePath) => !objectPaths.has(storagePath));
    if (missing.length > 0) {
      throw new Error(
        `${missing.length} attachment row(s) reference missing Storage objects; refusing to publish backup.`,
      );
    }

    const manifest = {
      formatVersion: 2,
      createdAt: new Date().toISOString(),
      projectRef,
      latestMigration: migrations.at(-1) ?? null,
      migrations,
      databaseDumps: database.records,
      rowCounts: database.rowCounts,
      attachmentRowCount: attachmentPaths.length,
      objects,
    };
    await writeFile(
      path.join(workspace, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { mode: 0o600 },
    );

    await run("tar", ["-czf", archivePath, "-C", workspace, "."], secrets);
    await chmod(archivePath, 0o600);
    await run("age", ["--encrypt", "--recipient", recipient, "--output", encryptedPath, archivePath], secrets);
    await chmod(encryptedPath, 0o600);
    const key = await upload(encryptedPath, config, secrets);
    console.log(`Encrypted backup uploaded and verified: ${key}`);
  } finally {
    await rm(workspace, { recursive: true, force: true });
    await rm(archivePath, { force: true });
    await rm(encryptedPath, { force: true });
  }
}

const invokedPath = process.argv[1] && path.resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Production backup failed: ${error.message}`);
    process.exitCode = 1;
  });
}
