import assert from "node:assert/strict";
import test from "node:test";

import { datasetForTable, deletedMessage, groupByTable } from "@/lib/history/deletion";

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
