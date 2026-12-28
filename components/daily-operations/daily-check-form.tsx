"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DateTimeFields } from "@/components/forms/date-time-fields";
import {
  ExistingEntriesNotice,
  useExistingEntries,
} from "@/components/daily-operations/existing-entries-notice";
import { recordedMark } from "@/lib/daily-operations/existing-entries";
import { FieldError } from "@/components/forms/field-error";
import { InitialsField } from "@/components/forms/initials-field";
import { HydratedForm } from "@/components/forms/hydrated-form";
import {
  getPacificDateString,
  getPacificTimeString,
  parsePacificInstant,
} from "@/lib/pacific-date-time";
import { QUICK_PICK_HEADING_CLASS } from "@/components/forms/form-classes";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CHECK_TYPES, CONSUMPTION_STATUSES } from "@/lib/config/reference-data";
import { createClient } from "@/lib/supabase/client";
import { nullIfBlank } from "@/lib/utils";
import {
  convertTemperatureInput,
  dailyCheckSchema,
  storedCelsius,
  TEMPERATURE_UNITS,
  temperatureInRange,
  temperatureRangeMessage,
  type DailyCheckFormInput,
  type DailyCheckFormValues,
  type TemperatureUnit,
} from "@/lib/validation/daily-check";

type SystemOption = { id: number; name: string; requiresTemperature: boolean };
type PendingFeedingLog = { id: number; animalName: string; systemId: number };
type ConsumptionStatus = (typeof CONSUMPTION_STATUSES)[number];

const CONSUMPTION_LABELS: Record<ConsumptionStatus, string> = {
  full: "Full",
  partial: "Partial",
  none: "None",
  unknown: "Unknown",
};

const ROW_GRID_CLASS =
  "gap-3 lg:grid-cols-[minmax(8rem,1fr)_8rem_10rem_minmax(8rem,2fr)] lg:items-start";

