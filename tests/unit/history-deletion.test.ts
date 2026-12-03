import assert from "node:assert/strict";
import test from "node:test";

import { datasetForTable, deletedMessage, groupByTable, restoreHistoryRecords, type HistoryRecordRef } from "@/lib/history/deletion";

test("selected records group by table with sorted, unique ids", () => {
  assert.deepEqual(
    groupByTable([
      { dataset: "star_treatment", id: 9 },
      { dataset: "daily_check", id: 5 },
      { dataset: "daily_check", id: 2 },
      { dataset: "daily_check", id: 5 },
    ]),
    [
      { table: "daily_checks", dataset: "daily_check", ids: [2, 5] },
      { table: "star_treatments", dataset: "star_treatment", ids: [9] },
    ],
  );
});

test("table names map back to datasets", () => {
  assert.equal(datasetForTable("feeding_logs"), "feeding");
  assert.equal(datasetForTable("attachments"), null);
});

test("delete messages report records someone else already removed", () => {
  assert.equal(deletedMessage(1, 1), "1 record deleted.");
  assert.equal(deletedMessage(2, 3), "2 records deleted. 1 record had already been removed.");
  assert.equal(deletedMessage(0, 2), "Nothing was deleted. The selected records were already removed.");
});

test("Undo continues after a failure and retains only failed records for retry", async () => {
  const targets: HistoryRecordRef[] = [
    { dataset: "daily_check", id: 1 },
    { dataset: "feeding", id: 2 },
    { dataset: "maintenance", id: 3 },
  ];
  const attempted: number[] = [];
  const result = await restoreHistoryRecords(targets, async ({ id }) => {
    attempted.push(id);
    return { error: id === 2 ? { message: "Network unavailable" } : null };
  });
  assert.deepEqual(attempted, [1, 2, 3]);
  assert.equal(result.restored, 2);
  assert.deepEqual(result.remaining, [targets[1]]);
  assert.equal(result.message, "2 records restored. Restore failed: Network unavailable");
  const retry = await restoreHistoryRecords(result.remaining, async ({ id }) => {
    attempted.push(id);
    return { error: null };
  });
  assert.deepEqual(attempted, [1, 2, 3, 2]);
  assert.equal(retry.message, "1 record restored.");
  assert.deepEqual(retry.remaining, []);
});

test("a concurrent restore does not block Undo for other records", async () => {
  const result = await restoreHistoryRecords([
    { dataset: "daily_check", id: 1 },
    { dataset: "daily_check", id: 2 },
  ], async ({ id }) => ({
    error: id === 1 ? { code: "23505", message: "This record has already been restored." } : null,
  }));
  assert.equal(result.restored, 1);
  assert.deepEqual(result.remaining, []);
  assert.equal(result.message, "1 record restored. 1 record had already been restored.");
});
