import assert from "node:assert/strict";
import test from "node:test";

import { prepareHistoryCorrection } from "@/lib/history/correction";

test("daily check corrections only include changed operational fields", () => {
  const result = prepareHistoryCorrection(
    "daily_check",
    { water_running: false, temperature: "22.5", notes: "fixed", recorded_by: 999, checked_at: "changed" },
    new Set(["temperature", "notes", "recorded_by", "checked_at"]),
    { water_running: false, temperature: 22, notes: "old", recorded_by: 1, checked_at: "old" },
    "2026-12-02T18:00:00.000Z",
  );

  assert.deepEqual(result, {
    ok: true,
    correction: {
      kind: "table",
      table: "daily_checks",
      values: { temperature: 22.5, notes: "fixed" },
    },
  });
});

test("a daily check correction distinguishes not recorded from not checked", () => {
  for (const [current, draft, expected] of [[null, "false", false], [true, "", null]] as const) {
    const result = prepareHistoryCorrection(
      "daily_check",
      { water_running: true, sump_level_checked: draft, temperature: "", notes: "" },
      new Set(["sump_level_checked"]),
      { sump_level_checked: current },
      "2026-12-02T18:00:00.000Z",
    );
    assert.deepEqual(result, {
      ok: true,
      correction: { kind: "table", table: "daily_checks", values: { sump_level_checked: expected } },
    });
  }
});