export function DailyCheckForm({
  systems,
  defaultCheckType,
  pendingFeedingLogs = [],
  pendingFeedingLoadError,
}: {
  systems: SystemOption[];
  defaultCheckType?: (typeof CHECK_TYPES)[number];
  pendingFeedingLogs?: PendingFeedingLog[];
  pendingFeedingLoadError?: string;
}) {
  const router = useRouter();
  const [serverError, setServerError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Set once the round inserts, so a retry after a failed consumption follow-up
  // only re-runs the follow-up instead of duplicating every system's check.
  const [checksSaved, setChecksSaved] = useState(false);
  // Per-animal consumption picks for the PM follow-up section; kept outside the
  // zod-validated form state since it's optional and shouldn't block the check.
  const [consumption, setConsumption] = useState<
    Record<number, ConsumptionStatus | "">
  >({});

  const freshValues = (): DailyCheckFormInput => ({
    date: getPacificDateString(),
    time: getPacificTimeString(),
    checkType: defaultCheckType ?? "AM",
    temperatureUnit: "F",
    systems: systems.map((system) => ({
      systemId: String(system.id),
      requiresTemperature: system.requiresTemperature,
      waterRunning: false,
      sumpLevelChecked: false,
      temperature: "",
      notes: "",
    })),
    recorderInitials: "",
  });

  const {
    register,
    handleSubmit,
    control,
    watch,
    reset,
    setError,
    clearErrors,
    setValue,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<DailyCheckFormInput, unknown, DailyCheckFormValues>({
    resolver: zodResolver(dailyCheckSchema),
    defaultValues: freshValues(),
  });

  const checkType = watch("checkType");
  const temperatureUnit = watch("temperatureUnit");
  const existing = useExistingEntries("daily_check", watch("date"), {
    systemIds: systems.map((system) => system.id), checkType,
  });
  const existingMatches = existing.rows;
  const checkedSystemCount = new Set(existingMatches.map((row) => row.system_id)).size;
  const systemMark = (systemId: number) =>
    recordedMark(existingMatches.filter((row) => row.system_id === systemId));
  const followUpSystems = systems
    .map((system) => ({
      system,
      logs: pendingFeedingLogs.filter((log) => log.systemId === system.id),
    }))
    .filter(({ logs }) => logs.length > 0);

  const changeTemperatureUnit = (nextUnit: TemperatureUnit) => {
    const currentUnit = getValues("temperatureUnit");
    if (nextUnit === currentUnit) return;

    const currentRows = getValues("systems");
    const invalidIndexes = currentRows.flatMap(({ temperature, requiresTemperature }, index) => {
      if (!requiresTemperature || !temperature.trim()) return [];
      const value = Number(temperature);
      return Number.isFinite(value) && temperatureInRange(value, currentUnit)
        ? []
        : [index];
    });
    if (invalidIndexes.length > 0) {
      for (const index of invalidIndexes) {
        setError(`systems.${index}.temperature`, {
          message: temperatureRangeMessage(currentUnit),
        });
      }
      return;
    }

    setValue("temperatureUnit", nextUnit, { shouldDirty: true });
    currentRows.forEach(({ temperature, temperatureSource, requiresTemperature }, index) => {
      if (!requiresTemperature || !temperature.trim()) return;
      const source = temperatureSource ?? { value: temperature, unit: currentUnit };
      setValue(
        `systems.${index}.temperatureSource`,
        source.unit === nextUnit ? undefined : source,
      );
      setValue(`systems.${index}.temperature`, convertTemperatureInput(source.value, source.unit, nextUnit), {
        shouldDirty: true,
      });
      clearErrors(`systems.${index}.temperature`);
    });
  };

  const onSubmit = async (values: DailyCheckFormValues) => {
    setServerError(null);
    setSaved(false);
    const instant = parsePacificInstant(values.date, values.time);
    if (instant.error !== undefined) {
      setError("time", { message: instant.error });
      return;
    }

    const supabase = createClient();
    if (!checksSaved) {
      // One multi-row insert is a single statement, so the round saves all-or-nothing.
      const { error } = await supabase.from("daily_checks").insert(
        values.systems.map((row) => ({
          checked_at: instant.iso,
          system_id: row.systemId,
          check_type: values.checkType,
          water_running: row.waterRunning,
          sump_level_checked: row.sumpLevelChecked,
          temperature: row.temperature,
          notes: nullIfBlank(row.notes),
          recorder_initials: nullIfBlank(values.recorderInitials),
        })),
      );
      if (error) {
        setServerError(error.message);
        return;
      }
      setChecksSaved(true);
    }

    const consumptionUpdates =
      values.checkType === "PM"
        ? pendingFeedingLogs.filter((log) => consumption[log.id])
        : [];
    if (consumptionUpdates.length > 0) {
      const results = await Promise.all(
        consumptionUpdates.map((log) =>
          supabase
            .from("feeding_logs")
            .update({
              consumption_status: consumption[log.id],
              consumption_checked_at: new Date().toISOString(),
              consumption_recorder_initials: nullIfBlank(values.recorderInitials),
            })
            .eq("id", log.id),
        ),
      );
      const failed = results.find((r) => r.error);
      if (failed?.error) {
        setServerError(
          `Checks saved, but consumption follow-up failed: ${failed.error.message}. Retry saves only the follow-up.`,
        );
        return;
      }
    }

    reset(freshValues());
    setChecksSaved(false);
    setConsumption({});
    setSaved(true);
    existing.refresh();
    router.refresh();
  };

  const saveLabel = checksSaved
    ? "Retry consumption follow-up"
    : `Save ${systems.length} ${systems.length === 1 ? "check" : "checks"}`;

  return (
    <Card className="w-full max-w-4xl">
      <CardHeader>
        <CardTitle className="text-2xl">Daily check</CardTitle>
        <CardDescription>
          Log the AM or PM check for every system in one save. Temperatures are saved in Celsius.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <HydratedForm onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4 md:gap-5">
          <DateTimeFields
            idPrefix="daily-check"
            date={register("date")}
            time={register("time")}
            errors={{ date: errors.date?.message, time: errors.time?.message }}
          />

          <div className="grid gap-2">
            <Label>Check</Label>
            <div className="flex gap-2 sm:max-w-xs">
              {CHECK_TYPES.map((t) => (
                <Button
                  key={t}
                  type="button"
                  variant={checkType === t ? "default" : "outline"}
                  aria-pressed={checkType === t}
                  className="flex-1"
                  onClick={() =>
                    setValue("checkType", t, { shouldValidate: true })
                  }
                >
                  {t}
                </Button>
              ))}
            </div>
            <ExistingEntriesNotice
              matches={existingMatches}
              failed={existing.failed}
              date={existing.date}
              subject={`the ${checkType} check (${checkedSystemCount} of ${systems.length} ${systems.length === 1 ? "system" : "systems"})`}
            />
          </div>

          <div role="group" aria-labelledby="daily-check-systems-heading" className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p id="daily-check-systems-heading" className={QUICK_PICK_HEADING_CLASS}>
                Systems
              </p>
              <div role="group" aria-label="Temperature unit" className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Temperature unit</span>
                {TEMPERATURE_UNITS.map((unit) => (
                  <Button
                    key={unit}
                    type="button"
                    size="sm"
                    variant={temperatureUnit === unit ? "default" : "outline"}
                    aria-pressed={temperatureUnit === unit}
                    onClick={() => changeTemperatureUnit(unit)}
                  >
                    °{unit}
                  </Button>
                ))}
              </div>
            </div>
            <div className="overflow-hidden rounded-lg border border-input">
              <div
                aria-hidden="true"
                className={`${ROW_GRID_CLASS} hidden border-b border-input bg-muted/30 px-4 py-2 text-xs text-muted-foreground lg:grid`}
              >
                <span>System</span>
                <span>Temperature (°{temperatureUnit})</span>
                <span>Checklist</span>
                <span>Notes</span>
              </div>
              {systems.map((system, index) => {
                const rowErrors = errors.systems?.[index];
                const idPrefix = `daily-check-${system.id}`;
                const temperature = watch(`systems.${index}.temperature`);
                const temperatureSource = watch(`systems.${index}.temperatureSource`);
                const numericTemperature = Number(temperature);
                const celsiusPreview =
                  (temperatureUnit === "F" || temperatureSource) &&
                  temperature.trim() &&
                  Number.isFinite(numericTemperature) &&
                  temperatureInRange(numericTemperature, temperatureUnit)
                    ? storedCelsius(
                        temperatureSource ? Number(temperatureSource.value) : numericTemperature,
                        temperatureSource?.unit ?? temperatureUnit,
                      ).toFixed(2)
                    : null;
                return (
                  <div
                    key={system.id}
                    role="group"
                    aria-labelledby={`${idPrefix}-name`}
                    className={`${ROW_GRID_CLASS} grid border-t border-input px-4 py-3 [&:nth-child(2)]:border-t-0`}
                  >
                    <div className="lg:pt-2">
                      <p id={`${idPrefix}-name`} className="text-sm font-medium">
                        {system.name}
                      </p>
                      {systemMark(system.id) && (
                        <p className="text-xs text-amber-700 dark:text-amber-400">
                          {systemMark(system.id)}
                        </p>
                      )}
                    </div>
                    {!system.requiresTemperature ? (
                      <p className="text-sm text-muted-foreground lg:pt-2">
                        <span className="lg:sr-only">Temperature: </span>Not required
                      </p>
                    ) : (
                      <div className="grid gap-1">
                        <Label htmlFor={`${idPrefix}-temperature`} className="lg:sr-only">
                          Temperature (°{temperatureUnit})
                        </Label>
                        <Input
                          id={`${idPrefix}-temperature`}
                          inputMode="decimal"
                          placeholder={temperatureUnit === "F" ? "e.g. 54.5" : "e.g. 12.5"}
                          aria-label={`${system.name} temperature (°${temperatureUnit})`}
                          aria-invalid={Boolean(rowErrors?.temperature)}
                          aria-describedby={
                            rowErrors?.temperature ? `${idPrefix}-temperature-error` : undefined
                          }
                          {...register(`systems.${index}.temperature`, {
                            onChange: () => {
                              setValue(`systems.${index}.temperatureSource`, undefined);
                              clearErrors(`systems.${index}.temperature`);
                            },
                          })}
                        />
                        {celsiusPreview !== null && (
                          <p className="text-xs text-muted-foreground">→ {celsiusPreview} °C</p>
                        )}
                        <FieldError
                          id={`${idPrefix}-temperature-error`}
                          message={rowErrors?.temperature?.message}
                        />
                      </div>
                    )}
                    <div className="grid gap-2 lg:pt-2">
                      <div className="flex items-center gap-2">
                        <Controller
                          control={control}
                          name={`systems.${index}.waterRunning`}
                          render={({ field }) => (
                            <Checkbox
                              id={`${idPrefix}-water-running`}
                              aria-label={`${system.name} water running`}
                              checked={field.value}
                              onCheckedChange={(v) => field.onChange(v === true)}
                            />
                          )}
                        />
                        <Label htmlFor={`${idPrefix}-water-running`}>Water running</Label>
                      </div>
                      <div className="flex items-center gap-2">
                        <Controller
                          control={control}
                          name={`systems.${index}.sumpLevelChecked`}
                          render={({ field }) => (
                            <Checkbox
                              id={`${idPrefix}-sump-level-checked`}
                              aria-label={`${system.name} sump level checked`}
                              checked={field.value}
                              onCheckedChange={(value) => field.onChange(value === true)}
                            />
                          )}
                        />
                        <Label htmlFor={`${idPrefix}-sump-level-checked`}>Sump level checked</Label>
                      </div>
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor={`${idPrefix}-notes`} className="lg:sr-only">
                        Notes
                      </Label>
                      <Input
                        id={`${idPrefix}-notes`}
                        aria-label={`${system.name} notes`}
                        aria-invalid={Boolean(rowErrors?.notes)}
                        aria-describedby={
                          rowErrors?.notes ? `${idPrefix}-notes-error` : undefined
                        }
                        {...register(`systems.${index}.notes`)}
                      />
                      <FieldError
                        id={`${idPrefix}-notes-error`}
                        message={rowErrors?.notes?.message}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="text-sm text-muted-foreground">
              Check the box only after you see water running. Unchecked saves as not running.
            </p>
            <FieldError message={errors.systems?.root?.message ?? errors.systems?.message} />
          </div>

          {pendingFeedingLoadError && (
            <p className="text-sm text-red-500" role="alert">
              Pending feeding follow-ups could not be loaded. Consumption updates may be
              incomplete. {pendingFeedingLoadError}
            </p>
          )}

          {followUpSystems.length > 0 && checkType === "PM" && (
            <div className="grid gap-4">
              <Label>Consumption follow-up</Label>
              {followUpSystems.map(({ system, logs }) => (
                <div key={system.id} className="grid gap-3">
                  <p className="text-sm text-muted-foreground">{system.name}</p>
                  {logs.map((log) => (
                    <div key={log.id} className="grid gap-2">
                      <Label>{log.animalName}</Label>
                      <div className="flex gap-2">
                        {CONSUMPTION_STATUSES.map((status) => (
                          <Button
                            key={status}
                            type="button"
                            variant={
                              consumption[log.id] === status ? "default" : "outline"
                            }
                            className="flex-1"
                            onClick={() =>
                              setConsumption((prev) => ({
                                ...prev,
                                [log.id]: status,
                              }))
                            }
                          >
                            {CONSUMPTION_LABELS[status]}
                          </Button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          <InitialsField
            idPrefix="daily-check"
            registration={register("recorderInitials")}
            error={errors.recorderInitials?.message}
          />

          <FieldError message={serverError ?? undefined} />
          {saved && (
            <p className="text-sm text-emerald-700 dark:text-emerald-400" role="status" aria-live="polite">
              Daily check saved.
            </p>
          )}

          <Button type="submit" disabled={isSubmitting} className="sm:self-end">
            {isSubmitting ? "Saving…" : saveLabel}
          </Button>
        </HydratedForm>
      </CardContent>
    </Card>
  );
}
