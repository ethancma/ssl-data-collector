"""Build a review bundle from a new Water Quality & Treatment Log export. Never touches a database.

Run with the archive venv (it has openpyxl):
  $ARCHIVE/.venv/bin/python .github/skills/water-quality-import/scripts/refresh.py \
      --workbook "$ARCHIVE/originals/<export>.xlsx"

Extracts the workbook with $ARCHIVE/scripts/build.py into a temp dir, keeps only events not already
in prior bundles (content match: workbook row numbers shift between exports), applies the logged
auto-cleansing rules, and writes decisions.csv for anything staff must resolve.
"""
import argparse
import csv
import datetime as dt
import hashlib
import json
import os
import re
import statistics
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path
from zoneinfo import ZoneInfo

import openpyxl

PT = ZoneInfo("America/Los_Angeles")
PARAMS = ["alkalinity", "phosphate", "calcium", "ammonia", "magnesium", "ph", "salinity", "nitrate", "nitrite"]
# build.py output name, refresh-bundle name (raw, pre-cleansing rows)
FILES = {
    "wq": ("water_quality_readings.csv", "water_quality_candidates.csv"),
    "chem": ("chemical_additions.csv", "chemical_addition_candidates.csv"),
    "star": ("star_treatments.csv", "star_treatments_held.csv"),
}
LOADED_MARKER = "production_loaded.txt"
PLACEHOLDERS = {"", "-", "--", "—", "n/a", "na", "monday", "tuesday", "wednesday", "thursday", "friday",
                "saturday", "sunday"}
HACH_APEX_GAP = 0.5
NOTE_TOKEN = re.compile(r"^(?P<label>[A-Za-z ]+):\s*(?P<raw>.*)$")
MARKED_PH = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*\((h|hach|a|apex)\)\s*$", re.I)
APEX_NOTE = re.compile(r"Apex pH (\d+(?:\.\d+)?)")
NUMBER = re.compile(r"\d+(?:\.\d+)?")
INITIALS = re.compile(r"^[A-Z]{2,4}$")  # staff initials; fits the recorder_initials check


def read(path):
    with open(path, newline="") as f:
        return list(csv.DictReader(f))


def write(path, rows, fields):
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fields, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)


def prior_rows(dirs, kind):
    rows = []
    for d in dirs:
        hits = [d / name for name in FILES[kind] if (d / name).exists()]
        if kind != "star" and not hits:
            sys.exit(f"{d}: expected {' or '.join(FILES[kind])}")
        for p in hits:
            rows += read(p)
    return rows


def only_new(extracted, prior, cols):
    """Multiset difference on every column except source_row, so repeated identical events survive."""
    def key(r):
        return tuple(r.get(c, "") for c in cols if c != "source_row")
    seen = Counter(key(r) for r in prior)
    out = []
    for r in extracted:
        if seen[key(r)]:
            seen[key(r)] -= 1
        else:
            out.append(r)
    return out


def is_placeholder(v):
    return v is None or (isinstance(v, str) and v.strip().lower() in PLACEHOLDERS)


def record_key(batch, r):
    return f"{batch}:{r['source']}:{r['source_row']}"


def move_initials(r, field):
    """build.py puts the tester/doser initials first in notes/reason; they belong in recorder_initials."""
    tokens = [t for t in r[field].split("; ") if t]
    r["recorder_initials"] = tokens.pop(0) if tokens and INITIALS.match(tokens[0]) else ""
    r[field] = "; ".join(tokens)


