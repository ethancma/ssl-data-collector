import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import pg from "pg";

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
  for (const [name] of endpoint.searchParams) {
    const option = name.toLowerCase();
    if (
      option.startsWith("ssl") ||
      ["uselibpqcompat", "host", "hostaddr", "port", "user"].includes(option)
    ) {
      throw new Error("SUPABASE_DB_URL must not override TLS or connection endpoint options.");
    }
  }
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

async function readMigrations(dbUrl) {
  const db = new pg.Client({
    connectionString: dbUrl,
    ssl: { ca: await readFile(SUPABASE_CA_PATH, "utf8"), rejectUnauthorized: true },
    connectionTimeoutMillis: 15_000,
  });
  await db.connect();
  try {
    const result = await db.query(
      "select version from supabase_migrations.schema_migrations order by version",
    );
    return result.rows.map((row) => row.version);
  } finally {
    await db.end();
  }
}

// The CI key can only upload, so integrity rests on B2 checking Content-MD5.
async function upload(encryptedFile, config, secrets) {
  const sha256 = await sha256File(encryptedFile);
  const key = `${config.date}/${config.runId}.tar.gz.age`;
  const endpoint = `https://s3.${config.region}.backblazeb2.com`;
  // Object Lock buckets expect Content-MD5 on upload.
  const md5 = createHash("md5").update(await readFile(encryptedFile)).digest("base64");
  await run(
    "aws",
    [
      "s3api",
      "put-object",
      "--bucket",
      config.bucket,
      "--key",
      key,
      "--body",
      encryptedFile,
      "--content-md5",
      md5,
      "--metadata",
      `sha256=${sha256}`,
      "--endpoint-url",
      endpoint,
    ],
    secrets,
  );
  return key;
}

async function main() {
  const projectRef = requiredEnv("SUPABASE_PROJECT_REF");
  const dbUrl = requiredEnv("SUPABASE_DB_URL");
  assertSessionPoolerUrl(dbUrl, projectRef);

  const recipient = requiredEnv("AGE_RECIPIENT");
  if (!recipient.startsWith("age1")) throw new Error("AGE_RECIPIENT is not an age public recipient.");

  const region = requiredEnv("B2_REGION");
  const bucket = requiredEnv("B2_BUCKET");
  if (!/^[a-z]+-[a-z]+-\d{3}$/.test(region)) {
    throw new Error("B2_REGION must be a Backblaze region such as us-west-004.");
  }
  if (!/^[a-z0-9][a-z0-9.-]{4,61}[a-z0-9]$/.test(bucket)) {
    throw new Error("B2_BUCKET must be a valid bucket name.");
  }
  const secrets = [
    dbUrl,
    requiredEnv("AWS_ACCESS_KEY_ID"),
    requiredEnv("AWS_SECRET_ACCESS_KEY"),
  ];
  const config = {
    region,
    bucket,
    date: new Date().toISOString().slice(0, 10),
    runId: `${requiredEnv("GITHUB_RUN_ID")}-${requiredEnv("GITHUB_RUN_ATTEMPT")}`,
  };

  const workspace = await mkdtemp(path.join(os.tmpdir(), "ssl-data-backup-"));
  const archivePath = `${workspace}.tar.gz`;
  const encryptedPath = `${archivePath}.age`;

  try {
    const migrations = await readMigrations(dbUrl);
    const database = await createDatabaseDumps(workspace, dbUrl, secrets);
    if ((await readMigrations(dbUrl)).join() !== migrations.join()) {
      throw new Error("Migrations changed while dumping; run the backup again.");
    }

    const manifest = {
      formatVersion: 3,
      createdAt: new Date().toISOString(),
      projectRef,
      latestMigration: migrations.at(-1) ?? null,
      migrations,
      databaseDumps: database.records,
      rowCounts: database.rowCounts,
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
    console.log(`Encrypted backup uploaded: ${key}`);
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