test("feeding consumption sets or clears its checked timestamp only when changed", () => {
  const set = prepareHistoryCorrection(
    "feeding",
    { food_catalog_id: "3", amount_value: "", consumption_status: "partial", notes: "" },
    new Set(["consumption_status"]),
    { food_catalog_id: 3, amount_value: null, consumption_status: null, consumption_checked_at: null, notes: null },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(set.ok, true);
  if (set.ok) {
    assert.deepEqual(set.correction, {
      kind: "table",
      table: "feeding_logs",
      values: {
        consumption_status: "partial",
        consumption_checked_at: "2026-12-02T18:00:00.000Z",
      },
    });
  }

  const clear = prepareHistoryCorrection(
    "feeding",
    { food_catalog_id: "3", amount_value: "", consumption_status: "", notes: "" },
    new Set(["consumption_status"]),
    { food_catalog_id: 3, amount_value: null, consumption_status: "unknown", consumption_checked_at: "previous", consumption_recorder_initials: "CdJ", notes: null },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(clear.ok, true);
  if (clear.ok) {
    assert.deepEqual(clear.correction.kind === "table" ? clear.correction.values : null, {
      consumption_status: null,
      consumption_checked_at: null,
      consumption_recorder_initials: null,
    });
  }

  const unrelated = prepareHistoryCorrection(
    "feeding",
    { food_catalog_id: "3", amount_value: "2", consumption_status: "unknown", notes: "updated" },
    new Set(["notes"]),
    { food_catalog_id: 3, amount_value: 2, consumption_status: "unknown", consumption_checked_at: "previous", notes: null },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(unrelated.ok, true);
  if (unrelated.ok) {
    assert.deepEqual(unrelated.correction.kind === "table" ? unrelated.correction.values : null, { notes: "updated" });
  }

  const correction = prepareHistoryCorrection(
    "feeding",
    { food_catalog_id: "3", amount_value: "", consumption_status: "full", notes: "" },
    new Set(["consumption_status"]),
    { food_catalog_id: 3, amount_value: null, consumption_status: "partial", consumption_checked_at: "2026-12-01T18:00:00Z", notes: null },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(correction.ok, true);
  if (correction.ok && correction.correction.kind === "table") {
    assert.deepEqual(correction.correction.values, { consumption_status: "full" });
  }
});

test("correction validation rejects invalid values and skips no-op saves", () => {
  assert.deepEqual(
    prepareHistoryCorrection("chemical_addition", { chemical_name: "", amount: "0", unit: "", reason: "" }, new Set(["amount"]), {}, "now"),
    { ok: false, message: "Enter a chemical name" },
  );
  assert.deepEqual(
    prepareHistoryCorrection("maintenance", { task_type: "filter_change", notes: "" }, new Set(), {}, "now"),
    { ok: false, message: "No changes to save." },
  );
});

test("water quality corrections accept event date and time fields", () => {
  const result = prepareHistoryCorrection(
    "water_quality",
    {
      ph_source: "manual",
      notes: "",
      event_date: "2026-11-30",
      event_time: "10:30",
    },
    new Set(["event_time"]),
    { tested_at: "2026-11-30T17:00:00.000Z" },
    "",
  );
  assert.deepEqual(result, {
    ok: true,
    correction: {
      kind: "table",
      table: "water_quality_readings",
      values: { tested_at: "2026-11-30T18:30:00.000Z" },
    },
  });
});

test("editing health issues clears a spine count when Spine drop is removed", () => {
  const result = prepareHistoryCorrection(
    "health_observation",
    { severity: "2", issues: [], spine_count: "3", notes: "" },
    new Set(["issues"]),
    { severity: 2, issues: ["spine_drop"], spine_count: 3, notes: null },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.correction.kind === "table" ? result.correction.values : null, {
      issues: [],
      spine_count: null,
    });
  }
});

test("health corrections allow blank percentages and clear them when Arm curling is removed", () => {
  const missing = prepareHistoryCorrection(
    "health_observation",
    { severity: "2", issues: ["arm_curling"], spine_count: "", arm_curling_percent: "", notes: "" },
    new Set(["issues"]),
    { severity: 2, issues: [], spine_count: null, arm_curling_percent: null, notes: null },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(missing.ok, true);
  if (missing.ok && missing.correction.kind === "table") {
    assert.deepEqual(missing.correction.values, { issues: ["arm_curling"] });
  }

  const added = prepareHistoryCorrection(
    "health_observation",
    { severity: "2", issues: ["arm_curling"], spine_count: "", arm_curling_percent: "75", notes: "" },
    new Set(["issues", "arm_curling_percent"]),
    { severity: 2, issues: [], spine_count: null, arm_curling_percent: null, notes: null },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(added.ok, true);
  if (added.ok && added.correction.kind === "table") {
    assert.deepEqual(added.correction.values, { issues: ["arm_curling"], arm_curling_percent: 75 });
  }

  const removed = prepareHistoryCorrection(
    "health_observation",
    { severity: "2", issues: [], spine_count: "", arm_curling_percent: "", notes: "" },
    new Set(["issues"]),
    { severity: 2, issues: ["arm_curling"], spine_count: null, arm_curling_percent: 50, notes: null },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(removed.ok, true);
  if (removed.ok && removed.correction.kind === "table") {
    assert.deepEqual(removed.correction.values, { issues: [], arm_curling_percent: null });
  }
});

test("unrelated health corrections preserve legacy Arm curling records without percentages", () => {
  const result = prepareHistoryCorrection(
    "health_observation",
    { severity: "2", issues: ["arm_curling"], spine_count: "", arm_curling_percent: "", notes: "corrected" },
    new Set(["notes"]),
    { severity: 2, issues: ["arm_curling"], spine_count: null, arm_curling_percent: null, notes: "original" },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(result.ok, true);
  if (result.ok && result.correction.kind === "table") {
    assert.deepEqual(result.correction.values, { notes: "corrected" });
  }
});

test("health corrections set an observation period on older rows and reject other values", () => {
  const result = prepareHistoryCorrection(
    "health_observation",
    { observation_period: "PM", severity: "2", issues: [], spine_count: "", arm_curling_percent: "", notes: "" },
    new Set(["observation_period"]),
    { observation_period: null, severity: 2, issues: [], spine_count: null, arm_curling_percent: null, notes: null },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(result.ok, true);
  if (result.ok && result.correction.kind === "table") {
    assert.deepEqual(result.correction.values, { observation_period: "PM" });
  }

  const invalid = prepareHistoryCorrection(
    "health_observation",
    { observation_period: "Noon", severity: "2", issues: [], spine_count: "", arm_curling_percent: "", notes: "" },
    new Set(["observation_period"]),
    { observation_period: "AM", severity: 2, issues: [], spine_count: null, arm_curling_percent: null, notes: null },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(invalid.ok, false);
});

test("health corrections can clear a recorded Arm curling percentage", () => {
  const result = prepareHistoryCorrection(
    "health_observation",
    { severity: "2", issues: ["arm_curling"], spine_count: "", arm_curling_percent: "", notes: "" },
    new Set(["arm_curling_percent"]),
    { severity: 2, issues: ["arm_curling"], spine_count: null, arm_curling_percent: 75, notes: null },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(result.ok, true);
  if (result.ok && result.correction.kind === "table") {
    assert.deepEqual(result.correction.values, { arm_curling_percent: null });
  }
});

test("correcting notes preserves an existing out-of-range historical temperature", () => {
  const result = prepareHistoryCorrection(
    "daily_check",
    { water_running: true, temperature: "55", notes: "corrected" },
    new Set(["notes"]),
    { water_running: true, temperature: 55, notes: "original" },
    "2026-12-02T18:00:00.000Z",
  );
  assert.equal(result.ok, true);
  if (result.ok && result.correction.kind === "table") {
    assert.deepEqual(result.correction.values, { notes: "corrected" });
  }
});

test("changed temperatures still enforce inclusive bounds", () => {
  for (const temperature of ["-1", "55"]) {
    const result = prepareHistoryCorrection(
      "daily_check",
      { water_running: true, temperature, notes: "" },
      new Set(["temperature"]),
      { water_running: true, temperature: 20, notes: null },
      "2026-12-02T18:00:00.000Z",
    );
    assert.deepEqual(result, { ok: false, message: "Enter a temperature between 0 and 50 °C" });
  }
  for (const temperature of ["0", "50"]) {
    const result = prepareHistoryCorrection(
      "daily_check",
      { water_running: true, temperature, notes: "" },
      new Set(["temperature"]),
      { water_running: true, temperature: 20, notes: null },
      "2026-12-02T18:00:00.000Z",
    );
    assert.equal(result.ok, true);
    if (result.ok && result.correction.kind === "table") {
      assert.deepEqual(result.correction.values, { temperature: Number(temperature) });
    }
  }
});

test("event time corrections convert Pacific wall time and never touch entered_at", () => {
  const current = { task_type: "other", notes: null, performed_at: "2026-11-30T17:00:00.000Z", entered_at: "2026-11-30T17:05:00.000Z" };
  const moved = prepareHistoryCorrection(
    "maintenance",
    { task_type: "other", notes: "", event_date: "2026-11-29", event_time: "08:15", entered_at: "2026-01-01T00:00:00.000Z" },
    new Set(["event_date", "event_time", "entered_at"]),
    current,
    "2026-12-02T18:00:00.000Z",
  );
  assert.deepEqual(moved, {
    ok: true,
    correction: { kind: "table", table: "maintenance_logs", values: { performed_at: "2026-11-29T16:15:00.000Z" } },
  });

  const unchanged = prepareHistoryCorrection(
    "maintenance",
    { task_type: "other", notes: "", event_date: "2026-11-30", event_time: "09:00" },
    new Set(["event_time"]),
    current,
    "2026-12-02T18:00:00.000Z",
  );
  assert.deepEqual(unchanged, { ok: false, message: "No changes to save." });

  const missing = prepareHistoryCorrection("maintenance", { task_type: "other", notes: "", event_date: "", event_time: "09:00" }, new Set(["event_date"]), current, "");
  assert.deepEqual(missing, { ok: false, message: "Enter the event date and time." });

  const springForward = prepareHistoryCorrection("maintenance", { task_type: "other", notes: "", event_date: "2026-03-08", event_time: "02:30" }, new Set(["event_time"]), current, "");
  assert.equal(springForward.ok, false);
});

test("star treatment time-only corrections pass administered_at to the single RPC payload", () => {
  const current = { treatment_type: "reef_dip", amount: null, unit: null, concentration: null, concentration_unit: null, notes: null, administered_at: "2026-11-30T17:00:00.000Z" };
  const draft = { treatment_type: "reef_dip", amount: "", unit: "", concentration: "", concentration_unit: "", notes: "", event_date: "2026-11-30", event_time: "10:30" };
  const result = prepareHistoryCorrection("star_treatment", draft, new Set(["event_time"]), current, "");
  assert.equal(result.ok, true);
  if (result.ok && result.correction.kind === "star-treatment") {
    assert.equal(result.correction.values.administered_at, "2026-11-30T18:30:00.000Z");
  }

  const notesOnly = prepareHistoryCorrection("star_treatment", { ...draft, event_time: "09:00", notes: "rinse" }, new Set(["notes"]), current, "");
  assert.equal(notesOnly.ok && notesOnly.correction.kind === "star-treatment" && notesOnly.correction.values.administered_at, null);
});