def cleanse_wq(rows, prior, batch):
    kept, dropped, log, decisions = [], [], [], []
    for r in rows:
        r = dict(r)
        key = record_key(batch, r)

        def note(field, original, cleansed, rule, status):
            log.append(dict(table="wq", source_record_key=key, system=r["system"], event_at=r["tested_at"],
                            field=field, original=original, cleansed=cleansed, rule=rule, status=status))

        tokens = []
        for token in filter(None, r["notes"].split("; ")):
            m = NOTE_TOKEN.match(token)
            param = m and m["label"].lower().replace(" ", "")
            if not m or param not in PARAMS or r[param]:
                tokens.append(token)
                continue
            raw, marked = m["raw"], MARKED_PH.match(m["raw"])
            if param == "ph" and marked:
                r["ph"] = marked[1]
                r["ph_source"] = "manual" if marked[2].lower().startswith("h") else "apex_probe"
                note("ph", token, f"{marked[1]} ({r['ph_source']})", "(H)=Hach handheld, (A)=Apex probe", "applied")
            elif not NUMBER.search(raw):
                note(param, token, "", "placeholder mark, not a reading", "applied")
            elif raw.strip()[:1] in "<>":
                tokens.append(token)
                note(param, token, "", "beyond test range: value left blank, kept in notes", "flagged")
            else:
                tokens.append(token)
                decisions.append(dict(table="wq", source_record_key=key, system=r["system"], event_at=r["tested_at"],
                                      field=param, original=token, suggested=NUMBER.findall(raw)[-1], value="",
                                      reason="non-numeric cell; check the row notes, then enter a number, BLANK, or DROP"))
        r["notes"] = "; ".join(tokens)
        move_initials(r, "notes")

        for p in PARAMS:
            if r[p] and (float(r[p]) < 0 or (p == "salinity" and float(r[p]) == 0)):
                note(p, r[p], "", "zero salinity or negative value is a placeholder", "applied")
                r[p] = ""
        apex = APEX_NOTE.search(r["notes"])
        if r["ph_source"] == "manual" and r["ph"] and apex and abs(float(r["ph"]) - float(apex[1])) > HACH_APEX_GAP:
            note("ph", f"Hach {r['ph']} vs Apex {apex[1]}", r["ph"],
                 "Hach kept over Apex (staff decision 2026-12-02); Apex stays in notes", "flagged")
        pending = any(d["source_record_key"] == key for d in decisions)
        if not pending and not any(r[p] for p in PARAMS):
            note("row", "no readings left", "dropped", "not an observation", "applied")
            dropped.append(r)
            continue
        kept.append(r)

    for p in PARAMS:
        history = [float(r[p]) for r in prior if r.get(p)]
        if len(history) < 20:
            continue
        pct = statistics.quantiles(history, n=100)
        for r in kept:
            if r[p] and not pct[0] <= float(r[p]) <= pct[98]:
                log.append(dict(table="wq", source_record_key=record_key(batch, r), system=r["system"],
                                event_at=r["tested_at"], field=p, original=r[p], cleansed=r[p],
                                rule=f"outside prior 1st-99th percentile {pct[0]:g}-{pct[98]:g}; check notes",
                                status="flagged"))
    return kept, dropped, log, decisions


def cleanse_chem(rows, batch):
    kept, decisions = [], []
    for r in rows:
        r = dict(r)
        move_initials(r, "reason")
        kept.append(r)
        try:
            amount_ok = float(r["amount"]) > 0
        except ValueError:
            amount_ok = False
        for field, bad in (("amount", not amount_ok), ("unit", not r["unit"].strip()),
                           ("chemical_name", not r["chemical_name"].strip())):
            if bad:
                decisions.append(dict(table="chem", source_record_key=record_key(batch, r), system=r["system"],
                                      event_at=r["added_at"], field=field, original=r[field], suggested="",
                                      value="", reason=f"invalid {field}; enter a value or DROP"))
    return kept, decisions


