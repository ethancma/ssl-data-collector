"use client";

import { HydratedForm } from "@/components/forms/hydrated-form";
import { Save, Trash2 } from "lucide-react";
import { useState } from "react";

import { QUICK_PICK_HEADING_CLASS, SELECT_CLASS } from "@/components/forms/form-classes";
import {
  FeedingScheduleEditor,
  isSystemFeedingRow,
  type FeedingScheduleRecord,
} from "@/components/settings/feeding-schedule-editor";
import { WeekdayPicker } from "@/components/settings/weekday-picker";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { createClient } from "@/lib/supabase/client";
import {
  formatScheduleDate,
  nextScheduledDate,
  type ScheduledActivity,
} from "@/lib/systems/activity-schedule";
import { formatWeekdays } from "@/lib/systems/feeding-schedule";

type SystemOption = { id: number; name: string; requiresWeeklyWaterQuality: boolean };
type TankOption = { id: number; systemId: number; name: string };

export type ActivityScheduleRecord = {
  id: number;
  systemId: number;
  activity: ScheduledActivity;
  weekdays: number[];
};

type Panel = "feeding" | ScheduledActivity;
type Message = { error: string } | { success: string };

const ACTIVITY_COPY = {
  water_quality: {
    title: "Water quality",
    saveLabel: "Save water quality",
    daysLabel: "Test day",
    rule: "Any water-quality entry that Monday–Sunday week counts, even if early or partial.",
  },
  filter_change: {
    title: "Filter swaps",
    saveLabel: "Save filter swaps",
    daysLabel: "Swap days",
    rule: "Due on each day picked. A filter change logged in Maintenance clears it.",
  },
} as const;

