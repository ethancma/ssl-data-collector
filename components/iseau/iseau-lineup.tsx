"use client";

import { AppLink } from "@/components/ui/app-link";
import { usePathname, useSearchParams } from "next/navigation";
import { ArrowLeft, Columns3, Download } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { WATER_QUALITY_PARAMS } from "@/lib/config/reference-data";
import { Button } from "@/components/ui/button";
import { onPlainClick } from "@/components/systems/snapshot-ui";
import { cn } from "@/lib/utils";
import { ISSUE_LABELS, lastHealth, targetFor, timelineDays, waterRangeStatus, type IseauData, type Star, type TimelineRecord } from "@/lib/iseau/data";
import { formatPacificDateTime } from "@/lib/pacific-date-time";
import { RangeSwitch, SeverityLabel, StarCard, StatusSwitch, SystemSwitch, dateLabel, starSentence, treatmentHistoryHref } from "./shared";
import { EmptyNote, PageHeader, Tile, focusClass } from "@/components/ui/app-layout";
import { compareHref, useIseau, type IseauState } from "./use-iseau";

// `?star=` only picks which star to show from data already loaded, so it moves through the
// History API (synced into useSearchParams) instead of a server render, like Systems.
export default function IseauLineup({ data }: { data: IseauData }) {
  const pathname = usePathname();
  const state = useIseau(useSearchParams().get("star"), data);
  const { star } = state;
  const top = useRef<HTMLDivElement>(null);
  const shownKey = useRef<string | null>(null);
  const showStar = (id: number | null) =>
    window.history.pushState(null, "", id === null ? pathname : `${pathname}?star=${id}`);
  // Changing a slicer on a star's page returns to the lineup with that filter applied.
  const sliced: IseauState = {
    ...state,
    setStatus: (value) => { state.setStatus(value); if (star) showStar(null); },
    setSystem: (value) => { state.setSystem(value); if (star) showStar(null); },
  };
  // The shell scrolls inside <main>, so a view change resets it and moves focus to the new
  // heading (the clicked link is gone).
  useEffect(() => {
    top.current?.closest("main")?.scrollTo({ top: 0 });
    const key = String(star?.id ?? "");
    const previous = shownKey.current;
    shownKey.current = key;
    if (previous === null || previous === key) return;
    const heading = top.current?.querySelector("h1");
    heading?.setAttribute("tabindex", "-1");
    heading?.focus({ preventScroll: true });
  }, [star?.id]);
  const systemLabel = state.system === "all"
    ? "any system"
    : data.systems.find((system) => system.id === state.system)!.name;
  return <div ref={top} className="mx-auto w-full min-w-0 max-w-7xl space-y-6">
    {!star && <PageHeader title="Which star needs a look?" description="Pick a system, then open a star. Past patients are one tap away." />}
    <div className="filter-toolbar"><div className="filter-grid">
      <SystemSwitch state={sliced} />
      <StatusSwitch state={sliced} />
      <Button asChild variant="outline" className="filter-grid__action touch-target h-9 rounded-full"><AppLink href={compareHref(star ? [star, ...state.stars] : state.stars, data)}><Columns3 aria-hidden="true" />Compare stars</AppLink></Button>
    </div></div>
    {star ? <LineupDetail key={star.id} star={star} state={state} onBack={() => showStar(null)} /> : state.stars.length
      ? <ul className="grid auto-rows-fr gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 16rem), 1fr))" }}>{state.stars.map((candidate) => <li key={candidate.id} className="min-w-0"><StarCard star={candidate} data={data} href={`${pathname}?star=${candidate.id}`} onOpen={() => showStar(candidate.id)} /></li>)}</ul>
      : <EmptyNote>No {state.status} patients in {systemLabel}. Try the other tab or another system.</EmptyNote>}
  </div>;
}

