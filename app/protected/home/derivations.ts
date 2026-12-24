import { pacificDateKey } from "@/lib/pacific-date-time";
import { HEALTH_ISSUE_LABELS, type HealthIssueType } from "@/lib/config/reference-data";
import {
  deriveSystemActivities,
  latestTimestamp,
  toActivityScheduleRow,
  type SystemActivityStatuses,
} from "@/lib/systems/activity-schedule";
import { deriveSystemFeeding, toFeedingScheduleRow } from "@/lib/systems/feeding-schedule";

import type { HomeDashboardSourceData } from "./data";

export type SystemAgendaStatus = {
  id: number;
  name: string;
  amDone: boolean;
  pmDone: boolean;
  // True when a scheduled feeding is still unlogged today. Systems without a schedule are never due.
  feedingDue: boolean;
  // Tank groups still due, listed only when the system has overrides.
  feedingDueScopes: string[];
  testedThisWeek: boolean;
  requiresWeeklyWaterQuality: boolean;
  activities: SystemActivityStatuses;
};

export type OutstandingItem = { label: string; href: string };

type HealthObservationEntry = {
  id: number;
  system: string;
  issue: string;
  severity: number;
  observedAt: string;
};

function outstandingItems(status: SystemAgendaStatus): OutstandingItem[] {
  const href = (type: string, extra = "") =>
    `/protected/daily-operations?type=${type}&system=${status.id}${extra}`;
  const items: OutstandingItem[] = [];
  if (!status.amDone) items.push({ label: "AM check", href: href("daily-check", "&check=AM") });
  if (!status.pmDone) items.push({ label: "PM check", href: href("daily-check", "&check=PM") });
  if (status.feedingDue) {
    items.push({
      label: status.feedingDueScopes.length > 0 ? `Feeding (${status.feedingDueScopes.join(", ")})` : "Feeding",
      href: href("feeding"),
    });
  }
  // A configured weekday replaces the older weekly requirement for that system.
  const water = status.activities.waterQuality;
  if (water ? water.overdueSince !== null || water.dueToday : status.requiresWeeklyWaterQuality && !status.testedThisWeek) {
    items.push({ label: water?.overdueSince ? "Water quality overdue" : "Water quality", href: href("water-quality") });
  }
  const filter = status.activities.filterSwap;
  if (filter && (filter.overdueSince !== null || filter.dueToday)) {
    items.push({ label: filter.overdueSince ? "Filter swap overdue" : "Filter swap", href: href("maintenance-log") });
  }
  return items;
}

export function deriveHomeDashboard(
  source: HomeDashboardSourceData,
  now: Date = new Date(),
) {
  const todayKey = pacificDateKey(now);
  const isToday = (iso: string) => pacificDateKey(iso) === todayKey;

  const doneChecks = new Set<string>();
  for (const check of source.checks) {
    if (isToday(check.checked_at)) {
      doneChecks.add(`${check.system_id}:${check.check_type}`);
    }
  }

  const feedingBySystem = new Map<number, Pick<SystemAgendaStatus, "feedingDue" | "feedingDueScopes">>();
  for (const system of source.systems) {
    const statuses = deriveSystemFeeding({
      schedules: source.feedingSchedules
        .filter((schedule) => schedule.system_id === system.id)
        .map((schedule) => toFeedingScheduleRow(schedule)),
      tanks: source.tanks.filter((tank) => tank.system_id === system.id),
      feedings: source.feedingLogs
        .filter((log) => (log.tanks as { system_id: number }).system_id === system.id)
        .map((log) => ({ tankId: log.tank_id, fedAt: log.fed_at })),
      now,
    });
    const due = statuses.filter((status) => status.dueToday);
    feedingBySystem.set(system.id, {
      feedingDue: due.length > 0,
      feedingDueScopes: statuses.some((status) => status.scopeLabel !== null)
        ? due.map((status) => status.scopeLabel ?? "Other tanks")
        : [],
    });
  }

  const testedThisWeekSystems = new Set(
    source.waterQualityReadings.map((reading) => reading.system_id),
  );
  const systemStatuses: SystemAgendaStatus[] = source.systems.map((system) => ({
    id: system.id,
    name: system.name,
    amDone: doneChecks.has(`${system.id}:AM`),
    pmDone: doneChecks.has(`${system.id}:PM`),
    ...(feedingBySystem.get(system.id) ?? { feedingDue: false, feedingDueScopes: [] }),
    testedThisWeek: testedThisWeekSystems.has(system.id),
    requiresWeeklyWaterQuality: system.requires_weekly_water_quality,
    activities: deriveSystemActivities({
      schedules: source.activitySchedules
        .filter((row) => row.system_id === system.id)
        .map((row) => toActivityScheduleRow(row)),
      lastTestedAt: latestTimestamp(
        source.waterQualityReadings.filter((reading) => reading.system_id === system.id).map((reading) => reading.tested_at),
      ),
      lastSwapAt: latestTimestamp(
        source.filterChanges.filter((log) => log.system_id === system.id).map((log) => log.performed_at),
      ),
      now,
    }),
  }));
  const statusesWithOutstanding = systemStatuses.map((status) => ({
    ...status,
    outstanding: outstandingItems(status),
  }));

  const healthObservationEntries: HealthObservationEntry[] = source.recentHealthObservations.map(
    (observation) => {
      const tank = observation.tanks as { systems: { name: string } } | null;
      return {
        id: observation.id,
        system: tank?.systems?.name ?? "Unknown system",
        issue:
          (observation.issues as HealthIssueType[])
            .map((issue) => HEALTH_ISSUE_LABELS[issue] ?? issue)
            .join(", ") || "—",
        severity: observation.severity,
        observedAt: observation.observed_at,
      };
    },
  );

  const phByDay = new Map<string, number[]>();
  for (const reading of source.waterQualityReadings) {
    if (reading.ph == null) continue;
    const key = pacificDateKey(reading.tested_at);
    const values = phByDay.get(key) ?? [];
    values.push(reading.ph);
    phByDay.set(key, values);
  }
  const waterQualityTrend = Array.from(phByDay.entries())
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, values]) => values.reduce((sum, value) => sum + value, 0) / values.length);
  const lastReading = waterQualityTrend.at(-1);
  const firstReading = waterQualityTrend[0];

  return {
    attentionSystems: statusesWithOutstanding.filter((status) => status.outstanding.length > 0),
    allClearSystems: statusesWithOutstanding
      .filter((status) => status.outstanding.length === 0)
      .map((status) => status.name),
    totalAnimals: source.animals.reduce((sum, animal) => sum + animal.quantity, 0),
    activeSystems: source.systems.length,
    totalTanks: source.totalTanks,
    checksLogged: doneChecks.size,
    feedingLogsToday: source.feedingLogs.filter((log) => isToday(log.fed_at)).length,
    chemicalAdditionsToday: source.chemicalAdditions.filter((addition) =>
      isToday(addition.added_at),
    ).length,
    healthObservationsToday: source.healthObservationsToday,
    healthObservationEntries,
    waterQualityTrend,
    lastReading,
    delta:
      waterQualityTrend.length > 1 && lastReading != null
        ? lastReading - firstReading
        : null,
  };
}