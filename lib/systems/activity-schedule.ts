import { addPacificCalendarDays, pacificDateKey } from "@/lib/pacific-date-time";
import { isoWeekday } from "@/lib/systems/feeding-schedule";

export type ScheduledActivity = "water_quality" | "filter_change";

// Filter swaps missed longer ago than this are not reported; loaders fetch at least this window of logs.
export const OVERDUE_LOOKBACK_DAYS = 28;

export type ActivityScheduleRow = {
  systemId: number;
  activity: ScheduledActivity;
  weekdays: number[];
  updatedAt: string;
};

export function toActivityScheduleRow(row: {
  system_id: number;
  activity: string;
  weekdays: number[];
  updated_at: string;
}): ActivityScheduleRow {
  return {
    systemId: row.system_id,
    activity: row.activity as ScheduledActivity,
    weekdays: row.weekdays,
    updatedAt: row.updated_at,
  };
}

export type ActivityStatus = {
  dueToday: boolean;
  // Pacific date key; today while it is still due.
  nextDueDate: string | null;
  // Pacific date key of the earliest scheduled day still not done.
  overdueSince: string | null;
};

// First scheduled Pacific date on or after fromKey.
export function nextScheduledDate(weekdays: readonly number[], fromKey: string) {
  for (let offset = 0; offset < 7; offset += 1) {
    const key = addPacificCalendarDays(fromKey, offset);
    if (weekdays.includes(isoWeekday(key))) return key;
  }
  return null;
}

// "Today", "Tomorrow", or "Tue, Dec 29".
export function formatScheduleDate(dateKey: string, todayKey: string) {
  if (dateKey === todayKey) return "Today";
  if (dateKey === addPacificCalendarDays(todayKey, 1)) return "Tomorrow";
  return new Date(`${dateKey}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

// Only a filter change logged on the scheduled day clears it that day; any later one clears a missed day.
// effectiveFrom is the schedule's updated_at: days up to and including it never count as missed.
export function deriveFilterSwapStatus(input: {
  weekdays: readonly number[];
  lastSwapAt: string | null;
  effectiveFrom: string;
  now: Date;
}): ActivityStatus {
  const todayKey = pacificDateKey(input.now);
  const swapKey = input.lastSwapAt ? pacificDateKey(input.lastSwapAt) : null;
  const scheduled = (key: string) => input.weekdays.includes(isoWeekday(key));
  const dueToday = scheduled(todayKey) && swapKey !== todayKey;

  const starts = [
    addPacificCalendarDays(todayKey, -OVERDUE_LOOKBACK_DAYS),
    addPacificCalendarDays(pacificDateKey(input.effectiveFrom), 1),
    ...(swapKey ? [addPacificCalendarDays(swapKey, 1)] : []),
  ];
  let overdueSince: string | null = null;
  for (let key = starts.reduce((max, start) => (start > max ? start : max)); key < todayKey; key = addPacificCalendarDays(key, 1)) {
    if (scheduled(key)) {
      overdueSince = key;
      break;
    }
  }

  return {
    dueToday,
    nextDueDate: dueToday ? todayKey : nextScheduledDate(input.weekdays, addPacificCalendarDays(todayKey, 1)),
    overdueSince,
  };
}

// Any reading in the Monday-Sunday Pacific week completes it, whether early, late, or partial.
export function deriveWaterQualityStatus(input: {
  weekday: number;
  lastTestedAt: string | null;
  effectiveFrom: string;
  now: Date;
}): ActivityStatus {
  const todayKey = pacificDateKey(input.now);
  const weekStart = addPacificCalendarDays(todayKey, 1 - isoWeekday(todayKey));
  const dueKey = addPacificCalendarDays(weekStart, input.weekday - 1);
  const testedKey = input.lastTestedAt ? pacificDateKey(input.lastTestedAt) : null;
  const tested = testedKey !== null && testedKey >= weekStart;

  return {
    dueToday: !tested && dueKey === todayKey,
    nextDueDate: !tested && dueKey >= todayKey ? dueKey : addPacificCalendarDays(dueKey, 7),
    overdueSince:
      !tested && dueKey < todayKey && dueKey > pacificDateKey(input.effectiveFrom) ? dueKey : null,
  };
}

export type SystemActivityStatuses = {
  waterQuality: ActivityStatus | null;
  filterSwap: ActivityStatus | null;
};

// Null for an activity the system has no schedule for.
export function deriveSystemActivities(input: {
  schedules: readonly ActivityScheduleRow[];
  lastTestedAt: string | null;
  lastSwapAt: string | null;
  now: Date;
}): SystemActivityStatuses {
  const find = (activity: ScheduledActivity) => input.schedules.find((row) => row.activity === activity);
  const water = find("water_quality");
  const filter = find("filter_change");
  return {
    waterQuality: water
      ? deriveWaterQualityStatus({
          weekday: water.weekdays[0],
          lastTestedAt: input.lastTestedAt,
          effectiveFrom: water.updatedAt,
          now: input.now,
        })
      : null,
    filterSwap: filter
      ? deriveFilterSwapStatus({
          weekdays: filter.weekdays,
          lastSwapAt: input.lastSwapAt,
          effectiveFrom: filter.updatedAt,
          now: input.now,
        })
      : null,
  };
}

export function latestTimestamp(values: readonly string[]) {
  return values.reduce<string | null>(
    (max, value) => (max === null || Date.parse(value) > Date.parse(max) ? value : max),
    null,
  );
}
