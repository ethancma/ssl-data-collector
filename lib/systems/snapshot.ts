import { WATER_QUALITY_PARAMS, severityStatus, type WaterQualityParameter } from "@/lib/config/reference-data";
import {
  formatWaterQualityTarget,
  isWaterQualityValueOutOfRange,
  resolveWaterQualityTarget,
  type WaterQualityTargetRange,
} from "@/lib/daily-operations/water-quality-targets";
import { addPacificCalendarDays, getPacificDateTimeParts, pacificDateKey } from "@/lib/pacific-date-time";
import { formatScheduleDate, type SystemActivityStatuses } from "@/lib/systems/activity-schedule";
import { isoWeekday, WEEKDAY_NAMES, type SystemFeedingSummary } from "@/lib/systems/feeding-schedule";

// Pacific hour after which a check that is still unlogged counts as missed.
const AM_DUE_HOUR = 12;
const PM_DUE_HOUR = 18;
const HEALTH_WINDOW_DAYS = 14;

export type SnapshotStatus = "ok" | "watch" | "attention";
export type CheckState = "done" | "due" | "missed";
type Severity = number;

type Concern = {
  kind: "check_missed" | "water_off" | "health" | "out_of_range" | "yesterday_missed" | "feeding_overdue" | "schedule_overdue";
  status: Exclude<SnapshotStatus, "ok">;
  text: string;
};

export type SystemSnapshotInput = {
  systemId: number;
  now: Date;
  checks: { type: "AM" | "PM"; checkedAt: string; waterRunning: boolean; temperature: number | null }[];
  healthObservations: { observedAt: string; severity: Severity }[];
  latestWater: { testedAt: string; values: Partial<Record<WaterQualityParameter, number | null>> } | null;
  lastFedAt: string | null;
  feeding: SystemFeedingSummary | null;
  activities: SystemActivityStatuses;
  targets: readonly WaterQualityTargetRange[];
};

export type WaterReadingSummary = {
  key: WaterQualityParameter;
  label: string;
  unit: string;
  value: number | null;
  target: { min: number | null; max: number | null } | null;
  targetText: string | null;
  outOfRange: boolean;
};

export type SystemSnapshot = {
  status: SnapshotStatus;
  concerns: Concern[];
  headline: string;
  am: CheckState;
  pm: CheckState;
  latestTemperature: number | null;
  water: { testedAt: string | null; testedAgo: string | null; readings: WaterReadingSummary[] };
  lastFedAt: string | null;
  fedAgo: string | null;
  // Null when the system has no feeding schedule.
  nextFeedingDue: string | null;
  nextFeedingText: string | null;
  feedingOverdue: boolean;
  // Only activities due today or overdue; upcoming days live in Settings > System schedules.
  activityChips: { label: string; overdue: boolean }[];
};

const STATUS_RANK: Record<SnapshotStatus, number> = { attention: 0, watch: 1, ok: 2 };
const KIND_RANK: Record<Concern["kind"], number> = {
  check_missed: 0,
  water_off: 1,
  health: 2,
  feeding_overdue: 3,
  schedule_overdue: 4,
  yesterday_missed: 5,
  out_of_range: 6,
};

export function statusRank(status: SnapshotStatus) {
  return STATUS_RANK[status];
}

function dayDiff(laterKey: string, earlierKey: string) {
  return Math.round((Date.parse(`${laterKey}T00:00:00Z`) - Date.parse(`${earlierKey}T00:00:00Z`)) / 86_400_000);
}

function relativeDays(iso: string, now: Date) {
  const days = dayDiff(pacificDateKey(now), pacificDateKey(iso));
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}

function formatValue(value: number) {
  return value.toLocaleString("en-US", { maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 2 });
}

function nextFeedingText(dateKey: string, todayKey: string) {
  const days = dayDiff(dateKey, todayKey);
  if (days <= 0) return "Feeding due today";
  if (days === 1) return "Next feeding tomorrow";
  return `Next feeding ${WEEKDAY_NAMES[isoWeekday(dateKey) - 1]}`;
}

export function formatReading(reading: Pick<WaterReadingSummary, "value" | "unit">) {
  if (reading.value === null) return "—";
  return `${formatValue(reading.value)}${reading.unit ? ` ${reading.unit}` : ""}`;
}

