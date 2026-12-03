import { catalogNameKey } from "@/lib/daily-operations/quick-pick-catalogs";
import { DATASET_COLUMNS, type HistoryDataset, type HistoryRow } from "@/lib/history/datasets";
import { addPacificCalendarDays, formatPacificDateTime, pacificDayBoundaryToIso } from "@/lib/pacific-date-time";

// What makes an earlier entry "the same" as the one being entered. Unset keys match anything.
export type EntryMatch = {
  systemId?: number | null;
  animalId?: number | null;
  checkType?: string | null;
  chemicalName?: string | null;
  taskType?: string | null;
  treatmentType?: string | null;
};

const sameName = (left: string | null | undefined, right: string) =>
  catalogNameKey(left ?? "") === catalogNameKey(right);

export function matchingEntries(rows: HistoryRow[], match: EntryMatch) {
  return rows.filter(
    (row) =>
      (match.systemId == null || row.system_id === match.systemId) &&
      (match.animalId == null || row.animal_id === match.animalId) &&
      (!match.checkType || row.check_type === match.checkType) &&
      (!match.chemicalName || sameName(row.chemical_name, match.chemicalName)) &&
      (!match.taskType || row.task_type === match.taskType) &&
      (!match.treatmentType || sameName(row.treatment_type, match.treatmentType)),
  );
}

// The Pacific calendar day as a half-open [from, to) instant range.
export function pacificDayRange(date: string) {
  return {
    from: pacificDayBoundaryToIso(date),
    to: pacificDayBoundaryToIso(addPacificCalendarDays(date, 1)),
  };
}

const DETAIL_KEYS: Partial<Record<HistoryDataset, string>> = {
  daily_check: "check_type",
  feeding: "food_name",
  chemical_addition: "chemical_name",
  maintenance: "task_type",
  star_treatment: "treatment_type",
};

const entryTime = (iso: string) => formatPacificDateTime(iso, { hour: "numeric", minute: "2-digit" });

// "8:15 AM by Ana: Filter change, Tank 3 / Star A".
export function describeEntry(row: HistoryRow) {
  const detailKey = DETAIL_KEYS[row.dataset];
  const detail = detailKey ? DATASET_COLUMNS[row.dataset].find((column) => column.key === detailKey)?.text(row) : "";
  const where = row.animal_name ?? row.tank_name ?? row.system_name;
  const what = [detail, where].filter(Boolean).join(", ");
  return `${entryTime(row.occurred_at)} by ${row.recorded_by_name ?? "Unknown"}${what ? `: ${what}` : ""}`;
}

// Short per-item mark for checklists: the latest entry, plus how many more.
export function recordedMark(rows: HistoryRow[]) {
  if (rows.length === 0) return null;
  const latest = rows.reduce((current, row) => (Date.parse(row.occurred_at) > Date.parse(current.occurred_at) ? row : current));
  const more = rows.length - 1;
  return `Recorded ${entryTime(latest.occurred_at)} by ${latest.recorded_by_name ?? "Unknown"}${more > 0 ? ` (+${more} more)` : ""}`;
}
