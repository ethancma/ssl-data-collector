---
name: water-quality-import
description: 'Repeatable upload of a new 2026 Water Quality & Treatment Log export (water quality readings and chemical additions) from ssl-data-archives into Dev, then Production. Use when: staff hand over a fresh workbook export that overlaps data already loaded; re-running, reviewing, or rolling back one of these batches. Do NOT use for: probiotic/Star treatment imports (held until each record names a star), other spreadsheets, or live app data entry.'
---

# Water quality and treatment import

Exports are cumulative: each new workbook repeats everything already loaded. These scripts
keep only new events, cleanse them with logged rules, and emit a SQL package that a human runs.

## Hard rules

- Agents never write to hosted Dev or Production. Agents build bundles and SQL; a human
  runs the SQL in the Supabase SQL Editor (see [supabase-migrations](../supabase-migrations/SKILL.md)).
- Probiotic rows stay in `star_treatments_held.csv` until each one names a star. The
  parser's roster-inferred probiotic output is never uploaded.
- Conflicts are quarantined for staff review, never overwritten or merged.
- Use only this skill's SQL. The archive's `scripts/to_sql.py`, its global `99_rollback.sql`,
  and `scripts/refresh_to_sql.py` predate the dropped `data_source` column and must not be run.
- No credentials or personal data in chat or the repo. The recorder email is a CLI argument.
- Date-only workbook rows are stamped noon Pacific by the parser; that time was not observed.

## Prerequisites

- The archive checkout (`ssl-data-archives`) with its `.venv` (has `openpyxl`) and
  `scripts/build.py`, which reads the `SSL_WQ_XLSX` and `SSL_BUILD_OUT` overrides.
- The new export saved, unmodified, under `<archive>/originals/`.
- Prior bundles: the legacy `<archive>/clean/` plus every `clean/refresh_*/` that contains
  `production_loaded.txt`. Bundles without the marker are not treated as loaded.

## 1. Build the review bundle (no database access)

```bash
ARCHIVE=~/Documents/ssl-data-archives
$ARCHIVE/.venv/bin/python .github/skills/water-quality-import/scripts/refresh.py \
  --workbook "$ARCHIVE/originals/<export>.xlsx"
```

Output goes to `<archive>/clean/refresh_<YYYYMMDD>/` (override with `--out`; add `--prior`
to override prior bundles). The batch label is `<YYYYMMDD>_<workbook sha12>`. Matching
ignores workbook row numbers because they shift between exports.

Automatic, logged cleansing (`cleansing_log.csv`):
- `8.12 (H)`/`(Hach)` sets pH with `ph_source=manual`; `(A)`/`(Apex)` sets `apex_probe`.
- Placeholders (no digits), salinity 0, and negatives are blanked; rows left empty are
  dropped to `water_quality_dropped.csv`.
- Censored values (`<0.02`, `>0.90`) stay blank with the raw text kept in notes (flagged).
- Hach vs Apex gaps above 0.5 keep Hach (staff decision 2026-12-02); Apex stays in notes.
- Values outside the prior 1st–99th percentile are flagged, not changed.
- Leading staff initials (2–4 capitals) move from notes/reason to `recorder_initials`.
- New dated rows on tabs the parser does not read go to `unattributed_rows_held.csv`.

## 2. Staff review

Read `refresh_report.md`, then `cleansing_log.csv` (flagged rows), `parser_issues.csv`, and the
held files. Fill every `value` in `decisions.csv` with a number, `BLANK`, or `DROP`; the
`suggested` column is a hint only. Ask staff rather than guessing.

## 3. Generate the SQL package

```bash
python3 .github/skills/water-quality-import/scripts/refresh_to_sql.py "<bundle>" \
  --recorder-email <existing profile email>
```

It refuses blank decisions and invalid values, then writes `water_quality_final.csv`,
`chemical_additions_final.csv`, and `sql/`:

Each generation adds a unique batch marker to database notes/reason. Keep the exact SQL
package used for the import: regenerating creates a different marker and rollback package.
Verification and rollback match full notes/reason, recorder, readings, and one transaction.
If notes or target ranges change afterward, rollback refuses partial matches; use human review.

| File | Purpose |
| --- | --- |
| `00_preflight_readonly.sql` | Recorder, systems, and same system-day conflicts (any origin) |
| `01_import.sql` | One transaction; aborts on conflicts or row-count mismatch |
| `02_verify_readonly.sql` | Expected vs found rows (content + recorder) and transaction count |
| `99_rollback_batch.sql` | Deletes only this batch's exact rows; refuses partial matches |

Before handing it over, rehearse against the local Docker database inside
`BEGIN … ROLLBACK`: 00 → 01 → 02 (found = expected, 1 transaction) → 01 again aborts → 99 → 02 shows 0.

## 4. Dev rehearsal (human, SQL Editor on Dev `hcaopgzlvuyuyjcjxuvy`)

Run 00 (all `ok`), 01, 02, then 99 and 02 again (0 found), then 01 to leave Dev matching Production.

## 5. Production (human, SQL Editor on `bqylxmsifagnztxhixyl`)

1. Confirm the project ref, and take or confirm a backup per
   [backup-recovery](../../../docs/backup-recovery.md).
2. Run 00. For any conflict, agree the outcome with staff, set `DROP` on field `row` for
   that key in `decisions.csv`, regenerate (step 3), and rerun 00.
3. Run 01, then 02. Keep 99 ready; it is the only rollback.
4. Create `production_loaded.txt` (date, who ran it) in the bundle so the next refresh
   treats these rows as loaded.
