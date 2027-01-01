# SSL Data Collection Tool — Platform Architecture

> Covers the technical platform only (stack, schema, roles). For the lab
> itself — the 8 systems, testing cadence, Apex probes, and the historical data
> migration plan — see [lab-operations-plan.md](lab-operations-plan.md).

## 1. Overview

Sunflower Star Laboratory (SSL) is a 501(c)(3) nonprofit conservation aquaculture lab
(Moss Landing, CA) breeding *Pycnopodia helianthoides* (sunflower star) to help recover
kelp forests devastated by sea star wasting disease (SSWD), alongside protocol-species
work (sand dollars, purple urchins, *Patiria miniata*, *Pisaster giganteus*, abalone,
other urchins). SSL is currently transitioning from Phase II (small-scale cultivation /
applied research) to Phase III (large-scale cultivation and outplanting research).

The lab runs on recycled seawater (no ocean flow-through), so filter changes and sump
flushes are frequent, and water chemistry must be actively managed and tracked. This
tool exists to replace ad-hoc/paper and Google Sheets logging with a shared web
platform that lab techs and volunteers use daily, producing clean, exportable,
long-term data for correlating water quality, feeding, and husbandry events with sea
star health and SSWD symptom onset over time.

## 2. Requirements Summary

- **Data entry is exclusively through the web platform** — the goal is a single
  system of record that every tech/volunteer uses for live entry, replacing paper
  sheets and Google Sheets going forward (those remain only as historical sources to
  be imported once, see lab operations plan).
- **Multiple simultaneous, mixed-experience users** (lab techs + volunteers, ~10-20
  accounts) entering data daily — forms must be fast, guided, and forgiving of typos
  (inline range validation), not just functionally correct.
- **Water quality testing is weekly per system** (not daily) — pH (unitless), salinity
  (ppt), magnesium (ppm), ammonia (ppm), alkalinity (dKH), calcium (ppm), phosphate (ppm),
  nitrate (ppm), and nitrite (ppb) — with pH additionally available
  continuously from Neptune Apex probes on systems that have them; the other eight
  parameters are always manually tested. Nitrate is measured in ppm, nitrite in ppb
  (not ppm — a different unit than the other parameters).
- **Chemical additions** (C balance, buffers, etc.) logged per system.
- **Feeding** every other day: krill, brine shrimp, abalone, urchin (purple, sometimes painted
  painted), microalgae — varies by species/life stage — plus a same-day follow-up on
  whether food was eaten.
- **Daily AM/PM checks**: water running in all tubes/systems, star health (arm drops,
  spine drops, lesions, arm curling, flattening, balding, other), sump/system temperature. One
  round logs every system listed in `systems` on a single form and save, so new systems
  appear without code changes. A temperature is required for each system; entry defaults to
  Fahrenheit, with Celsius available for the round, and readings are stored in Celsius to two
  decimal places. The water box starts unchecked, and an unchecked box saves as
  `water_running = false`.
- **Individual tracking**: sea stars/urchins/abalones get a unique **nickname**
  (e.g., "Sitara", "Titan"), unique lab-wide, not just a tank-scoped tag; multiple
  named animals can share one tub, and every feeding/consumption/health log is
  recorded per individual animal, never bulk-logged for the tub. Larval cone-bottoms
  are tracked as a batch/cohort **per pair** (the 2-tank pair is the logging unit, not
  the individual cone-bottom).
- **Micro-Algae production tracking**: its own logs (density/turbidity, harvest
  volume fed to Larval, culture condition notes) — not just an implicit input to
  Larval feeding logs.
- **Maintenance scheduling**: recurring filter changes and sump flushes, interval
  configurable **per system** (not shared per task type across all systems), with
  due-date tracking and reminders to admins/lead techs only.
- **Historical data migration**: existing Google Sheets and paper logs (feeding, water
  quality, etc.) need to be brought in — via structured CSV import for spreadsheets and
  an efficient bulk/backfill entry UI for paper records — without being confused with
  live-entered data (see provenance fields in §4).
- **Auth**: invite-only password/Google sign-in (~10-20 accounts), with the Admin
  choosing the invited role. Not limited to a Workspace domain.
- **Roles**: Admin, Technician, Volunteer, and Viewer. Volunteer is distinct so
  paid-staff vs. volunteer entries remain attributable; Volunteers have lab-wide
  read/create access, may update entries attributed to their profile without a time or
  provenance-source limit, and cannot delete. Viewer is read-only.
