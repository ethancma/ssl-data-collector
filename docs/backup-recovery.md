# Production Backup and Recovery

Production runs on Supabase Free, which has no platform backups. A GitHub Actions job
([workflow](../.github/workflows/production-backup.yml),
[script](../scripts/production-backup.mjs)) makes a daily encrypted backup and stores it
in a private Backblaze B2 bucket once enabled. Until the first restore drill below
passes, treat recovery as untested.

## What is backed up

| Item | Where it lives in the backup |
|---|---|
| All table data, including `auth` (accounts, identities, password hashes) and `storage` metadata | `database/data.sql` (`supabase db dump --data-only --use-copy`, minus the unused Storage vector tables) |
| `core`/`public` structure and custom roles, as a drift reference | `database/schema.sql`, `database/roles.sql` |
| Applied migration versions, per-table row counts, file hashes | `manifest.json` |

Not in the backup, because they live elsewhere:

- **Structure, triggers on `auth.users`, Storage policies, roles, the attachments
  bucket:** rebuilt from `supabase/migrations/` at the version in `manifest.json`.
- **Photo files** in the `attachments` bucket: not backed up for now. Uploads are
  disabled and the bucket is empty. Add a file backup before uploads are re-enabled.
- **Views:** defined in migrations; they hold no data of their own.
- **Settings to record by hand** (keep values in the password manager, never in git):
  Supabase Auth URL configuration, Google OAuth client, SMTP and email templates, the
  custom access token hook (`core.custom_access_token_hook`), Worker secrets, and DNS.

## How it runs

- Daily at 09:30 UTC (01:30 PST) from `main`, plus manual runs. GitHub emails the
  person who last edited the schedule when a scheduled run fails.
- The job refuses any database URL other than Production's session pooler.
- The archive is encrypted with `age` before upload. B2 rejects an upload whose
  Content-MD5 does not match. The CI key cannot read or delete; B2 handles retention.
- GitHub disables scheduled workflows after 60 days without repository activity.
  Re-enable it from the Actions tab if that happens.

## One-time setup (human)