function LineupDetail({ star, state, onBack }: { star: Star; state: IseauState; onBack: () => void }) {
  const place = star.location;
  const latest = lastHealth(star);
  return <div className="space-y-6">
    <a href="/protected/iseau" onClick={onPlainClick(onBack)} className={cn("inline-flex items-center gap-2 rounded text-sm text-muted-foreground hover:text-foreground", focusClass)}><ArrowLeft aria-hidden="true" className="h-4 w-4" />All stars</a>
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <h1 className="break-words text-4xl font-semibold tracking-tight sm:text-5xl">{star.name}</h1>
        <p className="text-sm text-muted-foreground">{place.tank} in {place.system}{star.species && <> · <span className="italic">{star.species}</span></>}</p>
        <p className="text-sm text-muted-foreground">{starSentence(star, state.data.now)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="rounded-full bg-muted px-3 py-1"><SeverityLabel severity={latest.severity} /></span>
        <span className="rounded-full bg-muted px-3 py-1">Last observed {dateLabel(latest.at)}</span>
      </div>
    </header>
    <div className="filter-toolbar"><div className="filter-grid">
      <RangeSwitch state={state} />
      <Button variant="outline" onClick={state.exportCsv} className="filter-grid__action touch-target h-9 min-w-0 rounded-full"><Download aria-hidden="true" /><span className="truncate">Export {star.name} as CSV</span></Button>
    </div></div>
    <StarTimeline key={state.range} star={star} state={state} />
  </div>;
}

const LANES = [
  { title: "This star", rows: ["Spines found", "Other issues", "Arm curling", "Arm drops", "Food offered", "Food check", "Treatments"] },
  { title: "System", rows: ["Chemical additions", "Temperature", "Water out of range"] },
] as const;
type Lane = (typeof LANES)[number]["rows"][number];
const ISSUE_CHIPS = [["balding", "B"], ["flattening", "F"], ["lesion", "L"]] as const;
const TIMELINE_WIDE = "(min-width: 1280px)";
const isWide = () => window.matchMedia(TIMELINE_WIDE).matches;
const isNarrowServer = () => false;
function subscribeToWidth(callback: () => void) {
  const query = window.matchMedia(TIMELINE_WIDE);
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}
const recordKey = (record: TimelineRecord) => `${record.kind}-${record.entry.id}`;
const isStarRecord = (record: TimelineRecord) => record.kind === "food_check" || "place" in record.entry;
const dayLabel = (date: string, options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) =>
  formatPacificDateTime(`${date}T12:00:00Z`, options);
const clockLabel = (at: number) => formatPacificDateTime(new Date(at), { timeStyle: "short" });
const quantity = (amount: number, unit: string | null) => unit ? `${amount} ${unit}` : String(amount);

function waterLines(entry: Extract<TimelineRecord, { kind: "water" }>["entry"], data: IseauData) {
  return WATER_QUALITY_PARAMS.map((parameter) => {
    const target = targetFor(entry.systemId, parameter.key, data);
    const value = entry.values[parameter.key];
    return { ...parameter, target, value, flag: waterRangeStatus(target, value) };
  });
}

function markers(record: TimelineRecord, data: IseauData): Partial<Record<Lane, string>> {
  switch (record.kind) {
    case "health": {
      const { issues, spineCount, armCurlingPercent } = record.entry;
      const result: Partial<Record<Lane, string>> = {};
      if (spineCount !== null) result["Spines found"] = String(spineCount);
      if (armCurlingPercent !== null) result["Arm curling"] = `${armCurlingPercent}%`;
      if (issues.includes("arm_drop")) result["Arm drops"] = "Drop";
      const other = ISSUE_CHIPS.filter(([issue]) => issues.includes(issue)).map(([, chip]) => chip).join(" ");
      if (other) result["Other issues"] = other;
      return result;
    }
    case "feeding": {
      const { amount, unit, food } = record.entry;
      return { "Food offered": amount === null ? food : `${quantity(amount, unit === "pieces" ? "pc" : unit)} ${food}` };
    }
    case "food_check": return { "Food check": `${record.entry.feeding.food} eaten` };
    case "treatment": return { Treatments: record.entry.type };
    case "chemical": return { "Chemical additions": record.entry.name };
    case "temperature": return { Temperature: record.entry.celsius.toFixed(1) };
    case "water": {
      const flags = waterLines(record.entry, data).flatMap(({ key, label, flag }) =>
        flag ? [`${key === "salinity" ? "Sal" : label} ${flag === "above" ? "↑" : "↓"}`] : []);
      return flags.length ? { "Water out of range": flags.join(", ") } : {};
    }
  }
}

function recordTitle(record: TimelineRecord) {
  switch (record.kind) {
    case "health": return "Health observation";
    case "feeding": return `Food offered: ${record.entry.food}`;
    case "food_check": return `Food check: ${record.entry.feeding.food}`;
    case "treatment": return `Treatment: ${record.entry.type}`;
    case "chemical": return `Chemical addition: ${record.entry.name}`;
    case "temperature": return "System temperature";
    case "water": return "Water test";
  }
}

function RecordDetail({ record, data, historyHref }: { record: TimelineRecord; data: IseauData; historyHref: string }) {
  const { entry } = record;
  const location = "place" in entry ? `${entry.place.tank} in ${entry.place.system}` : "system" in entry ? entry.system : null;
  const period = record.kind === "health" ? record.entry.period : record.kind === "temperature" ? "AM" : null;
  const notes = record.kind === "chemical" ? record.entry.reason : "notes" in entry ? entry.notes : "";
  let fields: [string, string][] = [];
  switch (record.kind) {
    case "health": {
      const { issues, spineCount, armCurlingPercent, photo } = record.entry;
      fields = [["Issues", issues.map((issue) => ISSUE_LABELS[issue]).join(", ") || "None recorded"],
        ["Spines found", spineCount === null ? "Not recorded" : String(spineCount)],
        ["Arm curling", armCurlingPercent === null ? "Not recorded" : `${armCurlingPercent}%`],
        ["Photo", photo ? "Attached" : "None"]];
      break;
    }
    case "feeding":
      fields = [["Amount", record.entry.amount === null ? "Not recorded" : quantity(record.entry.amount, record.entry.unit)]];
      break;
    case "food_check": {
      const { feeding } = record.entry;
      fields = [["Result", "Marked eaten"], ["Offered", dateLabel(feeding.at, true)],
        ["Amount offered", feeding.amount === null ? "Not recorded" : quantity(feeding.amount, feeding.unit)]];
      break;
    }
    case "treatment": {
      const { amount, amountUnit, concentration, concentrationUnit } = record.entry;
      if (amount !== null) fields.push(["Amount", quantity(amount, amountUnit)]);
      if (concentration !== null) fields.push(["Concentration", quantity(concentration, concentrationUnit)]);
      break;
    }
    case "chemical":
      fields = [["Amount", quantity(record.entry.amount, record.entry.unit)]];
      break;
    case "temperature":
      fields = [["Temperature", `${record.entry.celsius} °C`]];
      break;
  }
  const readings = record.kind === "water" ? waterLines(record.entry, data) : [];
  const actionable = readings.filter(({ value, target }) => value !== null && (target?.min != null || target?.max != null));
  const flags = actionable.filter(({ flag }) => flag);
  return <div className="space-y-2 rounded-2xl bg-background p-3 text-left">
    <h3 className="break-words text-sm font-semibold">{recordTitle(record)}</h3>
    <p className="text-xs text-muted-foreground"><time dateTime={new Date(entry.at).toISOString()}>{dateLabel(entry.at, true)}</time>
      {period && ` · ${period}`}{location && ` · ${location}`}{entry.by && ` · Recorded by ${entry.by}`}</p>
    {record.kind === "health" && <p className="text-sm"><SeverityLabel severity={record.entry.severity} /></p>}
    {record.kind === "water" && <p className="text-xs text-muted-foreground">{actionable.length
      ? `${flags.length} of ${actionable.length} readings with targets out of range`
      : "No measured readings with configured targets"}</p>}
    {(fields.length > 0 || readings.length > 0) && <dl className="divide-y divide-border text-sm">
      {fields.map(([label, value]) => <div key={label} className="flex justify-between gap-3 py-1.5">
        <dt className="text-muted-foreground">{label}</dt><dd className="max-w-[65%] break-words text-right font-medium">{value}</dd>
      </div>)}
      {readings.map(({ label, unit, value, target, flag }) => <div key={label} className="flex justify-between gap-3 py-1.5">
        <dt className="text-muted-foreground">{label}</dt>
        <dd className="text-right font-medium tabular-nums">
          <span className={cn(flag && "rounded-md bg-amber-500/15 px-1 text-amber-800 dark:text-amber-300")}>{value === null ? "Not tested" : quantity(value, unit)}</span>
          {value !== null && <span className="block text-xs font-normal text-muted-foreground">{target?.min != null && target.max != null
            ? `Target ${target.min}–${quantity(target.max, unit)}`
            : target?.min != null ? `Target at least ${quantity(target.min, unit)}`
              : target?.max != null ? `Target at most ${quantity(target.max, unit)}` : "No target configured"}{flag && ` · ${flag} target`}</span>}
        </dd>
      </div>)}
    </dl>}
    {notes && <p className="whitespace-pre-wrap break-words rounded-lg bg-muted p-2 text-sm">{record.kind === "chemical" && "Reason: "}{notes}</p>}
    {record.kind === "treatment" && <AppLink href={historyHref} className={cn("inline-block rounded text-sm underline underline-offset-2", focusClass)}>Open in History</AppLink>}
  </div>;
}

function StarTimeline({ star, state }: { star: Star; state: IseauState }) {
  const wide = useSyncExternalStore(subscribeToWidth, isWide, isNarrowServer);
  const days = useMemo(() => timelineDays(star, state.range, state.data), [star, state.range, state.data]);
  const [selectedDate, setDate] = useState(() => days.findLast(({ records }) => records.some(isStarRecord))?.date ?? days.at(-1)!.date);
  const [picked, setPicked] = useState<{ key: string; row?: Lane } | null>(null);
  const index = Math.max(0, days.findIndex((day) => day.date === selectedDate));
  const day = days[index];
  const date = day.date;
  const pageSize = wide ? 7 : 4;
  const end = days.length - Math.floor((days.length - index - 1) / pageSize) * pageSize;
  const start = Math.max(0, end - pageSize);
  const visible = days.slice(start, end);
  const active = day.records.find((record) => recordKey(record) === picked?.key) ??
    (wide ? day.records.find(isStarRecord) ?? day.records[0] : undefined);
  const activeKey = active && recordKey(active);
  const activeRow = picked?.row ?? (wide && active
    ? LANES.flatMap(({ rows }) => [...rows]).find((row) => markers(active, state.data)[row])
    : undefined);
  const selectDay = (next: string) => { setDate(next); setPicked(null); };
  const selectRecord = (record: TimelineRecord, next: string, row?: Lane) => {
    setDate(next);
    const key = recordKey(record);
    setPicked(!wide && picked?.key === key && picked.row === row ? null : { key, row });
  };
  const pageLabel = visible.length > 1 ? `${dayLabel(visible[0].date)} – ${dayLabel(visible.at(-1)!.date)}` : dayLabel(visible[0].date);
  const markedDays = visible.map(({ date, records }) => ({
    date, records: records.map((record) => ({ record, chips: markers(record, state.data) })),
  }));
  const unmarked = wide ? [] : markedDays[index - start].records.filter(({ chips }) => !Object.keys(chips).length);
  const detail = active && <RecordDetail record={active} data={state.data} historyHref={treatmentHistoryHref(star.id, days[0].date, days.at(-1)!.date)} />;
  return <div className="space-y-3">
    <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_17rem]">
      <Tile className="min-w-0 space-y-3 p-3 md:p-4">
        <div>
          <h2 className="text-lg font-semibold">Timeline</h2>
          <p className="text-xs text-muted-foreground">Pacific time. Select a date or marker.</p>
        </div>
        <div className="flex items-center justify-between gap-2 text-xs">
          <Button type="button" size="sm" variant="outline" aria-disabled={start === 0} onClick={() => start > 0 && selectDay(days[start - 1].date)} className="h-9 rounded-full aria-disabled:opacity-50">Earlier</Button>
          <span className="text-center font-medium tabular-nums" aria-live="polite">{pageLabel}</span>
          <Button type="button" size="sm" variant="outline" aria-disabled={end === days.length} onClick={() => end < days.length && selectDay(days[Math.min(end + pageSize, days.length) - 1].date)} className="h-9 rounded-full aria-disabled:opacity-50">Later</Button>
        </div>
        <table className="w-full table-fixed text-xs" aria-label="Star and system timeline">
          <colgroup><col className="w-[5rem] sm:w-28" /><col span={visible.length} /></colgroup>
          <thead><tr>
            <th scope="col" className="text-left font-medium text-muted-foreground">Date</th>
            {visible.map(({ date: dayDate }) => <th key={dayDate} scope="col">
              <button type="button" aria-label={dayLabel(dayDate, { dateStyle: "long" })} aria-pressed={dayDate === date} onClick={() => selectDay(dayDate)}
                className={cn("min-h-9 w-full rounded-lg px-0.5 font-medium tabular-nums hover:bg-accent aria-pressed:bg-foreground aria-pressed:text-background", focusClass)}>
                {dayLabel(dayDate)}
              </button>
            </th>)}
          </tr></thead>
          {unmarked.length > 0 && <tbody><tr><td colSpan={visible.length + 1} className="pt-2">
            <section aria-label="Additional records" className="space-y-1">
              <h3 className="text-xs font-semibold">Additional records for {dayLabel(date)}</h3>
              <ul className="divide-y divide-border">
                {unmarked.map(({ record }) => <li key={recordKey(record)} className="space-y-1 pb-1">
                  <button type="button" aria-expanded={recordKey(record) === activeKey} onClick={() => selectRecord(record, date)}
                    className={cn("flex w-full items-start justify-between gap-2 rounded-md p-1.5 text-left text-xs hover:bg-accent aria-expanded:bg-background aria-expanded:font-semibold", focusClass)}>
                    <span>{recordTitle(record)}</span><time dateTime={new Date(record.entry.at).toISOString()} className="shrink-0 text-muted-foreground">{clockLabel(record.entry.at)}</time>
                  </button>
                  {recordKey(record) === activeKey && detail}
                </li>)}
              </ul>
            </section>
          </td></tr></tbody>}
          {LANES.map(({ title, rows }) => <tbody key={title}>
            <tr><th scope="rowgroup" colSpan={visible.length + 1} className="pb-1 pt-3 text-left font-semibold text-muted-foreground">{title}</th></tr>
            {rows.map((row) => <Fragment key={row}>
              <tr className="border-t border-border">
                <th scope="row" className="py-2 pr-1 text-left font-medium">
                  {row}
                  {row === "Temperature" && <span className="block font-normal text-muted-foreground">AM · °C</span>}
                  {row === "Food check" && <span className="block font-normal text-muted-foreground">Marked eaten</span>}
                </th>
                {markedDays.map(({ date: dayDate, records }) => <td key={dayDate} className={cn("p-0.5", dayDate === date && "bg-foreground/5")}>
                  <div className="flex flex-col items-center gap-1">
                    {records.map(({ record, chips }) => {
                      const text = chips[row];
                      if (!text) return null;
                      const selected = activeKey === recordKey(record) && activeRow === row;
                      return <button key={recordKey(record)} type="button"
                        aria-label={`${dayLabel(dayDate)}, ${row}: ${text}`} aria-pressed={wide ? selected : undefined}
                        aria-expanded={wide ? undefined : selected} aria-controls={!wide && selected ? "timeline-inline-detail" : undefined}
                        onClick={() => selectRecord(record, dayDate, row)}
                        className={cn("min-h-8 min-w-7 max-w-full rounded-md bg-background px-1 py-1 text-center text-xs font-medium leading-tight tabular-nums [overflow-wrap:anywhere] hover:bg-accent", focusClass,
                          row === "Water out of range" && "bg-amber-500/15 text-amber-800 dark:text-amber-300",
                          row === "Arm drops" && "bg-red-500/10 text-red-800 dark:text-red-300",
                          (row === "Food offered" || row === "Food check") && "bg-teal-500/10 text-teal-800 dark:text-teal-300",
                          row === "Treatments" && "bg-blue-500/10 text-blue-800 dark:text-blue-300",
                          selected && "ring-1 ring-inset ring-foreground")}>{text}</button>;
                    })}
                  </div>
                </td>)}
              </tr>
              {!wide && detail && activeRow === row && <tr id="timeline-inline-detail"><td colSpan={visible.length + 1} className="py-2">{detail}</td></tr>}
            </Fragment>)}
          </tbody>)}
        </table>
        <p className="text-xs text-muted-foreground"><strong>B</strong> Balding · <strong>F</strong> Flattening · <strong>L</strong> Lesion. Blank cells have no marker. Water flags open the full test.</p>
      </Tile>
      {wide && <aside aria-label="Selected day">
        <Tile className="space-y-3 p-4">
          <div aria-live="polite">
            <h2 className="text-lg font-semibold">{dayLabel(date)}</h2>
            <p className="text-xs text-muted-foreground">{day.records.length ? `${day.records.length} ${day.records.length === 1 ? "record" : "records"} for this star and system` : "Nothing recorded on this date."}</p>
          </div>
          {day.records.length > 0 && <ol className="divide-y divide-border">
            {day.records.map((record) => <li key={recordKey(record)}>
              <button type="button" aria-pressed={recordKey(record) === activeKey} onClick={() => selectRecord(record, date)}
                className={cn("flex w-full items-start justify-between gap-2 rounded-md p-1.5 text-left text-xs hover:bg-accent aria-pressed:bg-background aria-pressed:font-semibold", focusClass)}>
                <span className="break-words">{recordTitle(record)}</span><time dateTime={new Date(record.entry.at).toISOString()} className="shrink-0 text-muted-foreground">{clockLabel(record.entry.at)}</time>
              </button>
            </li>)}
          </ol>}
          {detail}
        </Tile>
      </aside>}
    </div>
    <p className="text-xs text-muted-foreground">System records use the star’s inferred location at the time. Exact moves aren’t tracked.</p>
  </div>;
}
