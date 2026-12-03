"use client";

import { FilterBar, HistoryHeader, HistoryTable, RowDetail } from "./ui";
import { useHistory, type HistoryData } from "./use-history";

export default function HistoryView({ data }: { data: HistoryData }) {
  const h = useHistory(data);
  return <div className="mx-auto w-full min-w-0 max-w-7xl space-y-6">
    <HistoryHeader h={h} />
    <FilterBar h={h} />
    {h.correctionMessage && <p role="status" className="text-sm text-green-700 dark:text-green-400">{h.correctionMessage}</p>}
    <HistoryTable h={h} />
    <RowDetail h={h} />
  </div>;
}
