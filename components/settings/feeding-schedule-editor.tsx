"use client";

import { HydratedForm } from "@/components/forms/hydrated-form";
import { Save, Trash2 } from "lucide-react";
import { useState } from "react";

import { QUICK_PICK_HEADING_CLASS } from "@/components/forms/form-classes";
import { WeekdayPicker } from "@/components/settings/weekday-picker";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import {
  formatTankGroup,
  formatWeekdays,
  listOverrideScopes,
  parseTankName,
  type TankGroup,
  type TankPosition,
} from "@/lib/systems/feeding-schedule";

type SystemOption = { id: number; name: string };
type TankOption = { id: number; systemId: number; name: string };

export type FeedingScheduleRecord = {
  id: number;
  systemId: number;
  tankPosition: TankPosition | null;
  sizeLiters: number | null;
  weekdays: number[];
};

type ScheduleRow = {
  id: number;
  system_id: number;
  tank_position: string | null;
  size_liters: number | string | null;
  weekdays: number[];
};

const SELECT_COLUMNS = "id, system_id, tank_position, size_liters, weekdays";

function toScheduleRecord(row: ScheduleRow): FeedingScheduleRecord {
  return {
    id: row.id,
    systemId: row.system_id,
    tankPosition: row.tank_position as TankPosition | null,
    sizeLiters: row.size_liters === null ? null : Number(row.size_liters),
    weekdays: row.weekdays,
  };
}

const isSameGroup = (record: FeedingScheduleRecord, group: TankGroup) =>
  record.tankPosition === group.position && record.sizeLiters === group.sizeLiters;

export const isSystemFeedingRow = (record: FeedingScheduleRecord) =>
  record.tankPosition === null && record.sizeLiters === null;

// The Feeding panel of Settings > System schedules: the system schedule plus tank-group overrides.
export function FeedingScheduleEditor({
  system,
  tanks,
  records,
  onSaved,
  onRemoved,
  onMessage,
}: {
  system: SystemOption;
  tanks: TankOption[];
  records: FeedingScheduleRecord[];
  onSaved: (record: FeedingScheduleRecord) => void;
  onRemoved: (id: number) => void;
  onMessage: (message: { error: string } | { success: string }) => void;
}) {
  const [pendingAction, setPendingAction] = useState<string | null>(null);

  const systemSchedule = records.find(isSystemFeedingRow) ?? null;
  const overrideScopes = listOverrideScopes(
    tanks.map((tank) => tank.name),
    records.map((record) => ({ position: record.tankPosition, sizeLiters: record.sizeLiters })),
  );
  const ungroupedTanks = tanks.filter((tank) => {
    const group = parseTankName(tank.name);
    return group.position === null && group.sizeLiters === null;
  });

  const save = async (
    existing: FeedingScheduleRecord | null,
    group: TankGroup,
    weekdays: number[],
    label: string,
  ) => {
    setPendingAction(`save-${formatTankGroup(group) || "system"}`);
    const supabase = createClient();
    const result = existing
      ? await supabase
          .from("feeding_schedules")
          .update({ weekdays })
          .eq("id", existing.id)
          .select(SELECT_COLUMNS)
          .single()
      : await supabase
          .from("feeding_schedules")
          .insert({
            system_id: system.id,
            tank_position: group.position,
            size_liters: group.sizeLiters,
            weekdays,
          })
          .select(SELECT_COLUMNS)
          .single();
    setPendingAction(null);

    if (result.error || !result.data) {
      onMessage({ error: result.error?.message ?? "Feeding schedule could not be saved." });
      return false;
    }
    const saved = toScheduleRecord(result.data);
    onSaved(saved);
    onMessage({ success: `${label} saved: ${formatWeekdays(saved.weekdays)}.` });
    return true;
  };

  const remove = async (existing: FeedingScheduleRecord, label: string) => {
    if (!window.confirm(`Remove the ${label}?`)) return false;
    setPendingAction(`delete-${existing.id}`);
    const supabase = createClient();
    const { error: deleteError } = await supabase
      .from("feeding_schedules")
      .delete()
      .eq("id", existing.id);
    setPendingAction(null);

    if (deleteError) {
      onMessage({ error: deleteError.message });
      return false;
    }
    onRemoved(existing.id);
    onMessage({ success: `${label} removed.` });
    return true;
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Tank names set the overrides: a Lower, Upper, Left or Right prefix is used first, then
        the size (e.g. Lower-14.6L, 200L).
      </p>
      <div className="divide-y rounded-md border bg-background">
        <ScheduleEditor
          key={`system-${system.id}-${systemSchedule?.weekdays.join(",") ?? "none"}`}
          idPrefix={`system-${system.id}`}
          heading={`${system.name} schedule`}
          hint={systemSchedule ? null : "No schedule. No feeding is shown as due."}
          schedule={systemSchedule}
          disabled={pendingAction !== null}
          onSave={(weekdays) => save(systemSchedule, { position: null, sizeLiters: null }, weekdays, `${system.name} schedule`)}
          onRemove={systemSchedule ? () => remove(systemSchedule, `${system.name} schedule`) : null}
        />
        {overrideScopes.map((scope) => {
          const override = records.find((record) => isSameGroup(record, scope)) ?? null;
          const name = formatTankGroup(scope);
          const label = `${name} override`;
          const idKey = `${scope.position ?? "any"}-${scope.sizeLiters ?? "any"}`;
          const matching = tanks
            .filter((tank) => {
              const group = parseTankName(tank.name);
              return (
                (scope.position === null || group.position === scope.position) &&
                (scope.sizeLiters === null || group.sizeLiters === scope.sizeLiters)
              );
            })
            .map((tank) => tank.name);
          return (
            <ScheduleEditor
              key={`override-${idKey}-${override?.weekdays.join(",") ?? "none"}`}
              idPrefix={`override-${idKey}`}
              heading={name}
              hint={[
                matching.length > 0 ? `Tanks: ${matching.join(", ")}` : "No tank matches this name now",
                override
                  ? "Using this override"
                  : systemSchedule
                    ? `Follows the system schedule: ${formatWeekdays(systemSchedule.weekdays)}`
                    : "No schedule",
              ].join(". ")}
              schedule={override}
              saveLabel={override ? "Save override" : "Add override"}
              removeLabel="Use system schedule"
              disabled={pendingAction !== null}
              onSave={(weekdays) => save(override, scope, weekdays, label)}
              onRemove={override ? () => remove(override, label) : null}
            />
          );
        })}
        {ungroupedTanks.length > 0 && (
          <p className="p-4 text-xs text-muted-foreground">
            No override is possible for {ungroupedTanks.map((tank) => tank.name).join(", ")}: the
            name has no Lower, Upper, Left or Right prefix and no size. These follow the system
            schedule.
          </p>
        )}
      </div>
    </div>
  );
}

