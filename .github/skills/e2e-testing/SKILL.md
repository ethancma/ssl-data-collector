---
name: e2e-testing
description: 'Run an end-to-end Playwright pass through the SSL Data Collection app: sign in, exercise the daily logging forms (AM/PM check, feeding, water quality, health observation, chemical addition, maintenance), and confirm each write landed correctly in Supabase. Use when: a feature is "done" and needs verification before a PR; a DB migration or RLS policy changed; the onboarding/auth/approval flow changed. Do NOT use for copy-only or pure CSS/UI-polish tweaks — see docs/testing-strategy.md.'
---

# End-to-End Testing (SSL Data Collection)

## When to use
- After any change that touches a form, a table, or an RLS policy.
- After any schema migration.
- Before opening a PR for anything at or above the "standard feature" tier — see
  [docs/testing-strategy.md](../../../../docs/testing-strategy.md).

## What "done" looks like
Drive the app the way a lab tech, volunteer, or admin actually would, using Playwright — and
confirm both the UI *and* the underlying Supabase row for each step. A green UI with no
matching database row is a failure, not a pass.

## Fast path — route, observe, run

Do not begin with an open-ended repository search. Start with the explicit list of files
touched in the current coding session, not every pre-existing dirty worktree file:

```sh
npm run test:e2e:plan -- --files <session-file> [<session-file> ...]
```

This is a dry run. It prints the selected section files, why each was selected, and the exact
Playwright command. Review it, then either run that printed command or repeat with `--run`.
Use `--working-tree` only when the checkout contains no unrelated changes; it includes staged,
unstaged, and untracked files (`--git-diff` is its compatibility alias). For committed PR
changes, use `--base origin/main`; combine it with `--working-tree` only for an owned worktree.
An empty Git diff selects no sections successfully. Use `npm run test:e2e:full` as the
explicit full-suite escape hatch. CI uses `--base`, not shell-expanded filenames.

The selector applies this policy:

| Changed area | Selected script |
|---|---|
| Daily checks, feeding, water quality, chemical additions, health, maintenance, Today/Home | `daily-logging-forms.smoke.ts` |
| Sign-up, invitations, password reset, account settings, admin users | `auth-and-admin.smoke.ts` |
| Sidebar, protected shell, navigation, theme | `sidebar-ui.smoke.ts` |
| Operational-log roles and permission matrix | `rbac-tiers.smoke.ts` |
| Star treatments and the Probiotics boundary | `star-treatments.smoke.ts` |
| Batch feeding and batch Star treatment logging | `batch-logging.smoke.ts` |
| Systems page and water-quality trend charts | `systems-trends.smoke.ts` |
| ISeaU patient lineup/comparison and real-data transformations | `daily-logging-forms.smoke.ts` |
| System schedules (settings, Home, Systems) | `system-schedules.smoke.ts` |
| History page (`app/protected/history`, `components/history`, `lib/history`) | `history.smoke.ts` |
| Animal setup (`app/protected/settings/animal-setup`, its components and validation) | `animal-setup.smoke.ts` |
| Global styles (`app/globals.css`) | `daily-logging-forms`, `sidebar-ui`, `batch-logging`, and `systems-trends` smoke scripts |
| Shared application or runtime files, unknown application or runtime files, shared e2e helpers | Full suite |
| Supabase migrations, RLS/grants, database config, or seed data | Full suite (Tier 3+) |
| Documentation or other non-runtime files only | No browser section |

Selector-only changes and their unit tests need no browser section. Changes to preflight,
setup/cleanup, helpers, fixtures, worktree setup, or CI select the full suite.
In PR CI the Worker job runs the selection; the Next.js job adds `--runtime-smoke`, which
runs `auth-and-admin` and `sidebar-ui` unless the selection escalated to the full suite.

The full suite includes every section script, so migration and broad changes cannot
silently omit operational RBAC coverage. The selector only chooses sections; it does not
weaken each section's UI and direct-Supabase assertions.

1. Open only the selected section script and `helpers.ts` first. Prefer explicit `--files`
  input; do not let unrelated dirty files broaden a focused session run.
2. Observe the live page with Playwright MCP `browser_navigate` and `browser_snapshot` before
  guessing selectors. Prefer the accessible names in that snapshot and existing
  `getByRole`/`getByLabel` patterns.
3. Make at most two code searches before executing a browser probe or test. Each search must
  use an exact route, visible label, component name, or test title and be scoped to the
  likely file or directory. After a miss, inspect the route file or browser snapshot; do not
  retry variations of a broad regex.