export function SystemScheduleManager({
  systems,
  tanks,
  initialFeedingSchedules,
  initialActivitySchedules,
  todayKey,
  loadError,
}: {
  systems: SystemOption[];
  tanks: TankOption[];
  initialFeedingSchedules: FeedingScheduleRecord[];
  initialActivitySchedules: ActivityScheduleRecord[];
  // Pacific date from the server, so "next" dates match on hydration.
  todayKey: string;
  loadError?: string | null;
}) {
  const [systemId, setSystemId] = useState<number | null>(systems[0]?.id ?? null);
  const [feedingSchedules, setFeedingSchedules] = useState(initialFeedingSchedules);
  const [activitySchedules, setActivitySchedules] = useState(initialActivitySchedules);
  const [openPanel, setOpenPanel] = useState<Panel | null>(null);
  const [message, setMessage] = useState<Message | null>(null);

  const system = systems.find((candidate) => candidate.id === systemId) ?? null;
  const feedingRecords = feedingSchedules.filter((record) => record.systemId === systemId);
  const systemFeeding = feedingRecords.find(isSystemFeedingRow) ?? null;
  const overrideCount = feedingRecords.length - (systemFeeding ? 1 : 0);
  const activityRecord = (activity: ScheduledActivity) =>
    activitySchedules.find((record) => record.systemId === systemId && record.activity === activity) ?? null;

  const next = (weekdays: readonly number[]) => {
    const key = nextScheduledDate(weekdays, todayKey);
    return key ? formatScheduleDate(key, todayKey) : null;
  };

  const toggle = (panel: Panel) => {
    setOpenPanel((current) => (current === panel ? null : panel));
    setMessage(null);
  };

  const feedingDays = [...new Set(feedingRecords.flatMap((record) => record.weekdays))];
  const water = activityRecord("water_quality");
  const filter = activityRecord("filter_change");

  return (
    <div className="flex w-full max-w-5xl flex-col gap-4">
      <div className="grid max-w-sm gap-2">
        <Label htmlFor="system-schedule-system">System</Label>
        <select
          id="system-schedule-system"
          className={SELECT_CLASS}
          value={systemId ?? ""}
          disabled={Boolean(loadError)}
          onChange={(event) => {
            setSystemId(Number(event.target.value));
            setOpenPanel(null);
            setMessage(null);
          }}
        >
          {systems.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
      </div>

      {loadError && (
        <p className="text-sm text-red-500" role="alert">
          Schedules could not be loaded: {loadError}
        </p>
      )}
      <p className="text-sm text-emerald-700 dark:text-emerald-400" role="status" aria-live="polite">
        {message && "success" in message ? message.success : null}
      </p>

      {!loadError && system && (
        <div className="divide-y rounded-xl border">
          <ActivityRow
            panel="feeding"
            title="Feeding"
            summary={systemFeeding ? formatWeekdays(systemFeeding.weekdays) : overrideCount > 0 ? "Tank groups only" : null}
            detail={overrideCount > 0 ? `${overrideCount} tank-group override${overrideCount === 1 ? "" : "s"}` : null}
            next={next(feedingDays)}
            open={openPanel === "feeding"}
            onToggle={toggle}
          >
            <FeedingScheduleEditor
              key={system.id}
              system={system}
              tanks={tanks.filter((tank) => tank.systemId === system.id)}
              records={feedingRecords}
              onSaved={(saved) =>
                setFeedingSchedules((current) => [...current.filter((record) => record.id !== saved.id), saved])
              }
              onRemoved={(id) => setFeedingSchedules((current) => current.filter((record) => record.id !== id))}
              onMessage={setMessage}
            />
            {message && "error" in message && <ErrorText text={message.error} />}
          </ActivityRow>

          {(["water_quality", "filter_change"] as const).map((activity) => {
            const record = activity === "water_quality" ? water : filter;
            return (
              <ActivityRow
                key={activity}
                panel={activity}
                title={ACTIVITY_COPY[activity].title}
                summary={record ? formatWeekdays(record.weekdays) : null}
                detail={
                  activity === "water_quality" && !record && system.requiresWeeklyWaterQuality
                    ? "Weekly test required; any day counts"
                    : null
                }
                next={record ? next(record.weekdays) : null}
                open={openPanel === activity}
                onToggle={toggle}
              >
                <ActivityEditor
                  key={`${system.id}-${activity}`}
                  systemId={system.id}
                  systemName={system.name}
                  activity={activity}
                  record={record}
                  todayKey={todayKey}
                  onSaved={(saved) => {
                    setActivitySchedules((current) => [...current.filter((item) => item.id !== saved.id), saved]);
                    setOpenPanel(null);
                    setMessage({ success: `${ACTIVITY_COPY[activity].title} for ${system.name} saved: ${formatWeekdays(saved.weekdays)}.` });
                  }}
                  onRemoved={(id) => {
                    setActivitySchedules((current) => current.filter((item) => item.id !== id));
                    setOpenPanel(null);
                    setMessage({ success: `${ACTIVITY_COPY[activity].title} schedule for ${system.name} removed.` });
                  }}
                  onCancel={() => setOpenPanel(null)}
                />
              </ActivityRow>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ErrorText({ text }: { text: string }) {
  return (
    <p className="text-sm text-red-500" role="alert">
      {text}
    </p>
  );
}

function ActivityRow({
  panel,
  title,
  summary,
  detail,
  next,
  open,
  onToggle,
  children,
}: {
  panel: Panel;
  title: string;
  summary: string | null;
  detail: string | null;
  next: string | null;
  open: boolean;
  onToggle: (panel: Panel) => void;
  children: React.ReactNode;
}) {
  const headingId = `schedule-${panel}-heading`;
  const panelId = `schedule-${panel}-panel`;
  return (
    <section aria-labelledby={headingId}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 p-4 lg:grid-cols-[9rem_minmax(0,1fr)_10rem_auto] lg:items-center">
        <h2 id={headingId} className="text-sm font-medium">
          {title}
        </h2>
        <div className="col-start-1 row-start-2 min-w-0 lg:col-start-2 lg:row-start-1">
          <p className={summary ? "text-sm" : "text-sm text-muted-foreground"}>{summary ?? "Not scheduled"}</p>
          {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
        </div>
        <p className="col-start-1 row-start-3 text-sm text-muted-foreground lg:col-start-3 lg:row-start-1">
          {next && (
            <>
              Next: <span className="text-foreground">{next}</span>
            </>
          )}
        </p>
        <Button
          type="button"
          variant={open ? "secondary" : "outline"}
          size="sm"
          className="col-start-2 row-start-1 lg:col-start-4"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => onToggle(panel)}
        >
          {open ? "Close" : summary ? "Edit" : "Set up"}
          <span className="sr-only"> {title.toLowerCase()}</span>
        </Button>
      </div>
      {open && (
        <div id={panelId} className="flex flex-col gap-3 border-t bg-muted/40 p-4">
          {children}
        </div>
      )}
    </section>
  );
}

const SELECT_COLUMNS = "id, system_id, activity, weekdays";

function ActivityEditor({
  systemId,
  systemName,
  activity,
  record,
  todayKey,
  onSaved,
  onRemoved,
  onCancel,
}: {
  systemId: number;
  systemName: string;
  activity: ScheduledActivity;
  record: ActivityScheduleRecord | null;
  todayKey: string;
  onSaved: (record: ActivityScheduleRecord) => void;
  onRemoved: (id: number) => void;
  onCancel: () => void;
}) {
  const copy = ACTIVITY_COPY[activity];
  const [selected, setSelected] = useState<number[]>(record?.weekdays ?? []);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idPrefix = `schedule-${activity}`;
  const nextKey = nextScheduledDate(selected, todayKey);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (selected.length === 0) return;
    setPending(true);
    const { data, error: saveError } = await createClient()
      .from("system_activity_schedules")
      .upsert({ system_id: systemId, activity, weekdays: selected }, { onConflict: "system_id,activity" })
      .select(SELECT_COLUMNS)
      .single();
    setPending(false);
    if (saveError || !data) {
      setError(saveError?.message ?? `${copy.title} could not be saved.`);
      return;
    }
    onSaved({
      id: data.id,
      systemId: data.system_id,
      activity: data.activity as ScheduledActivity,
      weekdays: data.weekdays as number[],
    });
  };

  const remove = async () => {
    if (!record || !window.confirm(`Remove the ${copy.title.toLowerCase()} schedule for ${systemName}?`)) return;
    setPending(true);
    const { error: deleteError } = await createClient()
      .from("system_activity_schedules")
      .delete()
      .eq("id", record.id);
    setPending(false);
    if (deleteError) {
      setError(deleteError.message);
      return;
    }
    onRemoved(record.id);
  };

  return (
    <HydratedForm
      aria-label={`${copy.title} schedule for ${systemName}`}
      className="flex flex-col gap-3"
      onSubmit={submit}
      noValidate
    >
      <p id={`${idPrefix}-days`} className={QUICK_PICK_HEADING_CLASS}>
        {copy.daysLabel}
      </p>
      <WeekdayPicker
        name={`${idPrefix}-weekdays`}
        labelledBy={`${idPrefix}-days`}
        describedBy={`${idPrefix}-preview ${idPrefix}-rule`}
        multiple={activity === "filter_change"}
        value={selected}
        disabled={pending}
        onChange={(weekdays) => {
          setError(null);
          setSelected(weekdays);
        }}
      />
      <p id={`${idPrefix}-preview`} className="text-sm" aria-live="polite">
        {nextKey ? (
          <>
            Next: <span className="font-medium">{formatScheduleDate(nextKey, todayKey)}</span>
          </>
        ) : (
          <span className="text-muted-foreground">Pick a day to schedule {copy.title.toLowerCase()}.</span>
        )}
      </p>
      <p id={`${idPrefix}-rule`} className="text-xs text-muted-foreground">
        {copy.rule}
      </p>
      {error && <ErrorText text={error} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || selected.length === 0}>
          <Save aria-hidden="true" />
          {copy.saveLabel}
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        {record && (
          <Button type="button" variant="ghost" className="sm:ml-auto" disabled={pending} onClick={() => void remove()}>
            <Trash2 aria-hidden="true" />
            Remove schedule
          </Button>
        )}
      </div>
    </HydratedForm>
  );
}
