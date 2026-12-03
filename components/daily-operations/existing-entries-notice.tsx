"use client";

import { ClipboardCheck } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { describeEntry, loadExistingEntries, pacificDayRange, type EntryMatch, type ExistingEntry } from "@/lib/daily-operations/existing-entries";
import type { HistoryDataset } from "@/lib/history/datasets";
import { formatPacificDateTime, getPacificDateString } from "@/lib/pacific-date-time";
import { createClient } from "@/lib/supabase/client";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Everyone's entries for the form's Pacific day, so the notice covers other recorders too.
export function useExistingEntries(dataset: HistoryDataset, date: string, match: EntryMatch | null) {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<{ key: string; rows: ExistingEntry[]; failed: boolean } | null>(null);
  const key = JSON.stringify([dataset, date, match]);
  useEffect(() => {
    const [dataset, date, match]: [HistoryDataset, string, EntryMatch | null] = JSON.parse(key);
    if (!DATE_PATTERN.test(date)) return;
    try {
      pacificDayRange(date);
    } catch {
      return;
    }
    let current = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void loadExistingEntries(createClient(), dataset, date, match, controller.signal).then(({ data, error }) => {
        if (current) setState({ key, rows: data ?? [], failed: Boolean(error) });
      });
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, version]);
  // Keep the previous result only while refreshing the exact same filters.
  const loaded = state?.key === key ? state : null;
  return {
    rows: loaded?.rows ?? [],
    failed: loaded?.failed ?? false,
    date,
    refresh: () => setVersion((value) => value + 1),
  };
}

function dayPhrase(date: string) {
  if (date === getPacificDateString()) return "today";
  return `on ${formatPacificDateTime(`${date}T20:00:00Z`, { month: "short", day: "numeric" })}`;
}

// Informational only: saving is never blocked, because a second entry can be intentional.
export function ExistingEntriesNotice({
  matches,
  failed,
  date,
  subject,
}: {
  matches: ExistingEntry[];
  failed: boolean;
  date: string;
  subject?: string;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  if (failed) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Existing entries couldn&apos;t be checked. You can still save.
      </p>
    );
  }
  if (matches.length === 0) return null;
  const count = `${matches.length} ${matches.length === 1 ? "entry" : "entries"}`;
  return (
    <div
      role="status"
      aria-live="polite"
      className="grid gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <p className="flex min-w-0 items-start gap-2">
          <ClipboardCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Already recorded {dayPhrase(date)}: {count}
            {subject ? ` for ${subject}` : ""}.
          </span>
        </p>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(!open)}
          className="touch-target shrink-0 rounded-md font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {open ? "Hide entries" : "View entries"}
        </button>
      </div>
      {open && (
        <ul id={listId} className="grid gap-1 pl-6">
          {matches.map((row) => (
            <li key={`${row.dataset}-${row.id}`} className="break-words">
              {describeEntry(row)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
