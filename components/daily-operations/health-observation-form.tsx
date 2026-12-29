"use client";

import { HydratedForm } from "@/components/forms/hydrated-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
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
import { FieldError } from "@/components/forms/field-error";
import { InitialsField } from "@/components/forms/initials-field";
import {
  formatPacificDateTime,
  getPacificDateString,
  getPacificTimeString,
  parsePacificInstant,
} from "@/lib/pacific-date-time";
import { SELECT_CLASS } from "@/components/forms/form-classes";
import {
  animalOptionLabel,
  useSystemScope,
} from "@/components/daily-operations/batch-scope-checklist";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ARM_CURLING_PERCENTAGES,
  CHECK_TYPES,
  HEALTH_ISSUE_LABELS,
  HEALTH_ISSUE_TYPES,
  SEVERITY_MAX,
  SEVERITY_MIN,
} from "@/lib/config/reference-data";
import {
  eligibleAnimalsForScope,
  sortRoster,
  type BatchScopeAnimal,
  type BatchScopeSystem,
  type BatchScopeTank,
} from "@/lib/daily-operations/batch-selection";
import { matchingEntries, recordedMark } from "@/lib/daily-operations/existing-entries";
import {
  openFeedingLabel,
  openFeedingsForCheck,
  type OpenFeeding,
} from "@/lib/daily-operations/open-feedings";
import { createClient } from "@/lib/supabase/client";
import { nullIfBlank } from "@/lib/utils";
import {
  healthObservationSchema,
  type HealthObservationFormInput,
  type HealthObservationFormValues,
  type HealthObservationRowInput,
} from "@/lib/validation/health-observation";

const SEVERITIES = Array.from(
  { length: SEVERITY_MAX - SEVERITY_MIN + 1 },
  (_, index) => SEVERITY_MIN + index,
);

const blankRow = (animal: BatchScopeAnimal): HealthObservationRowInput => ({
  animalId: String(animal.id),
  tankId: String(animal.tankId),
  severity: "",
  issues: [],
  spineCount: "",
  armCurlingPercent: "",
  notes: "",
});