4. Run the narrowest existing check first:
  `npm run test:e2e:full -- <section-file> -g "<exact test or describe title>"`.
  Run the whole section only after that check passes. Run multiple sections only when the
  change crosses those areas or the testing tier requires them.
5. Extend a test only after the targeted run proves the behavior is uncovered. Reuse
  `helpers.ts`; do not rediscover login, role, date/time, or DB-query behavior.

## Pick the target

| Target | Supabase project | Start the app | Use for |
|---|---|---|---|
| Dev | `hcaopgzlvuyuyjcjxuvy` | Main checkout: `npm run dev:supabase-dev`; worktree: see below | Default for local testing and e2e, with throwaway data |
| Local | Docker stack shared by worktrees | Worktree: `npm run dev -- -p $PORT` | Migrations and anything destructive (resets); CI |
| Production | `bqylxmsifagnztxhixyl` (linked CLI project, real data) | Hosted production app only; local app connections are blocked | Human read-only checks only; never e2e |

- `npm run dev:supabase-dev` loads `.env.supabase-dev.local` (gitignored, human-maintained),
  which overrides `.env.local`. It also uses `:3000`, so only one of `dev` or
  `dev:supabase-dev` runs at a time. Ask the human which one is up; never stop it.
- Playwright loads only `.env.local`, so source the Dev file in the same shell first:
  `set -a; . ./.env.supabase-dev.local; set +a; unset E2E_RESET_DB`, then
  explicitly export `E2E_BASE_URL` matching that server's `NEXT_PUBLIC_SITE_URL`.
  For a local port-3000 server both are `http://localhost:3000`; the staging Worker URL
  is the site origin for the hosted app, not for localhost.
  Run `npm run test:e2e:preflight`, then `npm run test:e2e:full -- ...`.
- In a worktree, source the main checkout's Dev file after the worktree's `.env.local`, and
  point the site and E2E origins at your own port, in both the server's shell and the test shell:
  `set -a; . ./.env.local; . <main-checkout>/.env.supabase-dev.local; set +a; unset E2E_RESET_DB;`
  `export NEXT_PUBLIC_SITE_URL=http://localhost:$PORT E2E_BASE_URL=http://localhost:$PORT`.
  `NEXT_PUBLIC_*` values are baked in at build time, so rebuild (`npm run build` or
  `build:vinext`) in that shell before `npm start` or the Workers preview.
- Dev is shared and keeps whatever earlier runs and humans left there. Tests must not assume
  an empty table: reuse and restore existing rows (for example, water-quality targets) and
  clean up only rows they created.
- `npm run seed:dev` idempotently seeds Dev with tanks and animals shaped like Production's
  (it refuses any other project). Tests must find data by shape, as Production would have
  it (for example `findGrahamStar()`), never by a fixture name.
- CI uses the same fixtures after starting local Supabase:
  `node scripts/seed-dev-fixtures.mjs --local` with the local `E2E_DB_URL`.
  `--local` refuses non-loopback database hosts; the default mode still accepts only hosted Dev.
  Seeding adds synthetic individuals (including retired stars) and shelf tanks of different sizes;
  it does not copy production animal names or historical observations.
- Set `E2E_RESET_DB=1` only for local runs. It resets the shared local stack, never a hosted
  project. New worktree setups default to reset disabled; coordinate with other sessions
  before opting in. Existing worktrees may still have the old reset default.

### Preflight before writes

`npm run test:e2e:preflight` is read-only. It requires explicit matching app and site origins,
app and assertion Supabase origins, a direct Postgres URL, and both keys. Only the designated
hosted Dev project or the shared Local API/Postgres ports (54321/54322) are accepted.
Production, unknown projects, hosted app origins, and hosted resets are rejected.

It reports branch/HEAD and pending files, target, listener PID/checkout, lock state,
reset/cleanup mode, HTTP readiness, and baseline fixture readiness (four active test roles
and an active Graham star). It never prints keys or database credentials.

