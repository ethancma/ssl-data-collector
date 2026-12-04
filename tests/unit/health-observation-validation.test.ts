import assert from "node:assert/strict";
import test from "node:test";

import { healthObservationSchema } from "@/lib/validation/health-observation";

const observation = (overrides: Record<string, unknown> = {}) => ({
  date: "2026-11-19",
  time: "08:30",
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
  assert.equal(healthObservationSchema.parse(observation({ spineCount: " 3 " })).spineCount, 3);
  assert.equal(healthObservationSchema.parse(observation()).spineCount, null);
  assert.equal(healthObservationSchema.parse(observation({ spineCount: undefined })).spineCount, null);
});

test("spines found rejects zero, negative, and decimal counts", () => {
  for (const spineCount of ["0", "-1", "2.5", "abc"]) {
    const result = healthObservationSchema.safeParse(observation({ spineCount }));
    assert.equal(result.success, false, spineCount);
    assert.deepEqual(result.error?.issues[0]?.path, ["spineCount"], spineCount);
  }
});

test("spines found is dropped when Spine drop is not selected", () => {
  const result = healthObservationSchema.parse(
    observation({ issues: ["balding"], spineCount: "0" }),
  );
  assert.deepEqual(result.issues, ["balding"]);
  assert.equal(result.spineCount, null);
});

test("arm curling requires one of the preset percentages", () => {
  for (const percentage of ["10", "25", "50", "75", "100"]) {
    assert.equal(
      healthObservationSchema.parse(observation({
        issues: ["arm_curling"],
        armCurlingPercent: percentage,
      })).armCurlingPercent,
      Number(percentage),
    );
  }

  for (const percentage of ["", "0", "15", "101", "25.5", "abc"]) {
    const result = healthObservationSchema.safeParse(observation({
      issues: ["arm_curling"],
      armCurlingPercent: percentage,
    }));
    assert.equal(result.success, false, percentage || "missing");
    assert.deepEqual(result.error?.issues[0]?.path, ["armCurlingPercent"]);
  }
});

test("arm curling percentage is cleared when Arm curling is not selected", () => {
  const result = healthObservationSchema.parse(observation({
    issues: ["balding"],
    armCurlingPercent: "50",
  }));
  assert.equal(result.armCurlingPercent, null);
});
