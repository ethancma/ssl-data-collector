import { addPacificCalendarDays, pacificDateKey } from "@/lib/pacific-date-time";
import { isoWeekday } from "@/lib/systems/feeding-schedule";

export type ScheduledActivity = "water_quality" | "filter_change";

// Scheduled days missed longer ago than this are not reported; loaders fetch at least this window of logs.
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

// Only an entry logged on a scheduled day clears it that day; any later one clears a missed day.
// effectiveFrom is the schedule's updated_at: days up to and including it never count as missed.
export function deriveWeekdayActivityStatus(input: {
  weekdays: readonly number[];
  lastDoneAt: string | null;
  effectiveFrom: string;
  now: Date;
}): ActivityStatus {
  const todayKey = pacificDateKey(input.now);
  const doneKey = input.lastDoneAt ? pacificDateKey(input.lastDoneAt) : null;
  const scheduled = (key: string) => input.weekdays.includes(isoWeekday(key));
  const dueToday = scheduled(todayKey) && doneKey !== todayKey;

  const starts = [
    addPacificCalendarDays(todayKey, -OVERDUE_LOOKBACK_DAYS),
    addPacificCalendarDays(pacificDateKey(input.effectiveFrom), 1),
    ...(doneKey ? [addPacificCalendarDays(doneKey, 1)] : []),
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
      ? deriveWeekdayActivityStatus({
          weekdays: water.weekdays,
          lastDoneAt: input.lastTestedAt,
          effectiveFrom: water.updatedAt,
          now: input.now,
        })
      : null,
    filterSwap: filter
      ? deriveWeekdayActivityStatus({
          weekdays: filter.weekdays,
          lastDoneAt: input.lastSwapAt,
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
