import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSessionPoolerUrl,
  copyRowCounts,
} from "@/scripts/production-backup.mjs";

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

test("database URL cannot override TLS settings or the validated endpoint", () => {
  const ref = "abcdefghijklmnopqrst";
  const base = `postgresql://postgres.${ref}:pw@aws-0-us-west-2.pooler.supabase.com:5432/postgres`;
  for (const query of [
    "sslmode=disable",
    "sslmode=require",
    "ssl=0",
    "sslrootcert=/tmp/ca",
    "sslcert=/tmp/cert",
    "sslkey=/tmp/key",
    "sslnegotiation=direct",
    "uselibpqcompat=true",
    "host=example.com",
    "hostaddr=127.0.0.1",
    "port=6543",
    "user=other",
    "application_name=backup&%73slmode=disable",
  ]) {
    assert.throws(() => assertSessionPoolerUrl(`${base}?${query}`, ref), /must not override/);
  }
  assert.doesNotThrow(() => assertSessionPoolerUrl(`${base}?application_name=backup`, ref));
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
