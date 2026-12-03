import assert from "node:assert/strict";
import test from "node:test";

import { describeEntry, matchingEntries, pacificDayRange, recordedMark } from "@/lib/daily-operations/existing-entries";
import type { HistoryRow } from "@/lib/history/datasets";

const row = (overrides: Partial<HistoryRow>): HistoryRow => ({
  dataset: "daily_check",
  id: 1,
  occurred_at: "2026-06-01T15:15:00Z",
  occurred_on: "2026-06-01",
  system_id: 1,
  system_name: "Rack A",
  tank_id: null,
  tank_name: null,
  animal_id: null,
  animal_name: null,
  recorded_by: 7,
  recorded_by_name: "Ana",
  data_source: "live",
  entered_at: "2026-06-01T15:16:00Z",
  notes: null,
  ...overrides,
});

test("matching requires every set key and ignores unset ones", () => {
  const rows = [
    row({ id: 1, check_type: "AM" }),
    row({ id: 2, check_type: "PM" }),
    row({ id: 3, system_id: 2, check_type: "AM" }),
  ];
  assert.deepEqual(matchingEntries(rows, { checkType: "AM" }).map((r) => r.id), [1, 3]);
  assert.deepEqual(matchingEntries(rows, { systemId: 1, checkType: "AM" }).map((r) => r.id), [1]);
  assert.deepEqual(matchingEntries(rows, {}).map((r) => r.id), [1, 2, 3]);
});

test("catalog names match regardless of case, spacing, and separators", () => {
  const rows = [
    row({ id: 1, dataset: "star_treatment", animal_id: 4, treatment_type: "reef_dip" }),
    row({ id: 2, dataset: "chemical_addition", chemical_name: "Kalk  Wasser" }),
  ];
  assert.deepEqual(matchingEntries(rows, { animalId: 4, treatmentType: "Reef Dip" }).map((r) => r.id), [1]);
  assert.deepEqual(matchingEntries(rows, { chemicalName: "kalk-wasser" }).map((r) => r.id), [2]);
  assert.deepEqual(matchingEntries(rows, { animalId: 5, treatmentType: "Reef Dip" }), []);
});

test("the Pacific day range follows daylight saving changes", () => {
  assert.deepEqual(pacificDayRange("2026-03-08"), {
    from: "2026-03-08T08:00:00.000Z",
    to: "2026-03-09T07:00:00.000Z",
  });
});

test("marks show the latest entry and how many more there are", () => {
  assert.equal(recordedMark([]), null);
  assert.equal(
    recordedMark([
      row({ id: 1, occurred_at: "2026-06-01T15:15:00Z", recorded_by_name: "Ana" }),
      row({ id: 2, occurred_at: "2026-06-01T16:30:00Z", recorded_by_name: null }),
    ]),
    "Recorded 9:30 AM by Unknown (+1 more)",
  );
});

test("entry descriptions name the detail and the most specific location", () => {
  assert.equal(
    describeEntry(row({ dataset: "maintenance", task_type: "filter_change" })),
    "8:15 AM by Ana: Filter change, Rack A",
  );
  assert.equal(
    describeEntry(row({ dataset: "health_observation", tank_name: "T1", animal_name: "Star 3" })),
    "8:15 AM by Ana: Star 3",
  );
});