- **Photo attachments** on health observations are always optional. Severity is a
  1-5 score (1 = healthy, 5 = dead).
- **Connectivity**: reliable WiFi in the lab — no offline-first requirement.
- **Analytics**: both in-app dashboards/trend charts and clean raw data export for
  external stats (R/Python/Excel), since this data ultimately supports conservation
  research and reporting.
- **Budget**: nonprofit, cost-efficient; no strong cloud preference.
- **Maintainer**: one developer today, comfortable in both Python and JS/TypeScript,
  possible future dev/IT support.

## 3. Architecture Decision & Tech Stack

Chosen: **Next.js frontend + Supabase (managed Postgres) backend.**

Rationale: the core long-term value of this tool is correlating structured events
(water chemistry, feeding, chemical additions, maintenance) with health outcomes —
this is fundamentally relational/SQL analysis, which favors a Postgres-backed system
over a NoSQL document store (e.g., Firebase/Firestore). Supabase bundles Postgres +
Auth (Google OAuth) + Storage (photos) + Row Level Security in one managed service,
minimizing operational burden for a solo maintainer, while remaining inexpensive at
this scale. Next.js was chosen over Python-native frontends (Streamlit, Dash, Reflex,
NiceGUI) because this app is mostly role-gated, multi-page CRUD forms used daily by
many concurrent users — Next.js + Supabase Auth/RLS is the most robust and mature fit
for that, and the maintainer is comfortable in TypeScript/React as well as Python.

**Stack:**
- **Frontend**: Next.js + TypeScript + Tailwind CSS, mobile/tablet-first for tank-side use.
  Standard Next.js remains supported; the pinned vinext/Vite build targets Cloudflare
  Workers Free at `https://ssl-data-collector.ssl-lab.workers.dev`. It is a Next.js API
  reimplementation, not a verified adapter. See [workers-deployment.md](workers-deployment.md)
  for isolated staging, runtime credentials, verification, release approval, and rollback.
- **Backend/DB**: Supabase — Postgres, Google OAuth, Storage (photos), Row Level
  Security for role enforcement, auto-generated REST/GraphQL API.
- **Charts**: Recharts for trend lines, correlation/overlay views.
- **Reminders (unimplemented requirement)**: scheduled overdue-maintenance email digests
  to Admins/lead techs. A Supabase scheduled Edge Function + Resend is a candidate,
  not a deployed service.
- **Monitoring** (optional, later phase): Sentry free tier.
- **Apex integration** (optional, later phase): Neptune Apex Fusion exposes a
  local/cloud API; polling it for continuous pH would give higher-resolution trend
  data than the weekly manual reading, but adds an integration/maintenance surface —
  deferred until the manual-entry MVP is validated (see lab operations plan).

## 4. Data Model

The diagram includes domain requirements as well as implemented tables. `animal_movements`,
`microalgae_logs`, `maintenance_tasks`, and the daily-check health-follow-up link are not
implemented. Migrations are authoritative for the actual schema; do not generate clients
from this conceptual model.

```mermaid
erDiagram
    SYSTEMS ||--o{ TANKS : contains
    TANKS ||--o{ ANIMALS : houses
    SPECIES ||--o{ ANIMALS : classifies
    ANIMALS ||--o{ ANIMAL_MOVEMENTS : has
    ANIMALS ||--o{ HEALTH_OBSERVATIONS : has
    ANIMALS ||--o{ FEEDING_LOGS : has
    ANIMALS ||--o{ STAR_TREATMENTS : receives
    TANKS ||--o{ HEALTH_OBSERVATIONS : "location"
    TANKS ||--o{ FEEDING_LOGS : "location"
    SYSTEMS ||--o{ WATER_QUALITY_READINGS : tested
    SYSTEMS ||--o{ CHEMICAL_ADDITIONS : dosed
    SYSTEMS ||--o{ DAILY_CHECKS : checked
    SYSTEMS ||--o{ MAINTENANCE_TASKS : scheduled
    MAINTENANCE_TASKS ||--o{ MAINTENANCE_LOGS : performed
    SYSTEMS ||--o{ MICROALGAE_LOGS : produces
    PROFILES ||--o{ WATER_QUALITY_READINGS : records
    PROFILES ||--o{ HEALTH_OBSERVATIONS : records
    HEALTH_OBSERVATIONS ||--o{ ATTACHMENTS : has
```