function ScheduleEditor({
  idPrefix,
  heading,
  hint,
  schedule,
  saveLabel,
  removeLabel = "Remove",
  disabled,
  onSave,
  onRemove,
}: {
  idPrefix: string;
  heading: string;
  hint: string | null;
  schedule: FeedingScheduleRecord | null;
  saveLabel?: string;
  removeLabel?: string;
  disabled: boolean;
  onSave: (weekdays: number[]) => Promise<boolean>;
  onRemove: (() => Promise<boolean>) | null;
}) {
  const [selected, setSelected] = useState<number[]>(schedule?.weekdays ?? []);
  const [rowError, setRowError] = useState<string | null>(null);
  const headingId = `${idPrefix}-heading`;
  const daysId = `${idPrefix}-days`;
  const errorId = `${idPrefix}-error`;

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (selected.length === 0) {
      setRowError("Choose at least one weekday");
      return;
    }
    await onSave(selected);
  };

  return (
    <HydratedForm
      aria-labelledby={headingId}
      className="grid gap-3 p-4 lg:grid-cols-[14rem_minmax(0,1fr)_auto] lg:items-start"
      onSubmit={submit}
      noValidate
    >
      <div className="flex flex-col gap-1">
        <span id={headingId} className="text-sm font-medium">
          {heading}
        </span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </div>

      <div className="grid gap-2">
        <p id={daysId} className={QUICK_PICK_HEADING_CLASS}>
          Weekdays
        </p>
        <WeekdayPicker
          name={`${idPrefix}-weekdays`}
          labelledBy={`${headingId} ${daysId}`}
          describedBy={rowError ? errorId : undefined}
          multiple
          value={selected}
          disabled={disabled}
          onChange={(weekdays) => {
            setRowError(null);
            setSelected(weekdays);
          }}
        />
        {rowError && (
          <p id={errorId} className="text-sm text-red-500" role="alert">
            {rowError}
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-2 lg:justify-end">
        <Button type="submit" disabled={disabled}>
          <Save aria-hidden="true" />
          {saveLabel ?? (schedule ? "Save" : "Add")}
        </Button>
        {onRemove && (
          <Button type="button" variant="outline" disabled={disabled} onClick={() => void onRemove()}>
            <Trash2 aria-hidden="true" />
            {removeLabel}
          </Button>
        )}
      </div>
    </HydratedForm>
  );
}
