import type { SupabaseClient } from "@supabase/supabase-js";

import { MAINTENANCE_TASK_LABELS } from "@/lib/config/reference-data";
import { catalogNameKey } from "@/lib/daily-operations/quick-pick-catalogs";
import { DATASET_VIEWS, type HistoryDataset, type HistoryRow } from "@/lib/history/datasets";
import { addPacificCalendarDays, formatPacificDateTime, pacificDayBoundaryToIso } from "@/lib/pacific-date-time";
import { selectAll } from "@/lib/supabase/select-all";

export type ExistingEntry = Pick<HistoryRow,
  "dataset" | "id" | "occurred_at" | "system_id" | "system_name" | "tank_name" |
  "animal_id" | "animal_name" | "recorded_by_name" | "check_type" | "food_name" |
  "chemical_name" | "task_type" | "treatment_type" | "observation_period"
>;

// What makes an earlier entry "the same" as the one being entered. Unset keys match anything.
export type EntryMatch = {
  systemId?: number | null;
  systemIds?: number[];
  animalId?: number | null;
  animalIds?: number[];
  checkType?: string | null;
  observationPeriod?: string | null;
  chemicalName?: string | null;
  taskType?: string | null;
  treatmentType?: string | null;
};

const sameName = (left: string | null | undefined, right: string) =>
  catalogNameKey(left ?? "") === catalogNameKey(right);

export function matchingEntries(rows: ExistingEntry[], match: EntryMatch) {
  return rows.filter(
    (row) =>
      (match.systemId == null || row.system_id === match.systemId) &&
      (!match.systemIds || (row.system_id !== null && match.systemIds.includes(row.system_id))) &&
      (match.animalId == null || row.animal_id === match.animalId) &&
      (!match.animalIds || (row.animal_id !== null && match.animalIds.includes(row.animal_id))) &&
      (!match.checkType || row.check_type === match.checkType) &&
      (!match.observationPeriod || row.observation_period === match.observationPeriod) &&
      (!match.chemicalName || sameName(row.chemical_name, match.chemicalName)) &&
      (!match.taskType || row.task_type === match.taskType) &&
      (!match.treatmentType || sameName(row.treatment_type, match.treatmentType)),
  );
}

export async function loadExistingEntries(
  client: Pick<SupabaseClient, "from">,
  dataset: HistoryDataset,
  date: string,
  match: EntryMatch | null,
  signal?: AbortSignal,
) {
  if (!match || match.systemIds?.length === 0 || match.animalIds?.length === 0) {
    return { data: [], error: null };
  }
  const range = pacificDayRange(date);
  const detail = DETAIL_KEYS[dataset];
  const columns = [
    "dataset", "id", "occurred_at", "system_id", "system_name", "tank_name",
    "animal_id", "animal_name", "recorded_by_name", ...(detail ? [detail] : []),
  ].join(",");
  return selectAll<ExistingEntry>((from, to) => {
    let query = client.from(DATASET_VIEWS[dataset]).select(columns)
      .gte("occurred_at", range.from).lt("occurred_at", range.to);
    if (match.systemId != null) query = query.eq("system_id", match.systemId);
    if (match.systemIds) query = query.in("system_id", match.systemIds);
    if (match.animalId != null) query = query.eq("animal_id", match.animalId);
    if (match.animalIds) query = query.in("animal_id", match.animalIds);
    if (match.checkType) query = query.eq("check_type", match.checkType);
    if (match.observationPeriod) query = query.eq("observation_period", match.observationPeriod);
    if (match.taskType) query = query.eq("task_type", match.taskType);
    if (match.chemicalName) query = query.eq("chemical_name_key", catalogNameKey(match.chemicalName));
    if (match.treatmentType) query = query.eq("treatment_type_key", catalogNameKey(match.treatmentType));
    if (signal) query = query.abortSignal(signal);
    return query.order("occurred_at", { ascending: false }).order("id", { ascending: false })
      .range(from, to).returns<ExistingEntry[]>();
  });
}

// The Pacific calendar day as a half-open [from, to) instant range.
export function pacificDayRange(date: string) {
  return {
    from: pacificDayBoundaryToIso(date),
    to: pacificDayBoundaryToIso(addPacificCalendarDays(date, 1)),
  };
}

const DETAIL_KEYS: Partial<Record<HistoryDataset, keyof Pick<ExistingEntry,
  "check_type" | "food_name" | "chemical_name" | "task_type" | "treatment_type" | "observation_period"
>>> = {
  daily_check: "check_type",
  health_observation: "observation_period",
  feeding: "food_name",
  chemical_addition: "chemical_name",
  maintenance: "task_type",
  star_treatment: "treatment_type",
};

const entryTime = (iso: string) => formatPacificDateTime(iso, { hour: "numeric", minute: "2-digit" });

// "8:15 AM by Ana: Filter change, Tank 3 / Star A".
export function describeEntry(row: ExistingEntry) {
  const detailKey = DETAIL_KEYS[row.dataset];
  const value = detailKey ? row[detailKey] : null;
  const detail = row.dataset === "maintenance" && value
    ? MAINTENANCE_TASK_LABELS[value as keyof typeof MAINTENANCE_TASK_LABELS] ?? value
    : value;
  const where = row.animal_name ?? row.tank_name ?? row.system_name;
  const what = [detail, where].filter(Boolean).join(", ");
  return `${entryTime(row.occurred_at)} by ${row.recorded_by_name ?? "Unknown"}${what ? `: ${what}` : ""}`;
}

// Short per-item mark for checklists: the latest entry, plus how many more.
export function recordedMark(rows: ExistingEntry[]) {
  if (rows.length === 0) return null;
  const latest = rows.reduce((current, row) => (Date.parse(row.occurred_at) > Date.parse(current.occurred_at) ? row : current));
  const more = rows.length - 1;
  return `Recorded ${entryTime(latest.occurred_at)} by ${latest.recorded_by_name ?? "Unknown"}${more > 0 ? ` (+${more} more)` : ""}`;
}
