import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";

import { describeEntry, loadExistingEntries, matchingEntries, pacificDayRange, recordedMark, type EntryMatch } from "@/lib/daily-operations/existing-entries";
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

test("health observations match their period, and older rows without one match neither", () => {
  const rows = [
    row({ id: 1, dataset: "health_observation", animal_id: 4, observation_period: "AM" }),
    row({ id: 2, dataset: "health_observation", animal_id: 4, observation_period: "PM" }),
    row({ id: 3, dataset: "health_observation", animal_id: 4, observation_period: null }),
  ];
  assert.deepEqual(matchingEntries(rows, { animalId: 4, observationPeriod: "AM" }).map((r) => r.id), [1]);
  assert.deepEqual(matchingEntries(rows, { animalId: 4, observationPeriod: "PM" }).map((r) => r.id), [2]);
  assert.equal(
    describeEntry(rows[1]),
    "8:15 AM by Ana: PM, Rack A",
  );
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

function noticeClient(respond: (url: URL) => Response) {
  const calls: URL[] = [];
  const client = createClient("http://127.0.0.1:54321", "unit-test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        calls.push(url);
        return respond(url);
      },
    },
  });
  return { client, calls };
}

test("notice requests filter scope and type in the database and omit unused columns", async () => {
  const cases: { dataset: HistoryRow["dataset"]; match: EntryMatch; filters: Record<string, string> }[] = [
    { dataset: "daily_check", match: { systemIds: [1, 3], checkType: "PM" }, filters: { system_id: "in.(1,3)", check_type: "eq.PM" } },
    { dataset: "health_observation", match: { animalIds: [7], observationPeriod: "PM" }, filters: { animal_id: "in.(7)", observation_period: "eq.PM" } },
    { dataset: "feeding", match: { animalIds: [7, 9] }, filters: { animal_id: "in.(7,9)" } },
    { dataset: "chemical_addition", match: { systemId: 2, chemicalName: "Kalk- Wasser" }, filters: { system_id: "eq.2", chemical_name_key: "eq.kalkwasser" } },
    { dataset: "star_treatment", match: { animalIds: [7], treatmentType: "Reef Dip" }, filters: { animal_id: "in.(7)", treatment_type_key: "eq.reefdip" } },
    { dataset: "maintenance", match: { systemId: 2, taskType: "filter_change" }, filters: { system_id: "eq.2", task_type: "eq.filter_change" } },
  ];
  for (const { dataset, match, filters } of cases) {
    const { client, calls } = noticeClient(() => Response.json([]));
    await loadExistingEntries(client, dataset, "2026-03-08", match);
    assert.equal(calls.length, 1);
    const params = calls[0].searchParams;
    for (const [column, filter] of Object.entries(filters)) assert.equal(params.get(column), filter);
    assert.deepEqual(params.getAll("occurred_at"), ["gte.2026-03-08T08:00:00.000Z", "lt.2026-03-09T07:00:00.000Z"]);
    assert.equal(params.get("order"), "occurred_at.desc,id.desc");
    const columns = params.get("select")?.split(",") ?? [];
    assert.ok(columns.includes("recorded_by_name"));
    assert.ok(!columns.some((column) => ["*", "notes", "entered_at", "out_of_range", "issues"].includes(column)));
  }
});

test("notice requests read all matching pages, not only the newest 1000 entries", async () => {
  const rows = Array.from({ length: 1001 }, (_, index) => row({ id: 1001 - index }));
  const { client, calls } = noticeClient((url) => {
    assert.equal(url.searchParams.get("system_id"), "eq.1");
    const offset = Number(url.searchParams.get("offset"));
    return Response.json(rows.slice(offset, offset + Number(url.searchParams.get("limit"))));
  });
  const result = await loadExistingEntries(client, "daily_check", "2026-06-01", { systemId: 1 });
  assert.equal(result.error, null);
  assert.deepEqual(result.data?.map((row) => row.id), rows.map((row) => row.id));
  assert.deepEqual(calls.map((url) => url.searchParams.get("offset")), ["0", "1000"]);
});

test("empty or unselected scopes do not fetch other scopes' entries", async () => {
  const { client, calls } = noticeClient(() => { throw new Error("No request expected"); });
  for (const match of [null, { animalIds: [] }, { systemIds: [] }]) {
    assert.deepEqual(await loadExistingEntries(client, "feeding", "2026-06-01", match), { data: [], error: null });
  }
  assert.equal(calls.length, 0);
});

test("a later-page error is surfaced instead of showing an incomplete notice", async () => {
  const { client } = noticeClient((url) => Number(url.searchParams.get("offset")) === 0
    ? Response.json(Array.from({ length: 1000 }, (_, index) => row({ id: index + 1 })))
    : Response.json({ message: "permission denied", code: "42501" }, { status: 403 }));
  const result = await loadExistingEntries(client, "daily_check", "2026-06-01", { systemId: 1 });
  assert.equal(result.data, null);
  assert.equal(result.error?.message, "permission denied");
});
