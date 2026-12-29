# SSL Data Collection Tool — Lab Requirements

> Covers the lab itself: the 8 systems, testing/feeding cadence, Apex probes, the
> people who'll use the tool, and the historical data migration. For the technical
> platform (stack, schema, roles), see
> [platform-architecture.md](platform-architecture.md).
>
> This is a domain requirements reference, not a delivery plan. Requirements described
> here may be unimplemented; consult the code and migrations for current behavior.

## 1. Project Goal

Give lab techs, volunteers, and researchers one easy, fast web tool to log husbandry
and water-quality data across all systems, so SSL can monitor lab and star health over
time — correlating sightings, water chemistry, feeding, and maintenance events with
health outcomes and SSWD symptom onset — and produce trend charts plus clean exports
for conservation research/reporting. Data entry happens only through this platform
going forward; legacy Google Sheets and paper logs are migrated in once, not maintained
in parallel.

## 2. Systems Inventory

Each system has its own water sump and is tested for water quality once a week.
Chemical additions, feeding, and AM/PM checks are tracked per system as described in
the platform architecture's data model.

| System | Category | Layout notes | Houses animals? |
|---|---|---|---|
| Indoor Quarantine | Quarantine | New/at-risk animal holding | Yes |
| Outdoor Quarantine | Quarantine | New/at-risk animal holding | Yes |
| Graham | Grow-out | Upper + lower shelf plus a separate cone-bottom tank | Yes |
| Wholey | Grow-out | Upper + lower shelf plus a separate cone-bottom tank | Yes |
| Yum Yum | Grow-out | Single large urchin tank | Yes |
| Snack Shack | Grow-out | Single large abalone tank + 2 cone-bottoms | Yes |
| Larval | Larviculture | 8 paired cone-bottom tanks, tracked as cohorts | Yes |
| Micro-Algae | Feed production | Feeds the Larval system; no animals of its own | No |

Confirmed spelling: **Snack Shack**.

Individual animals (stars, urchins, abalone) are identified by a **nickname** (e.g.,
"Sitara", "Titan"), not a numbered tag — labels on the physical tubs identify the
tank, and each animal within a tub keeps its own name. Multiple named animals can
share one tub; every feeding, consumption-check, and health-observation entry is
stored as its own row per individual animal, so one star going off its food or
developing a symptom doesn't get lost among tankmates. Feeding is entered through a
batch form: choose a system, a tank, or a single animal, uncheck any animal that was
not fed, and one row is saved per checked animal. Names must be
unique lab-wide (not just within a tank). Whether a name is ever reused after an
animal dies or is transferred out is still open (see §7).

The 8 paired larval cone-bottom tanks are logged **per pair**, not per individual
cone-bottom — a pair is the smallest unit for feeding/health/water-quality entries,
matching how they're actually managed as cohorts.

The Micro-Algae system gets its own production tracking, not just an implicit input
to Larval feeding logs: a density/turbidity reading, harvest volume (amount fed out
to Larval), and culture health/condition notes (contamination, color, smell), each
timestamped and attributable like the other logs.

## 3. Data Collection Cadence

- **AM/PM checks** — daily, every system: water running in all tubes, sump level checked,
  sump/system temperature, quick visual star/animal health scan. The sump checkbox records
  an inspection, not whether the level was OK; note issues in the check notes.
  If a check turns up a problem,
  the tech can flag it and open a linked health observation — but that observation
  doesn't have to be completed on the spot; it's saved as a follow-up and stays
  flagged on the check record until filled in (no separate dashboard nagging beyond
  that flag).
- **Feeding** — cadence is roughly every other day but actually **varies by
  system/species/life stage**; the exact per-system schedule still needs to be
  confirmed with staff before it's encoded (see §7). Logged per individual named
  animal (food type/amount), plus a same-day follow-up on whether it was eaten,
  rolled into the PM check, also per individual animal.
- **Water quality testing** — **weekly per system**, testing the sump: pH (unitless),
  salinity (ppt), magnesium (ppm), ammonia (ppm), alkalinity (dKH), calcium (ppm),
  phosphate (ppm), nitrate (ppm), and nitrite (ppb). Target/safe ranges per parameter exist but
  still need to be gathered from staff and encoded for inline validation (see §7).
- **Chemical additions** — as-needed per system (C balance, buffers, etc.), logged
  whenever dosed.
- **Health observations** — logged whenever a sighting/issue occurs (arm drops, spine
  drops, lesions, arm curling, flattening, balding, other), against the individual animal.
  Severity is a whole-number score from 1 (healthy) to 5 (dead), the same scale as the
  historical star score sheets. Photos are always optional.
- **Maintenance** — recurring filter changes and sump flushes, on an interval that's
  configurable **per system** (not one shared interval per task type across all 8
  systems), with due/overdue tracking. Overdue-maintenance email digests go to
  admins/lead techs only, not all techs/volunteers.

Every Daily Operations form, including Star treatments, has an optional initials field (1–8
letters, such as `IN` or `CdJ`) so people sharing a generic login can tell entries apart.
Initials sit alongside the signed-in recorder rather than replacing it. They show in History
and its CSV, and they clear after each save. The health observation food check stores its
initials on the feeding and leaves the original feeding's recorder unchanged.

Each health observation row lists **Food still in tank**: that animal's feedings from the
previous 7 Pacific days that nobody has marked eaten yet, including feedings logged by
other people. Same-day feedings wait until the next day, and the list appears only on
observations dated today or yesterday, so backdated entries leave current food alone. The observer checks food that is
still there; anything left unchecked on save is marked eaten (`consumption_status = full`,
`consumption_checked_at` = the observation time). Checked food stays open and is listed
again at the next check.

