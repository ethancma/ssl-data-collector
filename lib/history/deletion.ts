import { DATASET_TABLES, HISTORY_DATASETS, type HistoryDataset } from "@/lib/history/datasets";

export type HistoryRecordRef = { dataset: HistoryDataset; id: number };

// One row of core.list_deleted_records().
export type DeletedRecord = {
  dataset: string;
  row_id: number;
  deleted_at: string;
  deleted_by_name: string | null;
  occurred_at: string | null;
  system_name: string | null;
  tank_name: string | null;
  animal_name: string | null;
  detail: string | null;
};

export const recordKey = (record: HistoryRecordRef) => `${record.dataset}-${record.id}`;

export function datasetForTable(table: string): HistoryDataset | null {
  return HISTORY_DATASETS.find((dataset) => DATASET_TABLES[dataset] === table) ?? null;
}

// The delete and restore RPCs take one table at a time.
export function groupByTable(records: HistoryRecordRef[]): { table: string; dataset: HistoryDataset; ids: number[] }[] {
  const groups = new Map<HistoryDataset, Set<number>>();
  for (const record of records) {
    const ids = groups.get(record.dataset) ?? new Set<number>();
    ids.add(record.id);
    groups.set(record.dataset, ids);
  }
  return HISTORY_DATASETS.filter((dataset) => groups.has(dataset)).map((dataset) => ({
    table: DATASET_TABLES[dataset],
    dataset,
    ids: [...groups.get(dataset)!].sort((a, b) => a - b),
  }));
}

const records = (count: number) => `${count} ${count === 1 ? "record" : "records"}`;

export function deletedMessage(deleted: number, requested: number) {
  const missing = requested - deleted;
  if (deleted === 0) return "Nothing was deleted. The selected records were already removed.";
  return `${records(deleted)} deleted.${missing > 0 ? ` ${records(missing)} had already been removed.` : ""}`;
}

export function restoredMessage(restored: number) {
  return `${records(restored)} restored.`;
}
