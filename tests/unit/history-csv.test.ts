import assert from "node:assert/strict";
import test from "node:test";

import { buildCsv, csvCell } from "@/lib/history/csv";
import { DATASET_COLUMNS, columnsFor, type HistoryRow } from "@/lib/history/datasets";

const row = (overrides: Partial<HistoryRow> = {}): HistoryRow => ({
  dataset: "health_observation",
  id: 1,
  occurred_at: "2026-10-12T17:00:00Z",
  occurred_on: "2026-10-12",
  system_id: 3,
  system_name: "Graham",
  tank_id: 2,
  tank_name: "Lower-9L",
  animal_id: 1,
  animal_name: "SSL25",
  recorded_by: 2,
  recorded_by_name: "Test Technician",
  entered_at: "2026-10-12T17:05:00Z",
  notes: null,
  ...overrides,
});

test("cells are always quoted and embedded quotes are doubled", () => {
  assert.equal(csvCell("plain"), '"plain"');
  assert.equal(csvCell('say "hi", then (leave)'), '"say ""hi"", then (leave)"');
  assert.equal(csvCell("two\nlines"), '"two\nlines"');
  assert.equal(csvCell(""), '""');
});

test("a leading formula character gets an apostrophe prefix", () => {
  for (const trigger of ["=SUM(A1)", "+1", "-1", "@cmd", "\tindented", "\rreturn"]) {
    assert.equal(csvCell(trigger), `"'${trigger}"`);
  }
  assert.equal(csvCell("a=b"), '"a=b"');
});

test("the CSV starts with a BOM and uses CRLF line breaks", () => {
  const csv = buildCsv(columnsFor("maintenance"), [row({ dataset: "maintenance", task_type: "sump_flush", recorder_initials: "CdJ" })]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  const lines = csv.slice(1).split("\r\n");
  assert.equal(lines.length, 2);
  assert.equal(lines[0], '"Time","System","Task","Recorded by","Initials","Notes"');
  assert.match(lines[1], /^"Oct 12, 2026, 10:00 AM","Graham","Sump flush","Test Technician","CdJ",""$/);
});

test("arrays are joined with semicolons using the issue labels", () => {
  const csv = buildCsv(DATASET_COLUMNS.health_observation, [row({ issues: ["lesion", "arm_drop"], severity: 4, has_photo: true, notes: "=oops" })]);
  const [, line] = csv.slice(1).split("\r\n");
  assert.match(line, /"4","Lesion; Arm drop","","","Yes","Test Technician","","'=oops"$/);
});

test("health rows export Balding and the spines found count", () => {
  const csv = buildCsv(DATASET_COLUMNS.health_observation, [row({ issues: ["spine_drop", "balding"], severity: 2, spine_count: 3, has_photo: false })]);
  const [header, line] = csv.slice(1).split("\r\n");
  assert.match(header, /"Issues","Spines found","Arms curling \(%\)","Photo"/);
  assert.match(line, /"2","Spine drop; Balding","3","","No",/);
});

test("health CSV exports the observation period and leaves unrecorded periods blank", () => {
  const csv = buildCsv(columnsFor("health_observation"), [
    row({ observation_period: "PM" }),
    row({ observation_period: null }),
  ]);
  const [header, recorded, unrecorded] = csv.slice(1).split("\r\n");
  assert.match(header, /^"Time","Period",/);
  assert.match(recorded, /^"Oct 12, 2026, 10:00 AM","PM",/);
  assert.match(unrecorded, /^"Oct 12, 2026, 10:00 AM","",/);
});

test("daily check CSV distinguishes checked, unchecked, and not recorded sump levels", () => {
  const csv = buildCsv(columnsFor("daily_check"), [true, false, null].map((sump_level_checked) =>
    row({ dataset: "daily_check", water_running: true, sump_level_checked })));
  const [header, ...lines] = csv.slice(1).split("\r\n");
  assert.match(header, /"Water running","Sump level checked"/);
  assert.deepEqual(lines.map((line) => line.match(/"Yes","(Yes|No|Not recorded)",/)?.[1]), [
    "Yes", "No", "Not recorded",
  ]);
});

test("feeding CSV keeps follow-up initials separate from the feeding's initials", () => {
  const csv = buildCsv(columnsFor("feeding"), [row({ dataset: "feeding", recorder_initials: "IN", consumption_status: "full", consumption_recorder_initials: "CdJ" })]);
  const [header, line] = csv.slice(1).split("\r\n");
  assert.match(header, /"Consumption","Checked","Consumption initials","Recorded by","Initials",/);
  assert.match(line, /"Full","","CdJ","Test Technician","IN",/);
});

test("health rows export the arm-curling percentage", () => {
  const csv = buildCsv(DATASET_COLUMNS.health_observation, [
    row({ issues: ["arm_curling"], severity: 2, spine_count: null, arm_curling_percent: 75, has_photo: false }),
  ]);
  const [header, line] = csv.slice(1).split("\r\n");
  assert.match(header, /"Spines found","Arms curling \(%\)","Photo"/);
  assert.match(line, /"Arm curling","","75","No",/);
});

test("missing recorder names read Unknown and empty cells stay empty", () => {
  const csv = buildCsv(columnsFor("all"), [row({ recorded_by_name: null, tank_name: null, animal_name: null })]);
  const [header, line] = csv.slice(1).split("\r\n");
  assert.equal(header, '"Time","Dataset","System","Tank","Animal","Recorded by","Initials"');
  assert.match(line, /"Graham","","","Unknown",""$/);
});

test("water quality exports one column per parameter and an empty header-only file has no rows", () => {
  const columns = columnsFor("water_quality");
  assert.deepEqual(columns.map((column) => column.label).slice(2, 12), [
    "pH source", "pH", "Magnesium (ppm)", "Ammonia (ppm)", "Alkalinity (dKH)", "Calcium (ppm)", "Phosphate (ppm)", "Salinity (ppt)", "Nitrate (ppm)", "Nitrite (ppb)",
  ]);
  assert.equal(buildCsv(columns, []).slice(1).split("\r\n").length, 1);
});
