import assert from "node:assert/strict";
import test from "node:test";

import {
  healthObservationRowSchema,
  healthObservationSchema,
} from "@/lib/validation/health-observation";

const observation = (overrides: Record<string, unknown> = {}) => ({
  animalId: "1",
  tankId: "2",
  severity: "2",
  issues: ["spine_drop"],
  spineCount: "",
  armCurlingPercent: "",
  notes: "",
  ...overrides,
});

test("spines found saves a positive whole number and blank as unknown", () => {
  assert.equal(healthObservationRowSchema.parse(observation({ spineCount: " 3 " })).spineCount, 3);
  assert.equal(healthObservationRowSchema.parse(observation()).spineCount, null);
  assert.equal(healthObservationRowSchema.parse(observation({ spineCount: undefined })).spineCount, null);
});

test("spines found rejects zero, negative, and decimal counts", () => {
  for (const spineCount of ["0", "-1", "2.5", "abc"]) {
    const result = healthObservationRowSchema.safeParse(observation({ spineCount }));
    assert.equal(result.success, false, spineCount);
    assert.deepEqual(result.error?.issues[0]?.path, ["spineCount"], spineCount);
  }
});

test("spines found is dropped when Spine drop is not selected", () => {
  const result = healthObservationRowSchema.parse(
    observation({ issues: ["balding"], spineCount: "0" }),
  );
  assert.deepEqual(result.issues, ["balding"]);
  assert.equal(result.spineCount, null);
});

test("arm curling requires one of the preset percentages", () => {
  for (const percentage of ["10", "25", "50", "75", "100"]) {
    assert.equal(
      healthObservationRowSchema.parse(observation({
        issues: ["arm_curling"],
        armCurlingPercent: percentage,
      })).armCurlingPercent,
      Number(percentage),
    );
  }

  for (const percentage of ["", "0", "15", "101", "25.5", "abc"]) {
    const result = healthObservationRowSchema.safeParse(observation({
      issues: ["arm_curling"],
      armCurlingPercent: percentage,
    }));
    assert.equal(result.success, false, percentage || "missing");
    assert.deepEqual(result.error?.issues[0]?.path, ["armCurlingPercent"]);
  }
});

test("arm curling percentage is cleared when Arm curling is not selected", () => {
  const result = healthObservationRowSchema.parse(observation({
    issues: ["balding"],
    armCurlingPercent: "50",
  }));
  assert.equal(result.armCurlingPercent, null);
});

const batch = (rows: Record<string, unknown>[], overrides: Record<string, unknown> = {}) => ({
  date: "2026-11-19",
  time: "08:30",
  observationPeriod: "AM",
  recorderInitials: "et",
  rows,
  ...overrides,
});

test("every animal needs a severity before the batch is valid", () => {
  const blank = observation({ animalId: "3", severity: "", issues: [] });
  const result = healthObservationSchema.safeParse(batch([observation(), blank]));
  assert.equal(result.success, false);
  assert.deepEqual(
    [...new Set(result.error?.issues.map((issue) => issue.path.join(".")))],
    ["rows.1.severity"],
  );

  const reviewed = healthObservationSchema.parse(batch([observation(), { ...blank, severity: "1" }]));
  assert.deepEqual(reviewed.rows.map((row) => [row.animalId, row.severity]), [[1, 2], [3, 1]]);
  assert.equal(reviewed.recorderInitials, "et");
});

test("an empty roster can't be saved", () => {
  assert.equal(healthObservationSchema.safeParse(batch([])).success, false);
});

test("the batch needs an AM or PM observation period", () => {
  for (const observationPeriod of [undefined, "", "Noon"]) {
    const result = healthObservationSchema.safeParse(batch([observation()], { observationPeriod }));
    assert.equal(result.success, false, String(observationPeriod));
    assert.deepEqual(result.error?.issues[0]?.path, ["observationPeriod"]);
    assert.equal(result.error?.issues[0]?.message, "Choose AM or PM");
  }
  for (const observationPeriod of ["AM", "PM"]) {
    assert.equal(healthObservationSchema.parse(batch([observation()], { observationPeriod })).observationPeriod, observationPeriod);
  }
});
