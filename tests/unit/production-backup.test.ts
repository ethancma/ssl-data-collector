import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";

import {
  assertSessionPoolerUrl,
  copyRowCounts,
  objectPath,
} from "@/scripts/production-backup.mjs";

test("Storage paths stay inside the backup directory", () => {
  assert.equal(
    objectPath("/tmp/backup", "health_observations/42/image.jpg"),
    path.join("/tmp/backup", "health_observations/42/image.jpg"),
  );
  assert.throws(() => objectPath("/tmp/backup", "../outside.jpg"));
  assert.throws(() => objectPath("/tmp/backup", "/outside.jpg"));
});

test("database URL must be the expected project's session pooler", () => {
  const ref = "abcdefghijklmnopqrst";
  assert.doesNotThrow(() =>
    assertSessionPoolerUrl(`postgresql://postgres.${ref}:pw@aws-0-us-west-2.pooler.supabase.com:5432/postgres`, ref),
  );
  for (const url of [
    `postgresql://postgres.${ref}:pw@aws-0-us-west-2.pooler.supabase.com:6543/postgres`,
    `postgresql://postgres.otherproject:pw@aws-0-us-west-2.pooler.supabase.com:5432/postgres`,
    `postgresql://postgres:pw@db.${ref}.supabase.co:5432/postgres`,
  ]) {
    assert.throws(() => assertSessionPoolerUrl(url, ref));
  }
});

test("row counts come from COPY blocks, including empty tables", async () => {
  const dump = [
    'COPY "auth"."users" ("id", "email") FROM stdin;',
    "1\ta@example.com",
    "2\tline\\nbreak@example.com",
    "\\.",
    'COPY "core"."tanks" ("id") FROM stdin;',
    "\\.",
    "SELECT pg_catalog.setval('\"core\".\"tanks_id_seq\"', 12, true);",
  ];
  assert.deepEqual(await copyRowCounts(dump), { "auth.users": 2, "core.tanks": 0 });
  await assert.rejects(copyRowCounts(['COPY "core"."tanks" ("id") FROM stdin;', "1"]));
});