export function deriveSystemSnapshot(input: SystemSnapshotInput): SystemSnapshot {
  const { now, systemId } = input;
  const { date: todayKey, time } = getPacificDateTimeParts(now);
  const hour = Number(time.slice(0, 2));
  const yesterdayKey = addPacificCalendarDays(todayKey, -1);

  const checkState = (type: "AM" | "PM", dueHour: number): CheckState =>
    input.checks.some((check) => check.type === type && pacificDateKey(check.checkedAt) === todayKey)
      ? "done"
      : hour >= dueHour
        ? "missed"
        : "due";
  const am = checkState("AM", AM_DUE_HOUR);
  const pm = checkState("PM", PM_DUE_HOUR);

  const concerns: Concern[] = [];

  for (const [type, state] of [["AM", am], ["PM", pm]] as const) {
    if (state === "missed") {
      concerns.push({ kind: "check_missed", status: "attention", text: `${type} check wasn't logged today` });
    }
  }

  const latestCheck = [...input.checks].sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))[0];
  if (latestCheck && !latestCheck.waterRunning) {
    concerns.push({
      kind: "water_off",
      status: "attention",
      text: `Water wasn't running at the ${latestCheck.type} check ${relativeDays(latestCheck.checkedAt, now)}`,
    });
  }

  const missedYesterday = (["AM", "PM"] as const).filter(
    (type) => !input.checks.some((check) => check.type === type && pacificDateKey(check.checkedAt) === yesterdayKey),
  );
  if (missedYesterday.length > 0) {
    concerns.push({
      kind: "yesterday_missed",
      status: "watch",
      text: missedYesterday.length === 2
        ? "Yesterday's AM and PM checks were missed"
        : `Yesterday's ${missedYesterday[0]} check was missed`,
    });
  }

  const cutoffKey = addPacificCalendarDays(todayKey, -HEALTH_WINDOW_DAYS);
  const serious = input.healthObservations
    .filter((entry) => severityStatus(entry.severity) !== "ok" && pacificDateKey(entry.observedAt) >= cutoffKey)
    .sort((a, b) => b.severity - a.severity || b.observedAt.localeCompare(a.observedAt))[0];
  if (serious) {
    concerns.push({
      kind: "health",
      status: severityStatus(serious.severity) === "attention" ? "attention" : "watch",
      text: `Severity ${serious.severity} health observation ${relativeDays(serious.observedAt, now)}`,
    });
  }

  if (input.feeding?.overdueSince) {
    const tanks = input.feeding.overdueScopeLabels;
    concerns.push({
      kind: "feeding_overdue",
      status: "watch",
      text: `Feeding was missed yesterday${tanks.length > 0 ? ` (${tanks.join(", ")})` : ""}`,
    });
  }

  const activityChips: SystemSnapshot["activityChips"] = [];
  for (const [name, status] of [
    ["Water quality test", input.activities.waterQuality],
    ["Filter swap", input.activities.filterSwap],
  ] as const) {
    if (status?.overdueSince) {
      concerns.push({
        kind: "schedule_overdue",
        status: "watch",
        text: `${name} overdue since ${formatScheduleDate(status.overdueSince, todayKey)}`,
      });
      activityChips.push({ label: `${name} overdue`, overdue: true });
    } else if (status?.dueToday) {
      activityChips.push({ label: `${name} due today`, overdue: false });
    }
  }

  const readings: WaterReadingSummary[] = WATER_QUALITY_PARAMS.map((param) => {
    const value = input.latestWater?.values[param.key] ?? null;
    const target = resolveWaterQualityTarget(input.targets, systemId, param.key);
    const unit = param.unit ?? "";
    return {
      key: param.key,
      label: param.label,
      unit,
      value,
      target: target ? { min: target.minValue, max: target.maxValue } : null,
      targetText: target ? formatWaterQualityTarget(target, unit || null) : null,
      outOfRange: isWaterQualityValueOutOfRange(value, target),
    };
  });
  for (const reading of readings) {
    if (reading.outOfRange) {
      concerns.push({
        kind: "out_of_range",
        status: "watch",
        text: `${reading.label} ${formatReading(reading)} is outside ${reading.targetText}`,
      });
    }
  }

  concerns.sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || KIND_RANK[a.kind] - KIND_RANK[b.kind]);

  const latestTemperature = [...input.checks]
    .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))
    .find((check) => check.temperature !== null)?.temperature ?? null;

  return {
    status: concerns[0]?.status ?? "ok",
    concerns,
    headline: concerns[0]?.text ?? "All clear",
    am,
    pm,
    latestTemperature,
    water: {
      testedAt: input.latestWater?.testedAt ?? null,
      testedAgo: input.latestWater ? relativeDays(input.latestWater.testedAt, now) : null,
      readings,
    },
    lastFedAt: input.lastFedAt,
    fedAgo: input.lastFedAt ? relativeDays(input.lastFedAt, now) : null,
    nextFeedingDue: input.feeding?.nextDueDate ?? null,
    nextFeedingText: input.feeding?.nextDueDate ? nextFeedingText(input.feeding.nextDueDate, todayKey) : null,
    feedingOverdue: Boolean(input.feeding?.overdueSince),
    activityChips,
  };
}