def audit_tabs(workbook, extracted_sheets, since, last_event):
    """Classify every tab; hold new dated rows from tabs the parser does not extract (e.g. Header)."""
    audit, held = [], []
    wb = openpyxl.load_workbook(workbook, data_only=True, read_only=True)
    for ws in wb.worksheets:
        dated, blank_after, first, last, sheet_held = 0, 0, None, None, 0
        for i, row in enumerate(ws.iter_rows(values_only=True), 1):
            when = next((v for v in row if isinstance(v, dt.datetime)), None)
            if when is None:
                continue
            day = when.date()
            dated += 1
            first, last = min(first or day, day), max(last or day, day)
            values = [v for v in row if v is not when and not is_placeholder(v)]
            if not values:
                blank_after += bool(last_event and day > last_event)
            elif ws.title not in extracted_sheets and day >= since:
                sheet_held += 1
                held.append(dict(sheet=ws.title, row=i, date=day.isoformat(),
                                 values=" | ".join(str(v).strip() for v in values),
                                 status="held_no_system_attribution"))
        if ws.title in extracted_sheets:
            disposition = "extracted"
        else:
            disposition = f"not extracted; {sheet_held} new dated rows held" if sheet_held else "not extracted"
        audit.append(dict(sheet=ws.title, dated_rows=dated, first_date=first or "", last_date=last or "",
                          blank_dated_rows_after_last_event=blank_after, disposition=disposition))
    return audit, held


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--workbook", type=Path, required=True)
    ap.add_argument("--archive", type=Path, help="default: the workbook's grandparent (ssl-data-archives)")
    ap.add_argument("--prior", type=Path, action="append",
                    help=f"prior bundle dir (repeatable). Default: <archive>/clean plus refresh_* dirs with {LOADED_MARKER}")
    ap.add_argument("--out", type=Path, help="default: <archive>/clean/refresh_<YYYYMMDD>")
    args = ap.parse_args()

    workbook = args.workbook.resolve()
    archive = (args.archive or workbook.parent.parent).resolve()
    clean = archive / "clean"
    priors = args.prior or [clean, *sorted(p.parent for p in clean.glob(f"refresh_*/{LOADED_MARKER}"))]
    today = dt.datetime.now(PT).date()
    sha = hashlib.sha256(workbook.read_bytes()).hexdigest()
    batch = f"{today:%Y%m%d}_{sha[:12]}"
    out = args.out or clean / f"refresh_{today:%Y%m%d}"
    if out.exists():
        sys.exit(f"{out} already exists; pass --out or remove it")

    with tempfile.TemporaryDirectory() as stage:
        env = {**os.environ, "SSL_WQ_XLSX": str(workbook), "SSL_BUILD_OUT": stage}
        run = subprocess.run([str(archive / ".venv/bin/python"), str(archive / "scripts/build.py")],
                             env=env, capture_output=True, text=True)
        if run.returncode:
            sys.exit(f"build.py failed:\n{run.stdout}\n{run.stderr}")
        full = {k: read(Path(stage) / FILES[k][0]) for k in FILES}
        parser_issues = [r for r in read(Path(stage) / "issues.csv") if r["source"].startswith("wq:")]
    cols = {k: list(full[k][0]) for k in FILES}
    extracted = {k: [r for r in full[k] if r["source"].startswith("wq:")] for k in FILES}

    prior = {k: prior_rows(priors, k) for k in FILES}
    new = {k: only_new(extracted[k], prior[k], cols[k]) for k in FILES}
    since = dt.date.fromisoformat(max(r.get("tested_at") or r.get("added_at") for r in prior["wq"] + prior["chem"])[:10])
    new_dates = [r["tested_at"] for r in new["wq"]] + [r["added_at"] for r in new["chem"]]
    last_event = dt.date.fromisoformat(max(new_dates)[:10]) if new_dates else None

    wq, dropped, log, decisions = cleanse_wq(new["wq"], prior["wq"], batch)
    chem, chem_decisions = cleanse_chem(new["chem"], batch)
    decisions += chem_decisions
    sheets = {r["source"].split(":", 1)[1] for k in FILES for r in extracted[k]}
    audit, held_rows = audit_tabs(workbook, sheets, since, last_event)
    new_keys = {f"{r['source']}:{r['source_row']}" for r in new["wq"] + new["chem"]}
    issues = [r for r in parser_issues if f"{r['source']}:{r['row']}" in new_keys]

    out.mkdir(parents=True)

    def tagged(rows):
        return [{**r, "source_record_key": record_key(batch, r)} for r in rows]

    write(out / FILES["wq"][1], tagged(new["wq"]), cols["wq"] + ["source_record_key"])
    write(out / FILES["chem"][1], tagged(new["chem"]), cols["chem"] + ["source_record_key"])
    write(out / FILES["star"][1], tagged(new["star"]), cols["star"] + ["source_record_key"])
    write(out / "water_quality_clean.csv", tagged(wq), cols["wq"] + ["recorder_initials", "source_record_key"])
    write(out / "water_quality_dropped.csv", tagged(dropped), cols["wq"] + ["recorder_initials", "source_record_key"])
    write(out / "chemical_additions_clean.csv", tagged(chem), cols["chem"] + ["recorder_initials", "source_record_key"])
    write(out / "cleansing_log.csv", log,
          ["table", "source_record_key", "system", "event_at", "field", "original", "cleansed", "rule", "status"])
    write(out / "decisions.csv", decisions,
          ["table", "source_record_key", "system", "event_at", "field", "original", "suggested", "value", "reason"])
    write(out / "parser_issues.csv", issues, ["category", "source", "row", "detail"])
    write(out / "source_tab_audit.csv", audit, list(audit[0]))
    write(out / "unattributed_rows_held.csv", held_rows, ["sheet", "row", "date", "values", "status"])
    (out / "bundle.json").write_text(json.dumps(dict(
        batch=batch, workbook=str(workbook), sha256=sha, prior_bundles=[str(p) for p in priors],
        prior_latest_event_date=since.isoformat(), created=dt.datetime.now(PT).isoformat(timespec="seconds")),
        indent=2) + "\n")

    window = f"{min(new_dates)[:10]} to {max(new_dates)[:10]}" if new_dates else "none"
    blank_after = sum(a["blank_dated_rows_after_last_event"] for a in audit)
    (out / "refresh_report.md").write_text(f"""# Refresh {batch}

- Workbook: `{workbook.name}` (SHA-256 `{sha}`)
- Prior bundles: {", ".join(f"`{p.name}`" for p in priors)} (latest prior event {since})
- New events: {window}; {blank_after} pre-filled dated rows after that have no readings

| Table | Extracted | In prior bundles | New | Upload-ready after auto-cleansing |
|---|---|---|---|---|
| water quality | {len(extracted["wq"])} | {len(extracted["wq"]) - len(new["wq"])} | {len(new["wq"])} | {len(wq)} ({len(dropped)} dropped) |
| chemical additions | {len(extracted["chem"])} | {len(extracted["chem"]) - len(new["chem"])} | {len(new["chem"])} | {len(new["chem"])} |
| probiotic treatments | {len(extracted["star"])} | {len(extracted["star"]) - len(new["star"])} | {len(new["star"])} | 0 (held: no named-star attribution) |

- Leading tester/doser initials moved from notes/reason to `recorder_initials`: {sum(bool(r["recorder_initials"]) for r in wq + chem)} rows.
- Cleansing log: {sum(x["status"] == "applied" for x in log)} applied, {sum(x["status"] == "flagged" for x in log)} flagged.
- **Staff decisions pending: {len(decisions)}** (fill `value` in `decisions.csv`).
- Unattributed dated rows held from non-extracted tabs: {len(held_rows)}.
- Parser warnings on new rows: {len(issues)} (`parser_issues.csv`).
- Date-only rows are stamped noon Pacific by the parser; that time is not observed.

Next: resolve `decisions.csv`, then run `refresh_to_sql.py` (see the water-quality-import skill).
""")
    print((out / "refresh_report.md").read_text())


if __name__ == "__main__":
    main()