## 4. Water Quality Testing & Apex Probes

Apex pH coverage is planned or assumed across the systems, but only Graham and Wholey are
currently confirmed. Magnesium, ammonia, alkalinity, calcium, phosphate, salinity,
nitrate, and nitrite are always tested manually.

- **Confirmed so far**: Graham and Wholey have working Apex pH probes; coverage for
  the remaining systems (Indoor/Outdoor Quarantine, Yum Yum, Snack Shack, Larval)
  still needs confirming with staff.
- **MVP**: all nine parameters are available for weekly entry — the
  weekly reading form just records whatever the Apex display shows for pH at test
  time, tagged `ph_source = apex_probe` vs. a hand-tested `manual` value for systems
  without a working probe.
- **Future option**: pull continuous pH directly from Apex Fusion's API so pH gets a
  real trend line between weekly tests, instead of one point a week. Stays deferred
  until after the manual-entry platform is validated — confirmed decision, even with
  only 2 of 8 systems currently probed.

## 5. Historical Data Migration

Two source types need to be brought in, once, without disrupting live use of the
platform:

1. **Google Sheets** (existing digital logs, likely water quality + feeding) —
   export to CSV, build a one-time column-mapping import tool (admin-only) that maps
   sheet columns to the matching table (`water_quality_readings`, `feeding_logs`,
   etc.). Avoids
   re-typing years of digital data by hand.
2. **Paper logs** (feeding, water quality, and likely AM/PM checks/maintenance) —
   these must be manually re-keyed by staff. Rather than the same one-record-at-a-time
   form used for live daily entry, provide a grid/spreadsheet-style backfill mode that
   lets someone enter a whole paper sheet (multiple past dates x parameters) in one
   sitting. Optionally allow attaching a photo
   of the original paper sheet for provenance/audit.

Both paths keep event time (when the test/feeding actually happened) separate from
entry time (when it was typed into the platform), so trend charts reflect real
history rather than migration timing.

For Graham import files, counts, and destination-ID checks, use the
[bundle instructions](../supabase/seeds/20260920_graham/README.md). Probiotics without a
named treated star must not be imported as either Star treatments or System chemical
additions.

**Before migration starts**, inventory exactly which systems/date ranges exist in
Sheets vs. paper vs. not recorded at all, so effort isn't spent building import
tooling for data that doesn't actually exist.

## 6. People And Roles

- **Lab techs** — day-to-day data entry (AM/PM checks, feeding, water quality, health
  observations), Technician role.
- **Volunteers** — lab-wide read/create scope with a distinct **Volunteer** role that
   distinguishes volunteer entries. Volunteers may update only entries they recorded and
   cannot delete; Admins and Technicians handle corrections to other users' records.
- **PI/researchers** — read-only Viewer access for trend charts and exports.
- **Admin(s)** — lab manager/lead tech; invites users and manages access,
  systems/tanks/species reference data, runs historical imports, receives
  overdue-maintenance alerts.

Forms should be usable tank-side on phones/tablets after a two-minute walkthrough.
A QR code/deep link at each station should open that system's daily forms directly.

## 7. Trends & Monitoring — Primary Use Case

The single most important trend view, the one meant to prove the tool's value first:
a **per-system overlay chart** with water-chemistry parameter lines (pH, magnesium,
ammonia, alkalinity, calcium, phosphate, nitrate, nitrite) plotted against time, with health-observation
events marked directly on the same timeline (e.g., markers at each observation's
`observed_at`, colored/shaped by issue type or severity). The goal is to visually spot
whether chemistry drift precedes SSWD symptom onset or other health issues, per
system. Imported/backfilled data is not visually distinguished from live data on these
charts; all rows are shown together on the same view.

Export needs are simple for now: plain CSV is sufficient for external stats
(R/Python/Excel); no standardized format (e.g., Darwin Core) is required by a partner
or grant at this time.

## 8. Open Questions / Further Considerations

1. **Feeding cadence matrix** — confirm the actual per-system/species/life-stage
   feeding schedule with staff so it can be encoded (currently known only as "roughly
   every other day, varies").
2. **Water quality target values** — Admins or Technicians will configure optional
   lab-wide ranges with per-system overrides in the application. Initial numeric values
   still need to be entered; no ranges are seeded by default.
3. **Health observation severity scale** — resolved: a 1-5 score (1 = healthy,
   5 = dead); photos are always optional.
4. **Animal name reuse** — decide whether a nickname is ever reused after an animal
   dies or is transferred out, or retired permanently.
5. **Volunteer role permissions** — resolved for operational records: lab-wide read/create,
   update only entries the Volunteer recorded, and no delete. Export access can be decided
   with the export feature and does not block the current RLS/UI contract.
6. How far back does usable historical data go in Google Sheets vs. paper, and which
   systems/parameters are actually covered? Needed to scope the migration effort.
7. Confirm remaining Apex pH probe coverage (Indoor/Outdoor Quarantine, Yum Yum,
   Snack Shack, Larval) with staff — Graham and Wholey are confirmed.
8. Who owns/assigns the paper-backfill data entry work, and is there a target
   deadline (e.g., before a grant reporting cycle)?
9. **Resolved:** salinity is the official ninth weekly parameter and uses `ppt`. It exists in the
   current schema/form but was omitted from earlier requirements prose.
10. Confirm whether a health observation with no selected issue is a valid general
    observation or should be rejected.
