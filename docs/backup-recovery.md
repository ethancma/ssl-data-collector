# Production Backup and Recovery

Production runs on Supabase Free, which has no platform backups. A GitHub Actions job
([workflow](../.github/workflows/production-backup.yml),
[script](../scripts/production-backup.mjs)) makes a daily encrypted backup and stores it
in a private Cloudflare R2 bucket. Until the first restore drill below passes, treat
recovery as untested.

## What is backed up

| Item | Where it lives in the backup |
|---|---|
| All table data, including `auth` (accounts, identities, password hashes) and `storage` metadata | `database/data.sql` (`supabase db dump --data-only --use-copy`, minus the unused Storage vector tables) |
| `core`/`public` structure and custom roles, as a drift reference | `database/schema.sql`, `database/roles.sql` |
| Applied migration versions, per-table row counts, file hashes | `manifest.json` |
| Files in the private `attachments` bucket | `attachments/` |

Not in the backup, because they live elsewhere:

- **Structure, triggers on `auth.users`, Storage policies, roles, the attachments
  bucket:** rebuilt from `supabase/migrations/` at the version in `manifest.json`.
- **Views:** defined in migrations; they hold no data of their own.
- **Settings to record by hand** (keep values in the password manager, never in git):
  Supabase Auth URL configuration, Google OAuth client, SMTP and email templates, the
  custom access token hook (`core.custom_access_token_hook`), Worker secrets, and DNS.

## How it runs

- Daily at 09:30 UTC (01:30 PST) from `main`, plus manual runs. GitHub emails the
  person who last edited the schedule when a scheduled run fails.
- The job refuses any database URL other than Production's session pooler and refuses
  a missing or public `attachments` bucket. It fails if an attachment row has no file.
- The archive is encrypted with `age` before upload. The upload is checked by size and
  SHA-256 metadata. The job never deletes anything; R2 handles retention.
- GitHub disables scheduled workflows after 60 days without repository activity.
  Re-enable it from the Actions tab if that happens.

## One-time setup (human)

1. **Encryption key.** Run `age-keygen -o ssl-backup.key`. Store the private key in the
   password manager and one offline copy, never in GitHub, CI, or R2. Without it, every
   backup is unreadable.
2. **R2 bucket.** Create a private bucket, then in its settings add:
   - an object lifecycle rule that deletes objects after 90 days, and
   - a bucket lock rule that retains objects for 30 days, so a leaked token cannot
     delete recent backups.
3. **R2 token.** Create an R2 API token with **Object Read & Write** limited to that
   bucket.
4. **GitHub environment.** Create the `production-backups` environment, restricted to
   `main`, with no required reviewers (scheduled jobs cannot wait for approval).
   - Variables: `AGE_RECIPIENT` (the `age1...` public key), `R2_ACCOUNT_ID`,
     `R2_BACKUP_BUCKET`.
   - Secrets: `SUPABASE_DB_URL` (the Production **session pooler** URI from
     **Connect**, port 5432), `SUPABASE_SECRET_KEY` (a server-side secret key),
     `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.
5. Set the repository variable `PRODUCTION_BACKUPS_ENABLED` to `true`, run the workflow
   manually, and confirm the object appears in R2. Then run the restore drill.

## Monthly offline copy

Download the newest `.tar.gz.age` object from R2 to an external drive. It stays
encrypted, so the drive is not sensitive. Keep at least the last three months.

## Restore

### Get and check a backup

On an access-controlled machine with `age` and `psql` (Postgres 17 client, for example
`brew install libpq`):

```sh
age --decrypt --identity ssl-backup.key --output backup.tar.gz <date>/<run>.tar.gz.age
mkdir backup && tar -xzf backup.tar.gz -C backup && cd backup
shasum -a 256 database/*.sql   # compare with databaseDumps in manifest.json
```

Delete decrypted copies when done; they contain account emails and password hashes.

### A few wrong or deleted rows (most likely case)

Try the app's History restore first. Otherwise, load the backup into the local Docker
stack with the full-restore steps below (`npx supabase db reset --local --no-seed` replaces steps 1–2), find
the rows, and write SQL that copies them into Production. A human reviews and runs that
SQL; never load a whole backup over Production.

### Full restore into a new project

Free allows two active projects, so pause the Dev project first if both are in use.

1. Check out the commit whose newest file in `supabase/migrations/` matches
   `latestMigration` in `manifest.json`.
2. Create a project in `us-west-2`, then build its structure from migrations:

   ```sh
   npx supabase link --project-ref <new-ref>
   npx supabase db push
   ```

3. Load the data. This clears the rows migrations seeded, then loads the dump with
   triggers and foreign-key checks off, all in one transaction:

   ```sh
   psql "<new session pooler URL>" --single-transaction -v ON_ERROR_STOP=1 \
     -c "set session_replication_role = replica" \
     -c "do \$\$ declare t text; begin for t in select format('%I.%I', schemaname, tablename) from pg_tables where schemaname in ('core', 'public') loop execute 'truncate ' || t || ' cascade'; end loop; end \$\$" \
     -c "delete from storage.buckets" \
     -f database/data.sql
   ```

4. In the dashboard, re-enter the hand-recorded settings: Auth URLs, Google OAuth
   (reuse the same client so Google sign-ins keep working), SMTP, and the custom access
   token hook. Existing passwords keep working because their hashes are restored.
5. Update the Worker secrets with the new project's URL and keys, redeploy, and replace
   the old project ref in the backup workflow.
6. Verify:
   - Row counts match `rowCounts` in `manifest.json`:

     ```sql
     select format('%s.%s', table_schema, table_name) as table_name,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I',
         table_schema, table_name), false, true, '')))[1]::text::bigint as row_count
     from information_schema.tables
     where table_type = 'BASE TABLE' and table_schema in ('auth', 'core', 'public', 'storage')
     order by 1;
     ```

   - `npx supabase db dump --db-url "<new URL>" -f restored-schema.sql` has no
     differences from `database/schema.sql`.
   - One user per role signs in and sees the expected pages and data.

Photo files are not restored yet: uploads are disabled and the bucket is empty. Before
uploads ship, add and drill a step that uploads `attachments/` while keeping each
object's `storage.objects` row.

## Restore drills

Run a drill after setup and then quarterly: restore the newest backup into the local
Docker stack with the full-restore steps 1–3 and 6 (`npx supabase db reset --local
--no-seed` replaces steps 1–2). Record the date, backup key, commit, elapsed time, and any discrepancy, without
credentials or user data. If a drill fails, fix the procedure before relying on backups.

On 2026-12-28 the dump and full-restore steps 1–3 and 6 were validated locally with seeded
data. Row counts and the schema dump matched, a restored account signed in with its
original password, the access token hook set its role, and RLS reads worked. A drill with
a real Production backup is still required.