const isTouched = (row: HealthObservationRowInput) =>
  Boolean(row.severity || row.issues?.length || row.notes?.trim());

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function HealthObservationForm({
  systems,
  tanks,
  animals,
  openFeedings = [],
  openFeedingLoadError,
}: {
  systems: BatchScopeSystem[];
  tanks: BatchScopeTank[];
  animals: BatchScopeAnimal[];
  openFeedings?: OpenFeeding[];
  openFeedingLoadError?: string;
}) {
  const router = useRouter();
  const { system, replaceScopeParams, rememberSystem } = useSystemScope({
    logType: "health-observation",
    systems,
    lastSystemStorageKey: "ssl:last-health-system",
  });
  const roster = useMemo(
    () => sortRoster(
      eligibleAnimalsForScope({ systemId: system?.id ?? null, tankId: null, animalId: null }, tanks, animals),
      tanks,
    ),
    [animals, tanks, system?.id],
  );
  const rosterKey = roster.map((animal) => animal.id).join(",");
  const animalById = useMemo(() => new Map(animals.map((animal) => [String(animal.id), animal])), [animals]);
  const tankById = useMemo(() => new Map(tanks.map((tank) => [String(tank.id), tank])), [tanks]);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ observations: number; eaten: number; inTank: number } | null>(null);
  // Feeding ids the observer checked as still in the tank; everything else shown is eaten.
  const [stillInTank, setStillInTank] = useState<ReadonlySet<number>>(new Set());
  // Hides feedings just marked eaten until the page data refreshes.
  const [closedFeedingIds, setClosedFeedingIds] = useState<ReadonlySet<number>>(new Set());
  // Set once observations insert, so a retry after a failed food check doesn't duplicate them.
  const [observationsSaved, setObservationsSaved] = useState(false);

  const freshValues = (): HealthObservationFormInput => ({
    date: getPacificDateString(),
    time: getPacificTimeString(),
    observationPeriod: "AM",
    recorderInitials: "",
    rows: roster.map(blankRow),
  });

  const {
    register,
    handleSubmit,
    reset,
    control,
    watch,
    getValues,
    setError,
    clearErrors,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<HealthObservationFormInput, unknown, HealthObservationFormValues>({
    resolver: zodResolver(healthObservationSchema),
    defaultValues: freshValues(),
  });

  // A new roster (system switch or reload) starts every animal unreviewed.
  useEffect(() => {
    reset({ ...getValues(), rows: roster.map(blankRow) });
    setStillInTank(new Set());
    setObservationsSaved(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rosterKey captures roster identity
  }, [rosterKey]);

  const rows = watch("rows");
  const checkDate = watch("date");
  const foodFor = (animalId: string | number) =>
    openFeedingsForCheck(openFeedings, Number(animalId), checkDate, getPacificDateString())
      .filter((feeding) => !closedFeedingIds.has(feeding.id));
  const reviewedCount = rows.filter((row) => row.severity).length;
  const remainingCount = rows.length - reviewedCount;
  const canMarkHealthy = rows.some((row) => !row.severity && !row.issues?.length);

  const observationPeriod = watch("observationPeriod");
  const existing = useExistingEntries("health_observation", watch("date"),
    roster.length ? { animalIds: roster.map((animal) => animal.id), observationPeriod } : null);
  const existingMatches = existing.rows;
  const recordedCount = new Set(existingMatches.map((row) => row.animal_id)).size;

  const onSystemChange = (value: string) => {
    if ((rows.some(isTouched) || stillInTank.size > 0) && !window.confirm("Discard your unsaved changes?")) return;
    setSaved(null);
    replaceScopeParams({ system: value || null });
  };

  const markRemainingHealthy = () => {
    rows.forEach((row, index) => {
      if (row.severity || row.issues?.length) return;
      setValue(`rows.${index}.severity`, String(SEVERITY_MIN), { shouldDirty: true });
      clearErrors(`rows.${index}.severity`);
    });
  };

  const onSubmit = async (values: HealthObservationFormValues) => {
    setServerError(null);
    setSaved(null);
    const instant = parsePacificInstant(values.date, values.time);
    if (instant.error !== undefined) {
      setError("time", { message: instant.error });
      return;
    }

    const recorderInitials = nullIfBlank(values.recorderInitials);
    const supabase = createClient();
    if (!observationsSaved) {
      const { error } = await supabase
        .from("health_observations")
        .insert(values.rows.map((row) => ({
          observed_at: instant.iso,
          observation_period: values.observationPeriod,
          animal_id: row.animalId,
          tank_id: row.tankId,
          severity: row.severity,
          issues: row.issues,
          spine_count: row.spineCount,
          arm_curling_percent: row.armCurlingPercent,
          notes: nullIfBlank(row.notes),
          recorder_initials: recorderInitials,
        })));
      if (error) {
        setServerError(error.message);
        return;
      }
      setObservationsSaved(true);
      existing.refresh();
    }

    const shownFeedingIds = values.rows.flatMap((row) => foodFor(row.animalId).map((feeding) => feeding.id));
    const eatenIds = shownFeedingIds.filter((id) => !stillInTank.has(id));
    let eatenCount = 0;
    if (eatenIds.length > 0) {
      // Skip feedings someone else already closed so their answer stands.
      const { data: eatenRows, error } = await supabase
        .from("feeding_logs")
        .update({
          consumption_status: "full",
          consumption_checked_at: instant.iso,
          consumption_recorder_initials: recorderInitials,
        })
        .in("id", eatenIds)
        .is("consumption_status", null)
        .select("id");
      if (error) {
        setServerError(
          `Observations saved, but the food check failed: ${error.message}. Retry saves only the food check.`,
        );
        return;
      }
      eatenCount = eatenRows.length;
    }

    reset({ ...freshValues(), date: values.date });
    setStillInTank(new Set());
    setClosedFeedingIds((previous) => new Set([...previous, ...eatenIds]));
    setObservationsSaved(false);
    rememberSystem();
    setSaved({
      observations: values.rows.length,
      eaten: eatenCount,
      inTank: shownFeedingIds.length - eatenIds.length,
    });
    existing.refresh();
    if (eatenIds.length > 0) router.refresh();
  };

  return (
    <Card className="w-full max-w-6xl">
      <CardHeader>
        <CardTitle className="text-2xl">Health observations</CardTitle>
        <CardDescription>Review every animal in a system, then save them together.</CardDescription>
      </CardHeader>
      <CardContent>
        <HydratedForm noValidate onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4 md:gap-5">
          <DateTimeFields
            idPrefix="health-observation"
            date={register("date")}
            time={register("time")}
            errors={{ date: errors.date?.message, time: errors.time?.message }}
          />

          <div className="grid gap-2">
            <Label htmlFor="health-observation-system">System</Label>
            <select
              id="health-observation-system"
              className={SELECT_CLASS}
              value={system ? String(system.id) : ""}
              onChange={(event) => onSystemChange(event.target.value)}
            >
              <option value="">Select a system…</option>
              {systems.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid gap-2">
            <Label id="health-observation-period-label">Observation period</Label>
            <div
              role="group"
              aria-labelledby="health-observation-period-label"
              aria-describedby={errors.observationPeriod ? "health-observation-period-error" : undefined}
              className="flex gap-2 sm:max-w-xs"
            >
              {CHECK_TYPES.map((period) => (
                <Button
                  key={period}
                  type="button"
                  variant={observationPeriod === period ? "default" : "outline"}
                  aria-pressed={observationPeriod === period}
                  className="flex-1"
                  onClick={() => setValue("observationPeriod", period, { shouldValidate: true })}
                >
                  {period}
                </Button>
              ))}
            </div>
            <FieldError id="health-observation-period-error" message={errors.observationPeriod?.message} />
          </div>

          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">Select a system to list its animals.</p>
          ) : (
            <section aria-labelledby="health-observation-roster-label" className="grid gap-3">
              <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                <div className="grid gap-1">
                  <h3 id="health-observation-roster-label" className="text-base font-semibold">
                    {plural(rows.length, "animal")} in {system?.name}
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    Severity {SEVERITY_MIN} = healthy, {SEVERITY_MAX} = dead.
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
                    {reviewedCount} of {rows.length} reviewed
                  </p>
                  {canMarkHealthy && (
                    <Button type="button" variant="outline" size="sm" onClick={markRemainingHealthy}>
                      Mark remaining healthy
                    </Button>
                  )}
                </div>
              </div>

              {openFeedingLoadError && (
                <p className="text-sm text-red-500" role="alert">
                  Food still in tank could not be loaded, so earlier feedings are not listed.{" "}
                  {openFeedingLoadError}
                </p>
              )}

              <ExistingEntriesNotice
                matches={existingMatches}
                failed={existing.failed}
                date={existing.date}
                subject={`${recordedCount} of ${rows.length} animals in this system (${observationPeriod})`}
              />

              <div className="health-roster rounded-md border">
                <div
                  aria-hidden="true"
                  className="health-roster__header gap-x-4 border-b bg-muted/50 px-4 py-2 text-sm font-medium"
                >
                  <span>Animal</span>
                  <span>Severity</span>
                  <span>Issues</span>
                  <span className="health-roster__header-notes">Notes</span>
                </div>
                <ul className="divide-y">
                  {rows.map((row, index) => {
                    const animal = animalById.get(row.animalId);
                    if (!animal) return null;
                    const id = `health-observation-${animal.id}`;
                    const rowErrors = errors.rows?.[index];
                    const mark = recordedMark(matchingEntries(existingMatches, { animalId: animal.id }));
                    const food = foodFor(row.animalId);
                    return (
                      <li
                        key={row.animalId}
                        className={`health-roster__row grid gap-x-4 gap-y-3 px-3 py-4 sm:px-4 ${
                          row.severity ? "" : "border-l-2 border-l-amber-500 pl-2.5 sm:pl-3.5"
                        }`}
                      >
                        <div className="health-roster__lead">
                          <div className="grid min-w-0 content-start gap-0.5">
                            <p id={`${id}-name`} className="font-medium">{animalOptionLabel(animal)}</p>
                            <p className="text-sm text-muted-foreground">
                              {tankById.get(row.tankId)?.name}
                            </p>
                            {mark && <p className="text-xs text-muted-foreground">{mark}</p>}
                            {!row.severity && (
                              <p className="text-xs font-medium text-amber-700 dark:text-amber-400">Unreviewed</p>
                            )}
                          </div>

                          <div
                            role="radiogroup"
                            aria-labelledby={`${id}-name ${id}-severity-label`}
                            aria-describedby={rowErrors?.severity ? `${id}-severity-error` : undefined}
                            aria-invalid={Boolean(rowErrors?.severity)}
                            className="grid content-start gap-1 sm:shrink-0"
                          >
                            <span id={`${id}-severity-label`} className="sr-only">Severity</span>
                            <div className="flex w-full divide-x divide-input rounded-md border border-input shadow-sm sm:w-fit">
                              {SEVERITIES.map((severity) => (
                                <label key={severity} className="flex-1 cursor-pointer first:rounded-l-md last:rounded-r-md sm:flex-none">
                                  <input
                                    type="radio"
                                    value={severity}
                                    className="peer sr-only"
                                    {...register(`rows.${index}.severity`)}
                                  />
                                  <span className="flex h-11 w-full items-center justify-center rounded-[inherit] text-sm font-medium transition-colors sm:w-11 peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring motion-reduce:transition-none">
                                    {severity}
                                  </span>
                                </label>
                              ))}
                            </div>
                            <FieldError id={`${id}-severity-error`} message={rowErrors?.severity?.message} />
                          </div>
                        </div>

                        <Controller
                          control={control}
                          name={`rows.${index}.issues`}
                          render={({ field }) => {
                            const issues = field.value ?? [];
                            return (
                              <div className="grid content-start gap-3">
                                <div
                                  role="group"
                                  aria-labelledby={`${id}-name ${id}-issues-label`}
                                  className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-x-4 gap-y-2"
                                >
                                  <span id={`${id}-issues-label`} className="sr-only">Issues</span>
                                  {HEALTH_ISSUE_TYPES.map((issue) => {
                                    const issueId = `${id}-issue-${issue.replace(/_/g, "-")}`;
                                    return (
                                      <div key={issue} className="flex min-h-6 items-center gap-2">
                                        <Checkbox
                                          id={issueId}
                                          checked={issues.includes(issue)}
                                          onCheckedChange={(checked) => {
                                            field.onChange(
                                              checked === true
                                                ? [...issues, issue]
                                                : issues.filter((value) => value !== issue),
                                            );
                                            if (issue === "spine_drop" && checked !== true) {
                                              setValue(`rows.${index}.spineCount`, "");
                                              clearErrors(`rows.${index}.spineCount`);
                                            }
                                            if (issue === "arm_curling" && checked !== true) {
                                              setValue(`rows.${index}.armCurlingPercent`, "");
                                              clearErrors(`rows.${index}.armCurlingPercent`);
                                            }
                                          }}
                                        />
                                        <Label htmlFor={issueId} className="whitespace-nowrap font-normal">
                                          {HEALTH_ISSUE_LABELS[issue]}
                                        </Label>
                                      </div>
                                    );
                                  })}
                                </div>

                                {(issues.includes("spine_drop") || issues.includes("arm_curling")) && (
                                  <div className="flex flex-wrap gap-3">
                                    {issues.includes("spine_drop") && (
                                      <div className="grid w-32 gap-1.5">
                                        <Label htmlFor={`${id}-spine-count`}>Spines found</Label>
                                        <Input
                                          id={`${id}-spine-count`}
                                          type="number"
                                          inputMode="numeric"
                                          min={1}
                                          step={1}
                                          placeholder="Unknown"
                                          aria-invalid={Boolean(rowErrors?.spineCount)}
                                          aria-describedby={rowErrors?.spineCount ? `${id}-spine-count-error` : undefined}
                                          {...register(`rows.${index}.spineCount`)}
                                        />
                                        <FieldError id={`${id}-spine-count-error`} message={rowErrors?.spineCount?.message} />
                                      </div>
                                    )}
                                    {issues.includes("arm_curling") && (
                                      <div className="grid w-40 gap-1.5">
                                        <Label htmlFor={`${id}-arm-curling-percent`}>
                                          Arms curling <span aria-hidden="true">*</span>
                                        </Label>
                                        <select
                                          id={`${id}-arm-curling-percent`}
                                          className={SELECT_CLASS}
                                          aria-required="true"
                                          aria-invalid={Boolean(rowErrors?.armCurlingPercent)}
                                          aria-describedby={rowErrors?.armCurlingPercent ? `${id}-arm-curling-percent-error` : undefined}
                                          {...register(`rows.${index}.armCurlingPercent`)}
                                        >
                                          <option value="">Select…</option>
                                          {ARM_CURLING_PERCENTAGES.map((percentage) => (
                                            <option key={percentage} value={percentage}>
                                              {percentage}%
                                            </option>
                                          ))}
                                        </select>
                                        <FieldError
                                          id={`${id}-arm-curling-percent-error`}
                                          message={rowErrors?.armCurlingPercent?.message}
                                        />
                                      </div>
                                    )}
                                  </div>
                                )}

                                {food.length > 0 && (
                                  <div
                                    role="group"
                                    aria-labelledby={`${id}-name ${id}-food-label`}
                                    aria-describedby={`${id}-food-hint`}
                                    className="grid gap-2"
                                  >
                                    <div className="grid gap-0.5">
                                      <p id={`${id}-food-label`} className="text-sm font-medium">Food still in tank</p>
                                      <p id={`${id}-food-hint`} className="text-xs text-muted-foreground">
                                        Leave unchecked if eaten.
                                      </p>
                                    </div>
                                    {food.map((feeding) => {
                                      const foodId = `${id}-food-${feeding.id}`;
                                      return (
                                        <div key={feeding.id} className="flex items-start gap-2">
                                          <Checkbox
                                            id={foodId}
                                            className="mt-0.5"
                                            checked={stillInTank.has(feeding.id)}
                                            onCheckedChange={(checked) =>
                                              setStillInTank((previous) => {
                                                const next = new Set(previous);
                                                if (checked === true) next.add(feeding.id);
                                                else next.delete(feeding.id);
                                                return next;
                                              })
                                            }
                                          />
                                          <Label htmlFor={foodId} className="grid gap-0.5 font-normal">
                                            <span>{openFeedingLabel(feeding)}</span>
                                            <span className="text-xs text-muted-foreground">
                                              Fed {formatPacificDateTime(feeding.fedAt)}
                                            </span>
                                          </Label>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          }}
                        />

                        <div className="health-roster__notes grid content-start gap-1.5">
                          <Label htmlFor={`${id}-notes`} className="health-roster__notes-label">Notes</Label>
                          <Input
                            id={`${id}-notes`}
                            placeholder="Add a note…"
                            aria-invalid={Boolean(rowErrors?.notes)}
                            aria-describedby={rowErrors?.notes ? `${id}-notes-error` : undefined}
                            {...register(`rows.${index}.notes`)}
                          />
                          <FieldError id={`${id}-notes-error`} message={rowErrors?.notes?.message} />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>
          )}

          <p className="text-sm text-muted-foreground">
            Photo uploads are temporarily unavailable.
          </p>

          <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div className="md:w-56">
              <InitialsField
                idPrefix="health-observation"
                registration={register("recorderInitials")}
                error={errors.recorderInitials?.message}
              />
            </div>
            <div className="flex flex-col gap-2 md:items-end">
              <FieldError message={serverError ?? errors.rows?.root?.message ?? errors.rows?.message} />
              {saved && (
                <p className="text-sm text-emerald-700 dark:text-emerald-400" role="status" aria-live="polite">
                  Saved {plural(saved.observations, "health observation")}.
                </p>
              )}
              {saved && saved.eaten + saved.inTank > 0 && (
                <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
                  Food: {saved.eaten} eaten, {saved.inTank} still in tank.
                </p>
              )}
              {remainingCount > 0 && (
                <p id="health-observation-save-hint" className="text-sm text-muted-foreground">
                  Review {plural(remainingCount, "more animal")} to save.
                </p>
              )}
              <Button
                type="submit"
                disabled={isSubmitting || rows.length === 0 || remainingCount > 0}
                aria-describedby={remainingCount > 0 ? "health-observation-save-hint" : undefined}
              >
                {isSubmitting
                  ? "Saving…"
                  : observationsSaved
                    ? "Retry food check"
                    : rows.length === 0
                    ? "Save observations"
                    : `Save ${plural(rows.length, "observation")}`}
              </Button>
            </div>
          </div>
        </HydratedForm>
      </CardContent>
    </Card>
  );
}