**Core tables:**
- `profiles` — id (-> auth.users), email, display_name, role (admin|technician|volunteer|viewer), status (pending|active|denied)
- `systems` — id, name, description, has_animals (bool, false for e.g. the micro-algae
  system), requires_temperature (bool, false for micro-algae: AM/PM checks save a null
  temperature), requires_weekly_water_quality (bool, false for Header and Nursery: Home does
  not list weekly water quality as outstanding). Authenticated UI lists sort by name and then
  ID without separate ordering metadata (see lab operations plan for the original 8 systems;
  Header and Nursery were added later).
- `tanks` — id, system_id, name/label, tank_type (shelf|cone_bottom|main), pair_group (nullable, for larval pairs — feeding/health/water-quality logs for larval tanks are recorded once per `pair_group`, not per individual cone-bottom tank)
- `species` — id, common_name, scientific_name, category (star|urchin|abalone|other)
- `animals` — id, tank_id (current), species_id, name (nickname, e.g. "Sitara"; unique lab-wide among active animals, ignoring case, reusable after death or transfer), life_stage/size_class, tracking_type (individual|cohort), quantity (default 1), status (active|deceased|transferred), date_added, notes
- `animal_movements` — id, animal_id, from_tank_id, to_tank_id, moved_at, reason, recorded_by
- `water_quality_readings` — id, system_id, tested_at (the actual test date — weekly
  cadence, not daily), recorded_by, ph, ph_source (manual|apex_probe), magnesium,
  ammonia, alkalinity, calcium, phosphate, salinity, nitrate (ppm), nitrite (ppb), notes,
  entered_at (defaults to now(), distinct from `tested_at` for backdated rows)
- `water_quality_target_ranges` — id, optional system_id, fixed parameter key, optional
  inclusive min/max bounds. A system row overrides the lab-wide row; Admins and Technicians
  manage ranges, and no numeric ranges are seeded.
- `feeding_schedules` — id, system_id, optional `tank_position` (lower|upper|left|right),
  optional `size_liters`, `weekdays smallint[]` (ISO 1 = Monday to 7 = Sunday; non-empty,
  no duplicates). A row with neither position nor size is the system schedule; the other
  rows override it for tanks whose names match. Tank names carry the group, e.g.
  `Lower 14.6L`, `Upper 30L`, `Left 90L`, or just `200L`; `parseTankName` reads the
  position prefix and the size from the name only (older dashed names still parse) (`tanks.size_liters` is not used). The
  most specific row wins: position + size, then position, then size, then the system row.
  Admins and Technicians manage schedules in Settings; Volunteers and Viewers read only.
  No cadences are seeded; a system without a row shows no feeding due.
- `system_activity_schedules` — id, system_id, `activity` (water_quality|filter_change),
  `weekdays smallint[]` (same rules as feeding), one row per system and activity. Each
  scheduled day is due until a water-quality reading (water quality) or a `filter_change`
  maintenance log (filter swaps) lands that day; a missed day stays overdue until any
  later entry (looking back 28 days). Days
  before the row's last update never count as missed. Edited with feeding in Settings >
  System schedules; same RLS as `feeding_schedules`. The system picker follows Daily
  Operations order, with unranked systems last. Systems with no water-quality row keep
  the older `requires_weekly_water_quality` check on Home.
  `lib/systems/feeding-schedule.ts` derives due today, next due, and overdue in Pacific
  time. A scheduled day that ends with no feeding shows **Overdue** (and "worth a look")
  through the end of the next Pacific day, then rolls off; days up to the schedule's
  `updated_at` never count as missed.
- Quick-pick catalogs (`food_catalog`, `chemical_addition_catalog`,
  `star_treatment_catalog`) — Admin/Technician-managed lab-wide lists, shown alphabetically.
  Each has `is_active`: retired entries stay on historical events but can't be newly
  selected. Free text matching an active entry's name auto-links to it. Event rows keep
  name/unit snapshots, so renames never rewrite history. Units are picked from shared
  dropdowns in `lib/config/reference-data.ts` with an "Other" free-text fallback.
  - `food_catalog` — name, default_unit (`pieces`; Microalgae is `mL`).
  - `chemical_addition_catalog` — name, default_unit. C-Balance, Mg, and DI-Trace are
    seeded with `mL`.
  - `star_treatment_catalog` — name, optional default amount/concentration units.
    Probiotics and Reef Dip are seeded and locked (can be retired, not renamed or deleted)
    because name-based rules depend on them.
- `chemical_additions` — id, system_id, optional catalog_id, chemical_name and unit
  event-time snapshots, amount, added_at, recorded_by, reason
