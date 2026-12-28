import assert from "node:assert/strict";
import test from "node:test";

import type { HomeDashboardSourceData } from "@/app/protected/home/data";
import { deriveHomeDashboard } from "@/app/protected/home/derivations";

test("deriveHomeDashboard preserves Pacific-day totals and daily status", () => {
  const source: HomeDashboardSourceData = {
    systems: [{ id: 1, name: "Graham", requires_weekly_water_quality: true }],
    checks: [
      { system_id: 1, check_type: "AM", checked_at: "2026-09-26T15:00:00.000Z" },
      { system_id: 1, check_type: "PM", checked_at: "2026-09-27T06:30:00.000Z" },
      { system_id: 1, check_type: "PM", checked_at: "2026-09-27T08:30:00.000Z" },
    ],
    feedingLogs: [
      { fed_at: "2026-09-27T06:00:00.000Z", tank_id: 1, tanks: { system_id: 1 } },
    ],
    feedingSchedules: [],
    tanks: [{ id: 1, system_id: 1, name: "Tank 1" }],
    activitySchedules: [],
    filterChanges: [],
    waterQualityReadings: [
      { system_id: 1, tested_at: "2026-09-25T18:00:00.000Z", ph: 7.8 },
      { system_id: 1, tested_at: "2026-09-25T20:00:00.000Z", ph: 8.0 },
      { system_id: 1, tested_at: "2026-09-26T18:00:00.000Z", ph: 8.1 },
    ],
    chemicalAdditions: [{ added_at: "2026-09-27T06:15:00.000Z" }],
    recentHealthObservations: [
      {
        id: 7,
        observed_at: "2026-09-20T18:00:00.000Z",
        severity: 3,
        issues: ["arm_curling"],
        tanks: { systems: { name: "Graham" } },
      },
    ],
    healthObservationsToday: 8,
    animals: [{ quantity: 3 }, { quantity: 4 }],
    totalTanks: 2,
  };

  const dashboard = deriveHomeDashboard(source, new Date("2026-09-27T06:45:00.000Z"));

  assert.equal(dashboard.checksLogged, 2);
  assert.equal(dashboard.feedingLogsToday, 1);
  assert.equal(dashboard.chemicalAdditionsToday, 1);
  assert.equal(dashboard.healthObservationsToday, 8);
  assert.equal(dashboard.totalAnimals, 7);
  assert.deepEqual(dashboard.allClearSystems, ["Graham"]);
  assert.deepEqual(dashboard.waterQualityTrend, [7.9, 8.1]);
  assert.equal(dashboard.healthObservationEntries[0].issue, "Arm curling");
});

// Tuesday 2026-10-13, 14:30 Pacific; both checks and water are done so only feeding can be open.
const feedingSource = (
  overrides: Partial<HomeDashboardSourceData>,
): HomeDashboardSourceData => ({
  systems: [{ id: 1, name: "Graham", requires_weekly_water_quality: true }],
  checks: [
    { system_id: 1, check_type: "AM", checked_at: "2026-10-13T15:00:00.000Z" },
    { system_id: 1, check_type: "PM", checked_at: "2026-10-13T20:00:00.000Z" },
  ],
  feedingLogs: [],
  feedingSchedules: [],
  tanks: [
    { id: 1, system_id: 1, name: "Lower-14.6L" },
    { id: 2, system_id: 1, name: "Upper-30L" },
  ],
  activitySchedules: [],
  filterChanges: [],
  waterQualityReadings: [{ system_id: 1, tested_at: "2026-10-12T18:00:00.000Z", ph: 8 }],
  chemicalAdditions: [],
  recentHealthObservations: [],
  healthObservationsToday: 0,
  animals: [],
  totalTanks: 2,
  ...overrides,
});
const TUESDAY_NOW = new Date("2026-10-13T21:30:00.000Z");
const labels = (dashboard: ReturnType<typeof deriveHomeDashboard>) =>
  dashboard.attentionSystems.map(({ name, outstanding }) => ({ name, outstanding: outstanding.map((item) => item.label) }));
const schedule = (tank_position: string | null, weekdays: number[]) => ({
  system_id: 1,
  tank_position,
  size_liters: null,
  weekdays,
  updated_at: "2026-09-01T00:00:00.000Z",
});