The listener checkout must match the current checkout; set `E2E_SERVER_CWD` only when
intentionally testing a server from another verified checkout. Linux requires `ss` and
`/proc`; macOS requires `lsof`. Linux `lsof` can silently omit Next's truncated process
name ([upstream bug](https://github.com/lsof-org/lsof/issues/359)), so Linux uses `ss`
for socket ownership and `/proc/<pid>/cwd` for the checkout check instead.
This checks process location and shell configuration, not the server's actual launch/build
environment: confirm its owner started/built it with the same target, especially for Workers.
Preflight does not claim ownership of or restart any server.

Global setup repeats these checks under the machine-wide E2E lock before any reset or
test write. An opted-in Local reset reseeds synthetic animals/tanks and checks fixtures
again; setup failures attempt to release the lock. Standalone cleanup also acquires the lock. Manual
seed/reset commands do not acquire it: coordinate those separately.
Global teardown skips its sweep if setup failed or otherwise no longer owns the lock.
Stale or unverifiable locks are never removed automatically. Confirm that no E2E run
or cleanup is active before manually removing the exact lock directory named in the error.

## Procedure

1. **Reuse the running dev server** for the target chosen above; never stop or restart
   `:3000`. In a worktree (`npm run wt -- setup`), start `npm run dev -- -p $PORT` once and
   reuse it; global setup takes a machine-wide lock and resets only when explicitly enabled.
2. **Auth & account state** — sign in with a designated test account (see
   [test-accounts.md](./references/test-accounts.md)). If the change touches onboarding:
   create a new sign-in, confirm it lands as `profiles.status = pending`, approve it as an
   Admin, confirm the assigned role actually takes effect (e.g. a Viewer can't insert).
3. **Exercise the changed feature end to end.** Examples for this app:
   - AM/PM check → one save inserts a `daily_checks` row for every system (right `system_id`,
     `check_type`, one shared `checked_at`). `fillDailyCheckRound` tags every row's notes for teardown.
   - Feeding log → confirm `feeding_logs` row, then do the same-day consumption follow-up and
     confirm it updates that same row rather than creating a duplicate.
   - Water quality reading (configured `WATER_QUALITY_PARAMS`) → confirm `water_quality_readings` row, with
     `ph_source` set correctly (`apex_probe` vs `manual`).
   - Chemical addition → confirm `chemical_additions` row.
   - Health observation → confirm the numeric score and `health_observations` row; verify
     ISeaU patient inclusion/current status against the agreed threshold and time window.
     Test attachments only if photo upload is enabled in the release under test.
   - Maintenance log → confirm the `maintenance_logs` row. Do not assume recurring-task
     tables or due-date recomputation exist; check the implemented schema first.
   - Historical import / paper backfill → confirm rows are tagged with the right
     `data_source` (`import` / `paper_backfill`) and correct `entered_at` vs.
     event-time split.
4. **Check the "Today" dashboard** reflects what you just logged (done/outstanding badges
   update for the right system).
5. **Click every tab touched by the change** while the dev server keeps running in the
   background, watching the browser console and network tab for errors.
6. **Confirm directly in Supabase** (table editor or a SQL query) that every row from step 3
   exists with the right values — don't rely on the UI alone reporting success.
7. **Report back**: what was tested, what passed, and anything that looked off, even if
   passing. This does not replace a manual pass by the human before merge — it just catches
   the dumb stuff first.

## Scripts
Split into one shared helper module plus a section file per area — extend the matching
section file per feature; only add a new section file for a genuinely new area rather than
growing an existing one indefinitely:
- [helpers.ts](./scripts/helpers.ts) — shared module (env constants, `db`, `dbQuery`,
  `login`/`loginAs`, role clients, date/time helpers). Not a test file itself; imported by
  every file below.
- [daily-logging-forms.smoke.ts](./scripts/daily-logging-forms.smoke.ts) — the 6 daily forms
  (AM/PM check, feeding + consumption follow-up, water quality, chemical addition, health
  observation, maintenance), ISeaU visibility for a newly logged health observation, the
  Today dashboard, and each form's date/time-box behavior.
- [auth-and-admin.smoke.ts](./scripts/auth-and-admin.smoke.ts) — sign-up → pending →
  admin-approval flow, plus the `/protected/admin` approve/deny UI.
- [sidebar-ui.smoke.ts](./scripts/sidebar-ui.smoke.ts) — sidebar Home navigation, responsive
  mobile menu, and Appearance settings (UI-only, Tier 1).
- [rbac-tiers.smoke.ts](./scripts/rbac-tiers.smoke.ts) — per-role (admin/technician/
  volunteer/viewer) behavior for operational logs, plus the DB-level SELECT/UPDATE/DELETE
  matrix across every affected table.
- [star-treatments.smoke.ts](./scripts/star-treatments.smoke.ts) — Star treatment role
  visibility, RPC-only create/correct/delete flows, immutable provenance, current-row
  assertions, filters, and the Probiotics chemical-addition boundary. A general activity
  audit is deferred as project-wide work; this script does not probe a feature-specific
  audit table.
- [systems-trends.smoke.ts](./scripts/systems-trends.smoke.ts) — systems-page water-quality
  trend controls, chart rendering, carousel behavior, and responsive layout.
- [history.smoke.ts](./scripts/history.smoke.ts) — History page filters, sort, paging,
  out-of-range filter, CSV export row count, viewer/volunteer visibility, and the
  `core.v_history_*` view grants.
- [animal-setup.smoke.ts](./scripts/animal-setup.smoke.ts) — Animal setup add/move/retire/
  reactivate, tank find-or-create from shelf position + size, lab-wide name uniqueness, the
  volunteer 404, and the `retired_on` / `shelf_position` constraints.

Run a single section directly by file path instead of the whole suite, e.g.
`npm run test:e2e:full -- .github/skills/e2e-testing/scripts/daily-logging-forms.smoke.ts`.

Selector examples:

```sh
# Preferred: only files changed in this coding session
npm run test:e2e:plan -- --files components/daily-operations/water-quality-form.tsx lib/validation/water-quality.ts

# Execute the reviewed selection
npm run test:e2e:plan -- --files components/daily-operations/water-quality-form.tsx lib/validation/water-quality.ts --run

# Convenience for a clean, single-purpose worktree, or force every section
npm run test:e2e:plan -- --working-tree
# Committed branch coverage, optionally unioned with owned pending changes
npm run test:e2e:plan -- --base origin/main
npm run test:e2e:plan -- --base origin/main --working-tree
npm run test:e2e:full
```

## Known gotchas (learned from real runs — read before extending a script)
- Existing-entry notices cancel stale reads when date, scope, or treatment changes.
  The Star treatment filter test permits only `net::ERR_ABORTED` GETs to
  `v_history_star_treatments`; other read failures and unexpected writes still fail.
- **Never assert against schema `core` with the plain service-role Supabase-js client
  (`db.from(...)`).** The hosted project's `service_role` Postgres role has no `USAGE` grant
  on schema `core` (only `authenticated` does), so any `db.from("<core table>")` call 403s
  with "permission denied for schema core". Use the `dbQuery(sql)` helper from
  [helpers.ts](./scripts/helpers.ts) instead (runs SQL through the validated `E2E_DB_URL`,
  and needs schema-qualified table names, e.g. `core.profiles`).
  `db.auth.admin.*` calls (Auth Admin API, not a schema query) are unaffected and fine to use
  directly.
- **Scope `test.describe.configure({ mode: "serial" })` inside each `test.describe` block**,
  not once at the top of a file. Applied file-wide, one failing test cascades into every
  later, unrelated `describe` block being marked "did not run" instead of executed — which
  can hide a real regression in a feature you didn't even touch. This still applies within
  section files that hold more than one top-level `describe` (e.g. rbac-tiers.smoke.ts) —
  splitting by file isolates across sections, not within one.
- When isolating a single new suite while debugging, run
  `npm run test:e2e:full -- -g "<describe name>"` (optionally combined with a file path) rather
  than the whole file, especially if an unrelated pre-existing suite in the same file is
  known-flaky — see the gotcha above for why the whole file can otherwise report false
  negatives.
- **For "it looks wrong" visual/CSS-variable bugs (e.g. dark mode, theming), don't trust a
  screenshot alone** — a screenshot you don't actually look at pixel-by-pixel proves nothing.
  Instrument the page instead: `page.evaluate` to read `document.documentElement.className`,
  `window.localStorage`, `getComputedStyle(el).backgroundColor`/`.color`, and the raw CSS
  custom property via `getComputedStyle(document.documentElement).getPropertyValue("--var")`.
  Also check `navigator.serviceWorker.getRegistrations()` and the stylesheet's
  `Cache-Control` response header before concluding it's a real bug — a stale service worker
  or aggressively cached CSS chunk in the *human's* browser can reproduce as "broken" even
  when an instrumented run proves the app logic is correct. See `captureThemeState` in
  [sidebar-ui.smoke.ts](./scripts/sidebar-ui.smoke.ts) for a reusable pattern — reuse/extend
  it for the next visual-state bug report instead of writing a one-off check.

## References
- [test-accounts.md](./references/test-accounts.md) — how to create/reset test accounts and roles.