- `daily_checks` — id, system_id, check_type (AM|PM), checked_at, water_running (bool), temperature, recorded_by, notes, flagged_health_observation_id (nullable, set when a check flags an issue and a follow-up health observation is opened but not yet completed)
- `microalgae_logs` — id, system_id (the Micro-Algae system), logged_at, density_reading, harvest_volume, condition_notes, recorded_by
- `health_observations` — id, animal_id, tank_id, observed_at, observation_period (AM|PM; nullable in the database, defaults to AM in the form for each new batch), issues (multi-select: arm_drop, spine_drop, lesion, arm_curling, flattening, balding, other), spine_count (nullable positive integer; spines found during this observation, only with spine_drop; not cumulative), arm_curling_percent (10, 25, 50, 75, or 100; required for new Arm curling observations, nullable when unknown or not applicable), severity (smallint 1-5; 1 = healthy, 5 = dead), optional photo, notes, recorded_by
- `feeding_logs` — id, tank_id, animal_id (required for tanks with named individuals; logged per animal even when multiple animals share a tank), required food_catalog_id (name and unit come from the catalog's `name`/`default_unit`), optional amount_value (positive, fractions allowed, in the catalog unit), fed_at, recorded_by, consumption_status (full|partial|none|unknown), consumption_checked_at, notes
- `star_treatments` — id, animal_id, tank_id treatment-time snapshot, optional catalog_id,
  treatment_type and unit event-time snapshots, optional amount/unit and
  concentration/unit pairs, notes, administered_at, recorded_by, entered_at.
  Reef Dip may omit both numeric pairs. See
  [star-treatments-design.md](star-treatments-design.md) for the implemented feature
  contract and deferred integrations.
- `maintenance_tasks` (filter swap days are implemented by `system_activity_schedules`) — id, system_id, task_type (filter_change|sump_flush|other), recurrence_days (configurable per system, not shared lab-wide per task type), last_performed_at, next_due_at (computed)
- `maintenance_logs` — id, task_id, performed_at, performed_by, notes
- `attachments` — id, parent_table, parent_id, storage_path, uploaded_by, uploaded_at (generic photo attachment, primarily used by `health_observations`, also usable to archive scanned paper logs)

Every log table keeps separate event-time (`tested_at`/`checked_at`/`observed_at`/
`fed_at`/`added_at`) and row-insert-time (`entered_at`) fields, so backdated entries
keep their real event time. Rows no longer record an origin (live, import, or paper);
that `data_source` column was removed once historical imports were complete.

ISeaU is a read-only patient view over individually tracked star animals. A star is
included after any severity 2–5 health observation, and is current after any severity
2–5 observation within the past 14 days, even after a later severity 1 follow-up.
Deceased patients are always past patients; reactivated patients follow the usual recency rule.
History windows follow observation recency regardless of animal status.
Healthy-only sightings do not move a past patient into the current group. Health history is loaded
across the patient's lifetime; water quality, AM-check temperature, feeding, and
treatment charts use at most the last 60 days. Each health, feeding, and treatment
record's `tank_id` supplies its historical system location; current tank placement
comes from `animals.tank_id`. Water target ranges come from
`water_quality_target_ranges`, with system-specific values overriding lab-wide values.

User-entered operational wall times are interpreted in `America/Los_Angeles` and stored as
`timestamptz` instants. Nonexistent spring-forward times are rejected; ambiguous fall-back
times resolve to their earlier occurrence. Operational timestamps are displayed in Pacific
time independently of the browser or server host timezone.

## 5. Roles & Permissions

The current native-role policy is enforced with Postgres grants, RLS, and RPCs:
- **Admin** — full manage access: systems, tanks, species, animals, users/roles, all logs
  (full CRUD on all operational log tables), water-quality ranges, and quick-pick catalogs.
- **Technician** — full CRUD on all log tables (water quality, feeding, health, daily
  checks, chemical additions, maintenance, micro-algae) plus water-quality range and
  quick-pick catalog management. Lab-wide access, no per-system restriction.
- **Volunteer** — read and create ordinary operational logs, update only entries they
  recorded (with no time restriction), and cannot delete.
- **Viewer** — read-only across all tables (e.g., PI/researcher).
- **Unauthenticated** — no access.

Star treatments follow this matrix: Viewer can read, while Volunteer
can read/create, update only treatments they recorded, and cannot delete. Operational
updates and deletes are captured in an append-only audit trail; provenance fields remain
server-owned and immutable. Admins and Technicians can read the audit trail. Storage access
is scoped to the private `attachments` bucket, and Volunteers may update only objects they
own.

Public sign-up is disabled. An Admin issues an invitation with a role; acceptance
activates the profile. Pending/inactive profiles have no operational access. See
[auth-invitations.md](auth-invitations.md) for password/Google acceptance, recovery,
and hosted provider setup. On the next application request after a role or status change,
the proxy refreshes the access token; inactive or invalid profiles fall back to the
non-privileged `authenticated` claim.

## 6. Hosting And Service Boundaries

Managed Supabase owns Postgres/RLS, Auth, and primary photo Storage. Workers hosts the
application, not the database. Staging requires a separate Supabase project.
Private Backblaze B2 is intended for encrypted backups, not primary photo storage.
The target is Workers Free + Supabase Free with no automatic paid upgrade; confirm
current limits and measure hosted CPU/usage before launch. A custom domain is optional.
Hosted configuration is a production gate in the [Workers runbook](workers-deployment.md),
not a capability implied by merging app code. The initial release ships without photo
uploads; photo reliability and a photo file backup gate those later. Once enabled,
GitHub Actions backs up the database daily ([backup procedure](backup-recovery.md)).

## 7. Decisions Log

- Supabase/Postgres chosen over Firebase/Firestore: relational joins needed for
  long-term correlation studies outweigh Firestore's simpler Google-native auth
  integration; Supabase supports Google OAuth too.
- Managed Supabase chosen over self-hosted Postgres+VPS: lower maintenance burden for
  a solo maintainer at a small nonprofit. Free has no platform backups, so the backup
  workflow stores encrypted database dumps in Backblaze B2.
- Next.js chosen over Python-native frontends (Streamlit/Dash/Reflex/NiceGUI): this app
  is primarily role-gated, multi-page daily CRUD forms, which Next.js + Supabase
  Auth/RLS handles more robustly; maintainer is comfortable in both stacks.
- No offline-first requirement — lab has reliable WiFi.
- Larval cone-bottoms tracked as cohorts (batch-level); other animals get individual IDs.
- Admin-created password/Google invitations rather than Workspace-domain enforcement,
  to allow outside collaborators without public registration.
- Water quality testing corrected to weekly (not daily) per system, with salinity confirmed
  as the ninth panel parameter; a `ph_source`
  field distinguishes Apex-probe pH from manual readings, and direct Apex API
  integration is deferred rather than built into the MVP.
- Live and migrated data share the same tables (not separate historical tables), with
  separate event-time/entered-time fields. Origin is not tracked per row.
- Volunteers get their own role (distinct from Technician) to distinguish paid-staff
  vs. volunteer entries. They can read and create operational records, update only their
  own entries (except marking anyone's open feeding eaten in the health observation food
  check, which changes only the consumption columns), and cannot delete; Admins and Technicians retain full mutation access.
- Unimplemented requirement: an AM/PM check that flags an issue opens a linked health
  observation that can be saved as a follow-up rather than completed on the spot; it stays
  flagged on the check record (no separate dashboard-level nagging) until filled in.
- Individual animals are identified by a lab-wide nickname rather than a
  tank-scoped tag/label (only one active animal may hold a nickname, ignoring case; it can be reused
  after death or transfer), matching how staff already name animals informally; every
  feeding, consumption, and health log is recorded per animal, even when several
  named animals share one tub.
- Larval cone-bottom pairs are logged as one unit (per `pair_group`), not per
  individual cone-bottom tank, matching how the cohort is actually managed.
- Micro-Algae gets its own `microalgae_logs` table (density, harvest volume,
  condition notes) rather than being tracked only implicitly through Larval feeding.
- Maintenance interval is configurable per system, not shared per task type across
  all systems, since systems vary enough in usage/load.
- Overdue-maintenance email digests go to Admins only, not all techs/volunteers.
- Trend charts show live and imported data together, with no live-vs-imported toggle.
- CSV export is sufficient for now; no standardized format (e.g., Darwin Core) is
  required by a partner/grant at this time.
- Cloudflare Workers is the hosting target; standard Next.js support is retained as a
  portability boundary. A hosting change or paid upgrade requires a separate decision.

## 8. Open Questions

Operational questions and staff decisions are maintained only in
[lab-operations-plan.md](lab-operations-plan.md#8-open-questions--further-considerations).
Their implementation constraints are retained in
[implementation-checklist.md](implementation-checklist.md#staff-decisions).