1. **Encryption key.** Run `age-keygen -pq=false -o ssl-backup.key` (omit `-pq=false`
   on `age` older than 1.3; the runner's `age` cannot use post-quantum keys). Store the private key in the
   password manager and one offline copy, never in GitHub, CI, or B2. Without it, every
   backup is unreadable.
2. **Backblaze account.** Sign up (no payment method) in the US West region.
3. **B2 bucket.** Create a private bucket with:
   - Object Lock enabled, default retention 30 days in **Compliance** mode, so nobody
     (including a leaked key) can delete recent backups. A locked file's retention
     cannot be shortened, so check the number.
   - A custom lifecycle rule that hides files 90 days after upload and deletes them
     1 day after hiding.
4. **Application key.** Create a key limited to that bucket with only the
   `listBuckets,writeFiles` capabilities, so CI can upload but not read or delete. The
   master key does not work with the S3 API and must not be used in CI.
5. **GitHub environment.** Create the `production-backups` environment, restricted to
   `main`, with no required reviewers (scheduled jobs cannot wait for approval).
   - Variables: `AGE_RECIPIENT` (the `age1...` public key), `B2_REGION` (from the
     bucket endpoint, for example `us-west-004`), `B2_BACKUP_BUCKET`.
   - Secrets: `SUPABASE_DB_URL` (the Production **session pooler** URI from
     **Connect**, port 5432), `B2_KEY_ID`, `B2_APPLICATION_KEY`. Omit SSL and
     endpoint override query parameters from the database URI; the backup validates
     the endpoint and uses a pinned CA for its migration query.
6. Once the workflow is on `main`, set the repository variable
   `PRODUCTION_BACKUPS_ENABLED` to `true`. Run the workflow manually and confirm the
   object appears in B2. Then run the restore drill.

## Monthly offline copy

Download the newest `.tar.gz.age` object from B2 to an external drive. It stays
encrypted, so the drive is not sensitive. Keep at least the last three months.

## Restore

### Get and check a backup

Download the object from the Backblaze web console (**Browse Files**; folders are dates)
and save it as `~/Downloads/ssl-backup.tar.gz.age`.
On an access-controlled machine with `age`, save the private key from the password
manager to `~/ssl-backup.key`, then:

```sh
age --decrypt --identity ~/ssl-backup.key --output ~/ssl-restore.tar.gz ~/Downloads/ssl-backup.tar.gz.age
mkdir -m 700 ~/ssl-restore && tar -xzf ~/ssl-restore.tar.gz -C ~/ssl-restore
(cd ~/ssl-restore && shasum -a 256 database/*.sql)   # compare with databaseDumps in manifest.json
```

Decrypted files contain account emails and password hashes. Keep them out of the repo.
When done, delete `~/ssl-restore`, `~/ssl-restore.tar.gz`, and `~/ssl-backup.key`.
Run the remaining commands from the repository checkout.

### Restore into local Docker

Use this for drills, for finding lost rows, and before any Production repair. The local
`psql` runs inside the database container, so no Postgres client install is needed.

1. Check out the commit whose newest file in `supabase/migrations/` matches
   `latestMigration` in `manifest.json`.
2. Match local service versions to Production. Local Auth and Storage must be at least
   as new as Production, or the load fails on a missing column. `link` only refreshes the
   version files in the local Supabase CLI cache; it changes nothing remote.

   ```sh
   npx supabase stop --no-backup
   npx supabase link --project-ref bqylxmsifagnztxhixyl
   npx supabase start -x logflare,vector   # analytics is not needed
   ```

   If the database fails its health check with "No space left on device", free Docker
   disk (`docker builder prune` and `docker image prune -a`), then start again.

3. Rebuild structure, then load the data in one transaction. This clears the rows that
   migrations seed, and turns off triggers and foreign-key checks during the load:

   ```sh
   npx supabase db reset --local --no-seed
   docker exec -i supabase_db_ssl-data-collection \
     psql "postgresql://postgres:postgres@127.0.0.1:5432/postgres" \
     --single-transaction -v ON_ERROR_STOP=1 \
     -c "set session_replication_role = replica" \
     -c "do \$\$ declare t text; begin for t in select format('%I.%I', schemaname, tablename) from pg_tables where schemaname in ('core', 'public') loop execute 'truncate ' || t || ' cascade'; end loop; end \$\$" \
     -c "delete from storage.buckets" \
     -f - < ~/ssl-restore/database/data.sql
   ```

4. Check the restore against `manifest.json` with the row-count query under
   [Verify](#verify).
5. To use the app on the restored data, start your own server (not the one on port 3000):

   ```sh
   NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 \
   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<publishable key from npx supabase status> \
   SUPABASE_SECRET_KEY=<secret key from npx supabase status> \
   NEXT_PUBLIC_SITE_URL=http://127.0.0.1:3001 \
   npx next dev -p 3001 -H 127.0.0.1
   ```

   Sign in with your own email and password; restored hashes keep passwords working.
   Google sign-in is not configured locally. To use a Google-only account, give it a
   password in the **local** database only:

   ```sh
   docker exec supabase_db_ssl-data-collection psql "postgresql://postgres:postgres@127.0.0.1:5432/postgres" \
     -c "update auth.users set encrypted_password = crypt('<local-only password>', gen_salt('bf')) where email = '<you>'"
   ```

6. When finished, wipe the real data with `npx supabase db reset --local` and delete the
   decrypted files.

### When Production data goes wrong

1. **Stop the damage.** If a person, account, or bad release is still changing data,
   ban the account in the Supabase dashboard or roll back the Worker
   ([rollback](workers-deployment.md#rollback)). For one or two wrong entries, try the app's
   History restore first and stop if it fixes them.
2. **Save the current state.** Run the backup workflow manually (Actions → Production
   backup → Run workflow). Confirm it succeeds and the object appears in B2 before
   proceeding. Object Lock keeps this pre-repair recovery point for 30 days.
3. **Restore locally.** Pick the newest backup from before the problem and follow
   [Restore into local Docker](#restore-into-local-docker). Find the lost or changed rows.
4. **Generate repair SQL from the local copy.** For lost rows, this prints one insert
   per row and skips rows Production still has:

   ```sh
   docker exec supabase_db_ssl-data-collection psql "postgresql://postgres:postgres@127.0.0.1:5432/postgres" -At -c \
     "select format('insert into core.feeding_logs select * from json_populate_record(null::core.feeding_logs, %L) on conflict (id) do nothing;', row_to_json(t)) from core.feeding_logs t where <condition>" \
     > ~/ssl-restore/repair.sql
   ```

   Insert parent rows before children, for example `animals` before `feeding_logs`.
   For changed rows, write `update` statements by hand. `core.invitations` and
   `core.operational_log_audit` use `generated always` ids, so add
   `overriding system value` after the table name for those.
5. **Apply it to Production (human only).** Read `~/ssl-restore/repair.sql`, then run it in the
   Supabase SQL editor inside `begin; … commit;`. Check the affected rows and counts in
   the app. Delete `repair.sql`.

Never load a whole backup over Production. Use a full restore only when the project
itself is lost or unusable.

### Full restore into a new project

Free allows two active projects, so pause the Dev project first if both are in use.
The steps match the local restore, aimed at a new hosted project.

1. Check out the commit that matches `latestMigration`, as in the local restore.
2. Create a project in `us-west-2`, then build its structure from migrations. Linking
   points this checkout at the new project; link back to Production afterwards.

   ```sh
   npx supabase link --project-ref <new-ref>
   npx supabase db push
   ```

3. Load the data with the step 3 command from the local restore. Replace
   `docker exec -i … psql "postgresql://…"` with `psql "<new session pooler URL>"`
   (Postgres 17 client, for example `brew install libpq`), and
   `-f - < ~/ssl-restore/database/data.sql` with `-f ~/ssl-restore/database/data.sql`.
4. In the dashboard, re-enter the hand-recorded settings: Auth URLs, Google OAuth
   (reuse the same client so Google sign-ins keep working), SMTP, and the custom access
   token hook. Existing passwords keep working because their hashes are restored.
5. Update the Worker secrets with the new project's URL and keys, redeploy, and replace
   the old project ref in the backup workflow.
6. Run the checks under [Verify](#verify).

### Verify

- Row counts match `rowCounts` in `manifest.json`:

  ```sql
  select format('%s.%s', table_schema, table_name) as table_name,
    (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I',
      table_schema, table_name), false, true, '')))[1]::text::bigint as row_count
  from information_schema.tables
  where table_type = 'BASE TABLE' and table_schema in ('auth', 'core', 'public', 'storage')
  order by 1;
  ```

- A schema dump of the restored database matches `database/schema.sql`, apart from the
  `public` schema's owner, comment, `USAGE` grant, and default privileges. Those are
  platform defaults that differ between hosted and local projects; no migration sets them.
- One user per role signs in and sees the expected pages and data, and one test entry
  saves.

## Restore drills

Run a drill after setup and then quarterly:
- Restore the newest backup with [Restore into local Docker](#restore-into-local-docker).
- Run [Verify](#verify).
- Record the date, backup key, commit, elapsed time, and any discrepancy, without
  credentials or user data.

If a drill fails, fix the procedure before relying on backups.

Drill record:
- **2026-12-28, seeded data.** The dump and restore steps passed locally.
- **2026-12-28, Production.** A Production dump taken with the job's exact commands was
  restored into local Docker on Production's service versions. The load took under a
  second. All 55 table counts matched. The schema differed only in the expected `public`
  defaults. Sign-in, History reads, a form save, and replaying a deleted row with the
  repair-SQL recipe all worked.
- **Still to do:** a drill from an encrypted B2 backup, once the workflow is enabled.
