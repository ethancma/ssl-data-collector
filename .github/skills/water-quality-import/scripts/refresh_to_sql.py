"""Apply staff decisions to a refresh bundle and write its human-run SQL package. Never touches a database.

  python3 .github/skills/water-quality-import/scripts/refresh_to_sql.py <bundle> --recorder-email <email>

decisions.csv `value`: a number (sets the field and removes the matching note token), BLANK, or
DROP (drops the row). Use field `row` with DROP to quarantine a conflict from the preflight.
Writes water_quality_final.csv, chemical_additions_final.csv and sql/. Every guard, the verify
query, and the rollback identify this batch's rows by content, recorder, and import transaction
(core tables no longer carry data_source, so imported rows look like live rows).
"""
import argparse
import csv
import json
import math
import re
import sys
import uuid
from pathlib import Path

NUM = ["ph", "alkalinity", "phosphate", "calcium", "ammonia", "magnesium", "salinity", "nitrate", "nitrite"]
WQ = ["k", "system", "tested_at", "ph_source", "notes", "recorder_initials", *NUM]
CH = ["k", "system", "chemical_name", "amount", "unit", "added_at", "reason", "recorder_initials"]
PT = "'America/Los_Angeles'"


def read(path):
    with open(path, newline="") as f:
        return list(csv.DictReader(f))


def write(path, rows):
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, list(rows[0]) if rows else ["source_record_key"])
        w.writeheader()
        w.writerows(rows)


def lit(v):
    return "null" if v is None or v == "" else "'" + str(v).replace("'", "''") + "'"


def finite(v):
    try:
        return math.isfinite(float(v))
    except ValueError:
        return False


def apply_decisions(bundle, wq, ch):
    decisions = read(bundle / "decisions.csv")
    pending = [d for d in decisions if not d["value"].strip()]
    if pending:
        sys.exit("Unresolved decisions:\n" + "\n".join(f"  {d['source_record_key']} {d['field']}: {d['original']}"
                                                       for d in pending))
    rows = {("wq", r["source_record_key"]): r for r in wq} | {("chem", r["source_record_key"]): r for r in ch}
    drop = set()
    for d in decisions:
        key, field, value = (d["table"], d["source_record_key"]), d["field"], d["value"].strip()
        r = rows.get(key)
        if r is None:
            sys.exit(f"Decision for unknown row {key}")
        if value.upper() == "DROP":
            drop.add(key)
            continue
        if field not in r:
            sys.exit(f"{key}: unknown field {field!r} (use field `row` only with DROP)")
        if value.upper() == "BLANK":
            value = ""
        elif field in NUM + ["amount"] and not finite(value):
            sys.exit(f"{key}: {field} value {value!r} is not a number")
        r[field] = value
        if "notes" in r and d["original"]:
            r["notes"] = "; ".join(t for t in r["notes"].split("; ") if t and t != d["original"])
        if field == "ph":
            r["ph_source"] = (r["ph_source"] or "manual") if value else ""
    wq = [r for r in wq if ("wq", r["source_record_key"]) not in drop and any(r[p] for p in NUM)]
    ch = [r for r in ch if ("chem", r["source_record_key"]) not in drop]
    return wq, ch, len(decisions)


def validate(wq, ch):
    errors = []
    for r in wq:
        errors += [f"{r['source_record_key']}: {p}={r[p]!r}" for p in NUM if r[p] and not finite(r[p])]
        if r["recorder_initials"] and not re.fullmatch(r"[A-Za-z]{1,8}", r["recorder_initials"]):
            errors.append(f"{r['source_record_key']}: recorder_initials={r['recorder_initials']!r}")
        if r["ph_source"] not in ("", "manual", "apex_probe"):
            errors.append(f"{r['source_record_key']}: ph_source={r['ph_source']!r}")
    for r in ch:
        if r["recorder_initials"] and not re.fullmatch(r"[A-Za-z]{1,8}", r["recorder_initials"]):
            errors.append(f"{r['source_record_key']}: recorder_initials={r['recorder_initials']!r}")
        if not finite(r["amount"]) or float(r["amount"]) <= 0 or not r["unit"].strip() or not r["chemical_name"].strip():
            errors.append(f"{r['source_record_key']}: invalid chemical addition")
    days = [(r["system"], r["tested_at"][:10]) for r in wq]
    errors += [f"two water quality rows for {d}" for d in {d for d in days if days.count(d) > 1}]
    if errors:
        sys.exit("Invalid rows:\n  " + "\n  ".join(errors))


