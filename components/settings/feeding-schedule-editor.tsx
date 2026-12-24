"use client";

import { useState } from "react";

import { ScheduleSummaryRow } from "@/components/settings/schedule-summary-row";
import { WeekdayScheduleForm } from "@/components/settings/weekday-picker";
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

// The Feeding panel of Settings > System schedules: the system's days, then tank-group overrides.
export function FeedingScheduleEditor({
  system,
  tanks,
  records,
  todayKey,
  onSaved,
  onRemoved,
  onClose,
}: {
  system: SystemOption;
  tanks: TankOption[];
  records: FeedingScheduleRecord[];
  todayKey: string;
  onSaved: (record: FeedingScheduleRecord, message: string) => void;
  onRemoved: (id: number, message: string) => void;
  onClose: () => void;
}) {
  const [openScope, setOpenScope] = useState<string | null>(null);

  const systemSchedule = records.find(isSystemFeedingRow) ?? null;
  const systemLabel = `${system.name} schedule`;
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
    if (result.error || !result.data) {
      return result.error?.message ?? "Feeding schedule could not be saved.";
    }
    const saved = toScheduleRecord(result.data);
    onSaved(saved, `${label} saved: ${formatWeekdays(saved.weekdays)}.`);
    return null;
  };

  const remove = async (existing: FeedingScheduleRecord, label: string, prompt: string) => {
    if (!window.confirm(prompt)) return null;
    const { error } = await createClient().from("feeding_schedules").delete().eq("id", existing.id);
    if (error) return error.message;
    onRemoved(existing.id, `${label} removed.`);
    return null;
  };

  return (
    <div className="flex flex-col gap-6">
      <WeekdayScheduleForm
        key={`system-${systemSchedule?.weekdays.join(",") ?? "none"}`}
        idPrefix={`feeding-system-${system.id}`}
        formLabel={systemLabel}
        daysLabel="Feeding days"
        multiple
        initialWeekdays={systemSchedule?.weekdays ?? []}
        todayKey={todayKey}
        rule="Due on each day picked. Tank groups below can use their own days."
        saveLabel="Save feeding"
        onSave={async (weekdays) => {
          const error = await save(systemSchedule, { position: null, sizeLiters: null }, weekdays, systemLabel);
          if (!error) onClose();
          return error;
        }}
        onCancel={onClose}
        onRemove={
          systemSchedule
            ? async () => {
                const error = await remove(systemSchedule, systemLabel, `Remove the feeding schedule for ${system.name}?`);
                if (!error) onClose();
                return error;
              }
            : undefined
        }
      />

      {(overrideScopes.length > 0 || ungroupedTanks.length > 0) && (
        <div className="flex flex-col gap-2">
          <div>
            <h3 className="text-sm font-medium">Tank-group overrides</h3>
            <p className="text-xs text-muted-foreground">
              Groups come from tank names: a Lower, Upper, Left or Right prefix, then the size (e.g.
              Lower-14.6L, 200L).
            </p>
          </div>
          {overrideScopes.length > 0 && (
            <div className="divide-y rounded-lg border bg-background">
              {overrideScopes.map((scope) => {
                const override = records.find((record) => isSameGroup(record, scope)) ?? null;
                const name = formatTankGroup(scope);
                const scopeKey = `${scope.position ?? "any"}-${scope.sizeLiters ?? "any"}`;
                const matching = tanks
                  .filter((tank) => {
                    const group = parseTankName(tank.name);
                    return (
                      (scope.position === null || group.position === scope.position) &&
                      (scope.sizeLiters === null || group.sizeLiters === scope.sizeLiters)
                    );
                  })
                  .map((tank) => tank.name);
                const open = openScope === scopeKey;
                return (
                  <ScheduleSummaryRow
                    key={scopeKey}
                    id={`feeding-override-${system.id}-${scopeKey}`}
                    title={name}
                    titleLevel="h4"
                    summary={
                      override
                        ? formatWeekdays(override.weekdays)
                        : systemSchedule
                          ? `Follows the system schedule (${formatWeekdays(systemSchedule.weekdays)})`
                          : "Follows the system schedule"
                    }
                    muted={!override}
                    detail={matching.length > 0 ? `Tanks: ${matching.join(", ")}` : "No tank matches this name now"}
                    actionLabel={override ? "Edit" : "Set override"}
                    open={open}
                    compact
                    onToggle={() => setOpenScope(open ? null : scopeKey)}
                  >
                    <WeekdayScheduleForm
                      key={override?.weekdays.join(",") ?? "none"}
                      idPrefix={`feeding-override-${system.id}-${scopeKey}-form`}
                      formLabel={name}
                      daysLabel="Feeding days"
                      multiple
                      initialWeekdays={override?.weekdays ?? []}
                      todayKey={todayKey}
                      saveLabel="Save override"
                      removeLabel="Use system schedule"
                      onSave={async (weekdays) => {
                        const error = await save(override, scope, weekdays, `${name} override`);
                        if (!error) setOpenScope(null);
                        return error;
                      }}
                      onCancel={() => setOpenScope(null)}
                      onRemove={
                        override
                          ? async () => {
                              const error = await remove(override, `${name} override`, `Remove the ${name} override?`);
                              if (!error) setOpenScope(null);
                              return error;
                            }
                          : undefined
                      }
                    />
                  </ScheduleSummaryRow>
                );
              })}
            </div>
          )}
          {ungroupedTanks.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {ungroupedTanks.map((tank) => tank.name).join(", ")} can’t have an override: the name has no
              prefix or size. These follow the system schedule.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