test("Home flags feeding only when the schedule says it is due and unlogged", () => {
  const due = deriveHomeDashboard(
    feedingSource({ feedingSchedules: [schedule(null, [2])] }),
    TUESDAY_NOW,
  );
  assert.deepEqual(due.attentionSystems[0].outstanding, [
    { label: "Feeding", href: "/protected/daily-operations?type=feeding&system=1" },
  ]);

  const notScheduled = deriveHomeDashboard(
    feedingSource({ feedingSchedules: [schedule(null, [3])] }),
    TUESDAY_NOW,
  );
  assert.deepEqual(notScheduled.allClearSystems, ["Graham"]);

  const noSchedule = deriveHomeDashboard(feedingSource({}), TUESDAY_NOW);
  assert.deepEqual(noSchedule.allClearSystems, ["Graham"]);

  const fed = deriveHomeDashboard(
    feedingSource({
      feedingSchedules: [schedule(null, [2])],
      feedingLogs: [{ fed_at: "2026-10-13T17:00:00.000Z", tank_id: 1, tanks: { system_id: 1 } }],
    }),
    TUESDAY_NOW,
  );
  assert.deepEqual(fed.allClearSystems, ["Graham"]);
});

test("Home lists the tank groups still due when overrides differ", () => {
  const dashboard = deriveHomeDashboard(
    feedingSource({
      feedingSchedules: [schedule(null, [2]), schedule("lower", [2])],
      feedingLogs: [{ fed_at: "2026-10-13T17:00:00.000Z", tank_id: 1, tanks: { system_id: 1 } }],
    }),
    TUESDAY_NOW,
  );
  assert.deepEqual(labels(dashboard), [{ name: "Graham", outstanding: ["Feeding (Other tanks)"] }]);
});
test("weekly water quality is outstanding only for systems that require it", () => {
  const dashboard = deriveHomeDashboard(
    feedingSource({
      systems: [
        { id: 1, name: "Graham", requires_weekly_water_quality: true },
        { id: 2, name: "Header", requires_weekly_water_quality: false },
      ],
      checks: [1, 2].flatMap((system_id) => [
        { system_id, check_type: "AM", checked_at: "2026-10-13T15:00:00.000Z" },
        { system_id, check_type: "PM", checked_at: "2026-10-13T20:00:00.000Z" },
      ]),
      waterQualityReadings: [],
    }),
    TUESDAY_NOW,
  );

  assert.deepEqual(labels(dashboard), [{ name: "Graham", outstanding: ["Water quality"] }]);
  assert.deepEqual(dashboard.allClearSystems, ["Header"]);
});

const activity = (activity: string, weekdays: number[], system_id = 1) => ({
  system_id,
  activity,
  weekdays,
  updated_at: "2026-09-01T00:00:00.000Z",
});

test("a water-quality weekday replaces the weekly requirement for that system only", () => {
  const source = (weekday: number) =>
    feedingSource({
      systems: [
        { id: 1, name: "Graham", requires_weekly_water_quality: false },
        { id: 2, name: "Header", requires_weekly_water_quality: true },
      ],
      checks: [1, 2].flatMap((system_id) => [
        { system_id, check_type: "AM", checked_at: "2026-10-13T15:00:00.000Z" },
        { system_id, check_type: "PM", checked_at: "2026-10-13T20:00:00.000Z" },
      ]),
      activitySchedules: [activity("water_quality", [weekday])],
      // Graham last tested Thursday 10-08, so only days after that can be due.
      waterQualityReadings: [
        { system_id: 1, tested_at: "2026-10-08T18:00:00.000Z", ph: 8 },
        { system_id: 2, tested_at: "2026-10-12T18:00:00.000Z", ph: 8 },
      ],
    });

  assert.deepEqual(labels(deriveHomeDashboard(source(2), TUESDAY_NOW)), [
    { name: "Graham", outstanding: ["Water quality"] },
  ]);
  assert.deepEqual(labels(deriveHomeDashboard(source(1), TUESDAY_NOW)), [
    { name: "Graham", outstanding: ["Water quality overdue"] },
  ]);
  assert.deepEqual(deriveHomeDashboard(source(4), TUESDAY_NOW).allClearSystems, ["Graham", "Header"]);
});

test("filter swaps are listed when due or overdue and link to Maintenance", () => {
  const dashboard = deriveHomeDashboard(
    feedingSource({ activitySchedules: [activity("filter_change", [1])] }),
    TUESDAY_NOW,
  );
  assert.deepEqual(dashboard.attentionSystems[0].outstanding, [
    { label: "Filter swap overdue", href: "/protected/daily-operations?type=maintenance-log&system=1" },
  ]);

  const swapped = deriveHomeDashboard(
    feedingSource({
      activitySchedules: [activity("filter_change", [1])],
      filterChanges: [{ system_id: 1, performed_at: "2026-10-12T18:00:00.000Z" }],
    }),
    TUESDAY_NOW,
  );
  assert.deepEqual(swapped.allClearSystems, ["Graham"]);
});