def relation(name, rows, cols, temp):
    if rows:
        body = "(values\n" + ",\n".join("  (" + ", ".join(lit(r[c]) for c in cols) + ")" for r in rows) + \
               f"\n) v({', '.join(cols)})"
    else:
        body = "(select " + ", ".join(f"null::text as {c}" for c in cols) + " where false) v"
    return f"drop table if exists pg_temp.{name};\n  create temp table {name} on commit drop as select * from {body};" if temp \
        else f"{name} as (select * from {body})"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("bundle", type=Path)
    ap.add_argument("--recorder-email", required=True, help="existing profile credited as recorded_by")
    args = ap.parse_args()
    bundle = args.bundle.resolve()
    batch = json.loads((bundle / "bundle.json").read_text())["batch"]

    wq, ch, n_decisions = apply_decisions(bundle, read(bundle / "water_quality_clean.csv"),
                                          read(bundle / "chemical_additions_clean.csv"))
    validate(wq, ch)
    write(bundle / "water_quality_final.csv", wq)
    write(bundle / "chemical_additions_final.csv", ch)
    for r in wq + ch:
        r["k"] = r["source_record_key"]
    marker = f"Import batch {batch} / {uuid.uuid4()}"
    for rows, field in ((wq, "notes"), (ch, "reason")):
        for r in rows:
            r[field] = "; ".join(filter(None, (r[field], marker)))
    systems = sorted({r["system"] for r in wq + ch})
    n_wq, n_ch = len(wq), len(ch)
    recorder = f"(select id from core.profiles where email = {lit(args.recorder_email)})"
    batch_rels = lambda temp: (relation("batch_wq", wq, WQ, temp), relation("batch_chem", ch, CH, temp))

    wq_same_day = ("from batch_wq b join core.systems s on s.slug = b.system\n"
                   "  join core.water_quality_readings r on r.system_id = s.id\n"
                   f"   and (r.tested_at at time zone {PT})::date = (b.tested_at::timestamptz at time zone {PT})::date")
    ch_same_day = ("from batch_chem b join core.systems s on s.slug = b.system\n"
                   "  join core.chemical_additions r on r.system_id = s.id\n"
                   f"   and (r.added_at at time zone {PT})::date = (b.added_at::timestamptz at time zone {PT})::date\n"
                   "   and lower(r.chemical_name) = lower(b.chemical_name)")
    wq_notes = f"""concat_ws('; ', b.notes, case when exists (
      select 1
      from (values {", ".join(f"('{p}', b.{p}::numeric)" for p in NUM)}) m(k, val)
      cross join lateral (
        select tr.min_value, tr.max_value from core.water_quality_target_ranges tr
        where tr.parameter_key = m.k and (tr.system_id = s.id or tr.system_id is null)
        order by (tr.system_id is not null) desc limit 1
      ) r
      where m.val < r.min_value or m.val > r.max_value
    ) then 'Outside target range' end)"""
    wq_exact = ("from batch_wq b join core.systems s on s.slug = b.system\n"
                f"  join core.water_quality_readings r on r.system_id = s.id and r.recorded_by = {recorder}\n"
                "   and r.tested_at = b.tested_at::timestamptz and r.ph_source is not distinct from b.ph_source\n"
                f"   and r.notes = {wq_notes}\n"
                "   and r.recorder_initials is not distinct from b.recorder_initials and "
                + " and ".join(f"r.{p} is not distinct from b.{p}::numeric" for p in NUM))
    ch_exact = ("from batch_chem b join core.systems s on s.slug = b.system\n"
                f"  join core.chemical_additions r on r.system_id = s.id and r.recorded_by = {recorder}\n"
                "   and r.added_at = b.added_at::timestamptz and r.chemical_name = b.chemical_name\n"
                "   and r.amount = b.amount::numeric and r.unit = b.unit\n"
                "   and r.reason is not distinct from b.reason\n"
                "   and r.recorder_initials is not distinct from b.recorder_initials")
    header = (f"-- Batch {batch}: {n_wq} water_quality_readings, {n_ch} chemical_additions, "
              f"{n_decisions} staff decisions applied.\n-- Generated by refresh_to_sql.py; run by a human in the "
              "Supabase SQL Editor after confirming the project ref.\n")
    ctes = ",\n".join(batch_rels(False))
    out = bundle / "sql"
    out.mkdir(exist_ok=True)

    (out / "00_preflight_readonly.sql").write_text(header + f"""-- READ ONLY. Every row must show ok = true. Conflict details are source_record_keys: send them to
-- staff, record DROP (field `row`) or a fix in decisions.csv, and regenerate.
with {ctes}
select 'recorder profile exists' as check, count(*) = 1 as ok, count(*)::text as detail
  from core.profiles where email = {lit(args.recorder_email)}
union all
select 'all {len(systems)} systems exist', count(*) = {len(systems)}, coalesce(string_agg(slug, ', ' order by slug), 'none')
  from core.systems where slug in ({", ".join(lit(s) for s in systems)})
union all
select 'no water quality already recorded on batch system-days', count(*) = 0,
  coalesce(string_agg(distinct b.k, ', '), 'none')
  {wq_same_day}
union all
select 'no same chemical already recorded on batch system-days', count(*) = 0,
  coalesce(string_agg(distinct b.k, ', '), 'none')
  {ch_same_day}
union all
select 'earlier import by this recorder present (check the latest date)', count(*) > 0,
  count(*)::text || ' water quality rows, latest ' || coalesce(max(tested_at)::date::text, 'none')
  from core.water_quality_readings where recorded_by = {recorder};
""")

    wq_rel, ch_rel = batch_rels(True)
    (out / "01_import.sql").write_text(header + f"""-- One atomic block: any failed guard rolls back everything.
do $import$
declare
  n bigint;
  conflicts text;
begin
  {wq_rel}
  {ch_rel}
  if not exists (select 1 from core.profiles where email = {lit(args.recorder_email)}) then
    raise exception 'Recorder profile not found';
  end if;
  select count(*) into n from core.systems where slug in ({", ".join(lit(s) for s in systems)});
  if n <> {len(systems)} then raise exception 'Expected {len(systems)} systems, found %', n; end if;
  select string_agg(distinct b.k, ', ') into conflicts
  {wq_same_day};
  if conflicts is not null then raise exception 'Water quality already recorded for: %', conflicts; end if;
  select string_agg(distinct b.k, ', ') into conflicts
  {ch_same_day};
  if conflicts is not null then raise exception 'Chemical already recorded for: %', conflicts; end if;

  insert into core.water_quality_readings
    (system_id, tested_at, recorded_by, recorder_initials, ph_source, notes, {", ".join(NUM)})
  select s.id, b.tested_at::timestamptz, {recorder}, b.recorder_initials, b.ph_source,
    {wq_notes},
    {", ".join(f"b.{p}::numeric" for p in NUM)}
  from batch_wq b join core.systems s on s.slug = b.system;
  get diagnostics n = row_count;
  if n <> {n_wq} then raise exception 'Expected {n_wq} water quality rows, inserted %', n; end if;

  insert into core.chemical_additions
    (system_id, chemical_name, amount, unit, added_at, reason, recorded_by, recorder_initials)
  select s.id, b.chemical_name, b.amount::numeric, b.unit, b.added_at::timestamptz, b.reason, {recorder},
    b.recorder_initials
  from batch_chem b join core.systems s on s.slug = b.system;
  get diagnostics n = row_count;
  if n <> {n_ch} then raise exception 'Expected {n_ch} chemical additions, inserted %', n; end if;

  raise notice 'Batch {batch} loaded: {n_wq} water quality, {n_ch} chemical additions';
end
$import$;
""")

    (out / "02_verify_readonly.sql").write_text(header + f"""-- READ ONLY. After 01: found = expected and import_transactions = 1. After 99: found = 0.
with {ctes}
select 'water_quality_readings' as tbl, {n_wq} as expected, count(distinct r.id) as found,
  count(distinct r.entered_at) as import_transactions
  {wq_exact}
union all
select 'chemical_additions', {n_ch}, count(distinct r.id), count(distinct r.entered_at)
  {ch_exact};
""")

    (out / "99_rollback_batch.sql").write_text(header + f"""-- Deletes ONLY this batch's rows, matched by content and recorder, and only if every row is found
-- exactly once from a single import transaction. Otherwise it aborts and deletes nothing.
do $rollback$
declare
  n bigint;
  tx bigint;
begin
  {wq_rel}
  {ch_rel}
  drop table if exists pg_temp.rollback_wq, pg_temp.rollback_chem;
  create temp table rollback_wq on commit drop as select distinct r.id, r.entered_at
  {wq_exact};
  create temp table rollback_chem on commit drop as select distinct r.id, r.entered_at
  {ch_exact};
  select count(*), count(distinct entered_at) into n, tx from rollback_wq;
  if n <> {n_wq} or tx > 1 then raise exception 'Water quality: matched % rows from % transactions, expected {n_wq} from 1', n, tx; end if;
  select count(*), count(distinct entered_at) into n, tx from rollback_chem;
  if n <> {n_ch} or tx > 1 then raise exception 'Chemicals: matched % rows from % transactions, expected {n_ch} from 1', n, tx; end if;
  select count(distinct entered_at) into tx from (
    select entered_at from rollback_wq union all select entered_at from rollback_chem
  ) matched;
  if tx > 1 then raise exception 'Batch rows span multiple import transactions'; end if;

  delete from core.water_quality_readings where id in (select id from rollback_wq);
  delete from core.chemical_additions where id in (select id from rollback_chem);
  raise notice 'Batch {batch} rolled back';
end
$rollback$;
""")
    print(f"{bundle.name}: {n_wq} water quality, {n_ch} chemical additions, {n_decisions} decisions -> {out}")


if __name__ == "__main__":
    main()
