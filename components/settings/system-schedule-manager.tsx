"use client";

import { useState } from "react";

import { SELECT_CLASS } from "@/components/forms/form-classes";
import {
  FeedingScheduleEditor,
  isSystemFeedingRow,
  type FeedingScheduleRecord,
} from "@/components/settings/feeding-schedule-editor";
import { ScheduleSummaryRow } from "@/components/settings/schedule-summary-row";
import { WeekdayScheduleForm } from "@/components/settings/weekday-picker";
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
    rule: "Due on each day picked. A filter change logged in Maintenance that day clears it.",
  },
} as const;

const SELECT_COLUMNS = "id, system_id, activity, weekdays";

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
  const [message, setMessage] = useState<string | null>(null);

  const system = systems.find((candidate) => candidate.id === systemId) ?? null;
  const feedingRecords = feedingSchedules.filter((record) => record.systemId === systemId);
  const systemFeeding = feedingRecords.find(isSystemFeedingRow) ?? null;
  const overrideCount = feedingRecords.length - (systemFeeding ? 1 : 0);
  const feedingDays = [...new Set(feedingRecords.flatMap((record) => record.weekdays))];

  const next = (weekdays: readonly number[]) => {
    const key = nextScheduledDate(weekdays, todayKey);
    return key ? formatScheduleDate(key, todayKey) : null;
  };
  const toggle = (panel: Panel) => {
    setOpenPanel((current) => (current === panel ? null : panel));
    setMessage(null);
  };

  const saveActivity = async (activity: ScheduledActivity, weekdays: number[]) => {
    if (!system) return null;
    const { data, error } = await createClient()
      .from("system_activity_schedules")
      .upsert({ system_id: system.id, activity, weekdays }, { onConflict: "system_id,activity" })
      .select(SELECT_COLUMNS)
      .single();
    if (error || !data) return error?.message ?? `${ACTIVITY_COPY[activity].title} could not be saved.`;
    const saved: ActivityScheduleRecord = {
      id: data.id,
      systemId: data.system_id,
      activity: data.activity as ScheduledActivity,
      weekdays: data.weekdays as number[],
    };
    setActivitySchedules((current) => [...current.filter((item) => item.id !== saved.id), saved]);
    setOpenPanel(null);
    setMessage(`${ACTIVITY_COPY[activity].title} for ${system.name} saved: ${formatWeekdays(saved.weekdays)}.`);
    return null;
  };

  const removeActivity = async (record: ActivityScheduleRecord) => {
    if (!system) return null;
    const title = ACTIVITY_COPY[record.activity].title;
    if (!window.confirm(`Remove the ${title.toLowerCase()} schedule for ${system.name}?`)) return null;
    const { error } = await createClient().from("system_activity_schedules").delete().eq("id", record.id);
    if (error) return error.message;
    setActivitySchedules((current) => current.filter((item) => item.id !== record.id));
    setOpenPanel(null);
    setMessage(`${title} schedule for ${system.name} removed.`);
    return null;
  };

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
        {message}
      </p>

      {!loadError && system && (
        <div className="divide-y rounded-xl border">
          <ScheduleSummaryRow
            id="schedule-feeding"
            title="Feeding"
            actionTarget="feeding"
            summary={systemFeeding ? formatWeekdays(systemFeeding.weekdays) : overrideCount > 0 ? "Tank groups only" : null}
            detail={overrideCount > 0 ? `${overrideCount} tank-group override${overrideCount === 1 ? "" : "s"}` : null}
            next={next(feedingDays)}
            actionLabel={feedingRecords.length > 0 ? "Edit" : "Set up"}
            open={openPanel === "feeding"}
            onToggle={() => toggle("feeding")}
          >
            <FeedingScheduleEditor
              key={system.id}
              system={system}
              tanks={tanks.filter((tank) => tank.systemId === system.id)}
              records={feedingRecords}
              todayKey={todayKey}
              onSaved={(saved, text) => {
                setFeedingSchedules((current) => [...current.filter((record) => record.id !== saved.id), saved]);
                setMessage(text);
              }}
              onRemoved={(id, text) => {
                setFeedingSchedules((current) => current.filter((record) => record.id !== id));
                setMessage(text);
              }}
              onClose={() => setOpenPanel(null)}
            />
          </ScheduleSummaryRow>

          {(["water_quality", "filter_change"] as const).map((activity) => {
            const copy = ACTIVITY_COPY[activity];
            const record =
              activitySchedules.find((item) => item.systemId === system.id && item.activity === activity) ?? null;
            return (
              <ScheduleSummaryRow
                key={activity}
                id={`schedule-${activity}`}
                title={copy.title}
                actionTarget={copy.title.toLowerCase()}
                summary={record ? formatWeekdays(record.weekdays) : null}
                detail={
                  activity === "water_quality" && !record && system.requiresWeeklyWaterQuality
                    ? "Weekly test required; any day counts"
                    : null
                }
                next={record ? next(record.weekdays) : null}
                actionLabel={record ? "Edit" : "Set up"}
                open={openPanel === activity}
                onToggle={() => toggle(activity)}
              >
                <WeekdayScheduleForm
                  key={`${system.id}-${record?.weekdays.join(",") ?? "none"}`}
                  idPrefix={`schedule-${activity}-form`}
                  formLabel={`${copy.title} schedule for ${system.name}`}
                  daysLabel={copy.daysLabel}
                  multiple={activity === "filter_change"}
                  initialWeekdays={record?.weekdays ?? []}
                  todayKey={todayKey}
                  rule={copy.rule}
                  saveLabel={copy.saveLabel}
                  onSave={(weekdays) => saveActivity(activity, weekdays)}
                  onCancel={() => setOpenPanel(null)}
                  onRemove={record ? () => removeActivity(record) : undefined}
                />
              </ScheduleSummaryRow>
            );
          })}
        </div>
      )}
    </div>
  );
}
