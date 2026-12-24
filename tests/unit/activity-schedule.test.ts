import assert from "node:assert/strict";
import test from "node:test";

import {
  deriveFilterSwapStatus,
  deriveSystemActivities,
  deriveWaterQualityStatus,
  formatScheduleDate,
  latestTimestamp,
  nextScheduledDate,
} from "@/lib/systems/activity-schedule";

// Tuesday 2026-10-13, 14:30 Pacific. The Pacific week runs Mon 10-12 to Sun 10-18.
const NOW = new Date("2026-10-13T21:30:00Z");
const LONG_AGO = "2026-09-01T00:00:00Z";
const MON = 1;
const TUE = 2;
const THU = 4;
const SAT = 6;
const SUN = 7;

const water = (weekday: number, lastTestedAt: string | null, effectiveFrom = LONG_AGO, now = NOW) =>
  deriveWaterQualityStatus({ weekday, lastTestedAt, effectiveFrom, now });
const filter = (weekdays: number[], lastSwapAt: string | null, effectiveFrom = LONG_AGO, now = NOW) =>
  deriveFilterSwapStatus({ weekdays, lastSwapAt, effectiveFrom, now });

test("water quality is due on its weekday until a reading that week", () => {
  assert.deepEqual(water(TUE, null), { dueToday: true, nextDueDate: "2026-10-13", overdueSince: null });
  // Late Monday night Pacific is still this week, even though it is Tuesday in UTC.
  assert.deepEqual(water(TUE, "2026-10-13T06:30:00Z"), {
    dueToday: false,
    nextDueDate: "2026-10-20",
    overdueSince: null,
  });
});

test("a reading from last Sunday does not count for this week", () => {
  // 2026-10-11 23:30 Pacific (Sunday) is 06:30 UTC on Monday.
  assert.equal(water(TUE, "2026-10-12T06:30:00Z").dueToday, true);
});

test("a later weekday is upcoming, not due", () => {
  assert.deepEqual(water(THU, null), { dueToday: false, nextDueDate: "2026-10-15", overdueSince: null });
});

test("a past weekday with no reading this week is overdue until the week ends", () => {
  assert.deepEqual(water(MON, null), { dueToday: false, nextDueDate: "2026-10-19", overdueSince: "2026-10-12" });
  assert.equal(water(MON, "2026-10-13T16:00:00Z").overdueSince, null);
  // Sunday night is still the same week; Monday starts fresh.
  assert.equal(water(MON, null, LONG_AGO, new Date("2026-10-19T06:30:00Z")).overdueSince, "2026-10-12");
  assert.equal(water(MON, null, LONG_AGO, new Date("2026-10-19T08:00:00Z")).overdueSince, null);
});

test("water quality set or changed after its weekday is not overdue that week", () => {
  assert.equal(water(MON, null, "2026-10-12T20:00:00Z").overdueSince, null);
});

test("a filter swap is due on scheduled days and cleared only by a swap that day", () => {
  assert.deepEqual(filter([TUE, SAT], null, "2026-10-12T20:00:00Z"), {
    dueToday: true,
    nextDueDate: "2026-10-13",
    overdueSince: null,
  });
  // An early swap on Monday does not cover Tuesday.
  assert.equal(filter([TUE, SAT], "2026-10-12T18:00:00Z").dueToday, true);
  assert.deepEqual(filter([TUE, SAT], "2026-10-13T18:00:00Z"), {
    dueToday: false,
    nextDueDate: "2026-10-17",
    overdueSince: null,
  });
});

test("a missed filter swap stays overdue until any later swap, without moving future days", () => {
  // Saturday 10-10 missed; last swap was Tuesday 10-06.
  assert.equal(filter([TUE, SAT], "2026-10-06T18:00:00Z").overdueSince, "2026-10-10");
  // A Sunday catch-up clears it, and Tuesday is still due.
  const caughtUp = filter([TUE, SAT], "2026-10-11T18:00:00Z");
  assert.equal(caughtUp.overdueSince, null);
  assert.equal(caughtUp.dueToday, true);
});

test("filter swap overdue reports the earliest missed day, within the lookback", () => {
  assert.equal(filter([SAT], "2026-10-02T18:00:00Z").overdueSince, "2026-10-03");
  // Nothing ever logged: the lookback bounds the search (28 days before 10-13 is 09-15).
  assert.equal(filter([TUE], null).overdueSince, "2026-09-15");
  // Days up to the schedule's last edit never count as missed.
  assert.equal(filter([SAT], null, "2026-10-10T20:00:00Z").overdueSince, null);
});

test("deriveSystemActivities returns null for unscheduled activities", () => {
  assert.deepEqual(deriveSystemActivities({ schedules: [], lastTestedAt: null, lastSwapAt: null, now: NOW }), {
    waterQuality: null,
    filterSwap: null,
  });
  const result = deriveSystemActivities({
    schedules: [{ systemId: 1, activity: "filter_change", weekdays: [SUN], updatedAt: LONG_AGO }],
    lastTestedAt: null,
    lastSwapAt: "2026-10-11T18:00:00Z",
    now: NOW,
  });
  assert.equal(result.waterQuality, null);
  assert.deepEqual(result.filterSwap, { dueToday: false, nextDueDate: "2026-10-18", overdueSince: null });
});

test("nextScheduledDate includes the start day and wraps the week", () => {
  assert.equal(nextScheduledDate([TUE], "2026-10-13"), "2026-10-13");
  assert.equal(nextScheduledDate([MON], "2026-10-13"), "2026-10-19");
  assert.equal(nextScheduledDate([], "2026-10-13"), null);
});

test("formatScheduleDate names today, tomorrow, then a short date", () => {
  assert.equal(formatScheduleDate("2026-10-13", "2026-10-13"), "Today");
  assert.equal(formatScheduleDate("2026-10-14", "2026-10-13"), "Tomorrow");
  assert.equal(formatScheduleDate("2026-10-17", "2026-10-13"), "Sat, Oct 17");
});

test("latestTimestamp compares instants, not offset strings", () => {
  assert.equal(latestTimestamp(["2026-10-13T10:00:00+00:00", "2026-10-13T04:00:00-07:00"]), "2026-10-13T04:00:00-07:00");
  assert.equal(latestTimestamp([]), null);
});
