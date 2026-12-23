"use client";

import { HydratedForm } from "@/components/forms/hydrated-form";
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
import { FieldError } from "@/components/forms/field-error";
import { InitialsField } from "@/components/forms/initials-field";
import { Textarea } from "@/components/ui/textarea";
import {
  getPacificDateString,
  getPacificTimeString,
  parsePacificInstant,
} from "@/lib/pacific-date-time";
import { QUICK_PICK_HEADING_CLASS, SELECT_CLASS } from "@/components/forms/form-classes";
import {
  animalOptionLabel,
  useSystemScope,
} from "@/components/daily-operations/batch-scope-checklist";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ARM_CURLING_PERCENTAGES,
  HEALTH_ISSUE_LABELS,
  HEALTH_ISSUE_TYPES,
  SEVERITY_MAX,
  SEVERITY_MIN,
} from "@/lib/config/reference-data";
import type {
  BatchScopeAnimal,
  BatchScopeSystem,
  BatchScopeTank,
} from "@/lib/daily-operations/batch-selection";
import { createClient } from "@/lib/supabase/client";
import { nullIfBlank } from "@/lib/utils";
import {
  healthObservationSchema,
  type HealthObservationFormInput,
  type HealthObservationFormValues,
} from "@/lib/validation/health-observation";

export function HealthObservationForm({
  systems,
  tanks,
  animals,
}: {
  systems: BatchScopeSystem[];
  tanks: BatchScopeTank[];
  animals: BatchScopeAnimal[];
}) {
  const router = useRouter();
  const { system, replaceScopeParams, rememberSystem } = useSystemScope({
    logType: "health-observation",
    systems,
    lastSystemStorageKey: "ssl:last-health-system",
  });
  const tanksInSystem = tanks.filter((tank) => tank.systemId === system?.id);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const freshValues = (): HealthObservationFormInput => ({
    date: getPacificDateString(),
    time: getPacificTimeString(),
    animalId: "",
    tankId: "",
    severity: "",
    issues: [],
    spineCount: "",
    armCurlingPercent: "",
    notes: "",
    recorderInitials: "",
  });

  const {
    register,
    handleSubmit,
    reset,
    control,
    watch,
    setError,
    clearErrors,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<HealthObservationFormInput, unknown, HealthObservationFormValues>({
    resolver: zodResolver(healthObservationSchema),
    defaultValues: freshValues(),
  });

  const animalId = watch("animalId");
  const existing = useExistingEntries("health_observation", watch("date"),
    animalId ? { animalId: Number(animalId) } : null);
  const existingMatches = existing.rows;

  const onAnimalChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const animal = animals.find((a) => String(a.id) === e.target.value);
    setValue("tankId", animal ? String(animal.tankId) : "", {
      shouldValidate: true,
    });
  };

  const onSystemChange = (value: string) => {
    replaceScopeParams({ system: value || null });
    setValue("animalId", "");
    setValue("tankId", "");
  };

  const onSubmit = async (values: HealthObservationFormValues) => {
    setServerError(null);
    setSaved(false);
    const instant = parsePacificInstant(values.date, values.time);
    if (instant.error !== undefined) {
      setError("time", { message: instant.error });
      return;
    }

    const supabase = createClient();

    const { error } = await supabase
      .from("health_observations")
      .insert({
        observed_at: instant.iso,
        animal_id: values.animalId,
        tank_id: values.tankId,
        severity: values.severity,
        issues: values.issues,
        spine_count: values.spineCount,
        arm_curling_percent: values.armCurlingPercent,
        notes: nullIfBlank(values.notes),
        recorder_initials: nullIfBlank(values.recorderInitials),
      });
    if (error) {
      setServerError(error.message);
      return;
    }

    reset(freshValues());
    rememberSystem();
    setSaved(true);
    existing.refresh();
    router.refresh();
  };

  return (
    <Card className="w-full max-w-lg">
      <CardHeader>
        <CardTitle className="text-2xl">Health observation</CardTitle>
        <CardDescription>Log an issue observed on an animal.</CardDescription>
      </CardHeader>
      <CardContent>
        <HydratedForm noValidate onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4 md:gap-5">
          <input id="health-observation-tank" type="hidden" {...register("tankId")} />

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
            <Label htmlFor="health-observation-animal">Animal</Label>
            <select
              id="health-observation-animal"
              className={SELECT_CLASS}
              {...register("animalId", { onChange: onAnimalChange })}
            >
              <option value="">{system ? "Select an animal…" : "Select a system first"}</option>
              {tanksInSystem.map((tank) => (
                <optgroup key={tank.id} label={tank.name}>
                  {animals
                    .filter((animal) => animal.tankId === tank.id)
                    .map((animal) => (
                      <option key={animal.id} value={animal.id}>
                        {animalOptionLabel(animal)}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            <FieldError
              id="health-observation-animal-error"
              message={errors.animalId?.message ?? errors.tankId?.message}
            />
            <ExistingEntriesNotice
              matches={existingMatches}
              failed={existing.failed}
              date={existing.date}
              subject="this animal"
            />
          </div>

          <div
            role="radiogroup"
            aria-labelledby="health-observation-severity-label"
            aria-describedby={errors.severity ? "health-observation-severity-error" : undefined}
            aria-invalid={Boolean(errors.severity)}
            className="grid gap-2"
          >
            <p id="health-observation-severity-label" className={QUICK_PICK_HEADING_CLASS}>
              Severity ({SEVERITY_MIN} = healthy, {SEVERITY_MAX} = dead)
            </p>
            <div className="flex w-fit divide-x divide-input rounded-md border border-input shadow-sm">
              {Array.from({ length: SEVERITY_MAX - SEVERITY_MIN + 1 }, (_, index) => SEVERITY_MIN + index).map((severity) => (
                <label key={severity} className="cursor-pointer first:rounded-l-md last:rounded-r-md">
                  <input
                    type="radio"
                    value={severity}
                    className="peer sr-only"
                    aria-describedby={errors.severity ? "health-observation-severity-error" : undefined}
                    {...register("severity")}
                  />
                  <span className="flex h-11 w-11 items-center justify-center rounded-[inherit] text-sm font-medium transition-colors peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring motion-reduce:transition-none">
                    {severity}
                  </span>
                </label>
              ))}
            </div>
            <FieldError
              id="health-observation-severity-error"
              message={errors.severity?.message}
            />
          </div>

          <div className="grid gap-2">
            <Label>Issues</Label>
            <Controller
              control={control}
              name="issues"
              render={({ field }) => (
                <div className="flex flex-col gap-2">
                  {HEALTH_ISSUE_TYPES.map((issue) => (
                    <div key={issue} className="grid gap-2">
                      <div className="flex items-center gap-2">
                        <Checkbox
                          id={`health-observation-issue-${issue.replace(/_/g, "-")}`}
                          checked={field.value?.includes(issue) ?? false}
                          onCheckedChange={(checked) => {
                            const current = field.value ?? [];
                            field.onChange(
                              checked === true
                                ? [...current, issue]
                                : current.filter((i) => i !== issue),
                            );
                            if (issue === "spine_drop" && checked !== true) {
                              setValue("spineCount", "");
                              clearErrors("spineCount");
                            }
                            if (issue === "arm_curling" && checked !== true) {
                              setValue("armCurlingPercent", "");
                              clearErrors("armCurlingPercent");
                            }
                          }}
                        />
                        <Label htmlFor={`health-observation-issue-${issue.replace(/_/g, "-")}`}>
                          {HEALTH_ISSUE_LABELS[issue]}
                        </Label>
                      </div>
                      {issue === "spine_drop" && field.value?.includes(issue) && (
                        <div className="ml-6 grid gap-2">
                          <Label htmlFor="health-observation-spine-count">Spines found</Label>
                          <Input
                            id="health-observation-spine-count"
                            type="number"
                            inputMode="numeric"
                            min={1}
                            step={1}
                            className="sm:max-w-40"
                            aria-invalid={Boolean(errors.spineCount)}
                            aria-describedby={
                              errors.spineCount
                                ? "health-observation-spine-count-hint health-observation-spine-count-error"
                                : "health-observation-spine-count-hint"
                            }
                            {...register("spineCount")}
                          />
                          <p id="health-observation-spine-count-hint" className="text-sm text-muted-foreground">
                            Leave blank if unknown.
                          </p>
                          <FieldError
                            id="health-observation-spine-count-error"
                            message={errors.spineCount?.message}
                          />
                        </div>
                      )}
                      {issue === "arm_curling" && field.value?.includes(issue) && (
                        <div
                          role="radiogroup"
                          aria-labelledby="health-observation-arm-curling-percent-label"
                          aria-describedby={errors.armCurlingPercent ? "health-observation-arm-curling-percent-error" : undefined}
                          aria-invalid={Boolean(errors.armCurlingPercent)}
                          aria-required="true"
                          className="ml-6 grid gap-2"
                        >
                          <p id="health-observation-arm-curling-percent-label" className={QUICK_PICK_HEADING_CLASS}>
                            Percentage of arms curling <span aria-hidden="true">*</span>
                          </p>
                          <div className="flex w-fit divide-x divide-input rounded-md border border-input shadow-sm">
                            {ARM_CURLING_PERCENTAGES.map((percentage) => (
                              <label key={percentage} className="cursor-pointer first:rounded-l-md last:rounded-r-md">
                                <input
                                  type="radio"
                                  value={percentage}
                                  className="peer sr-only"
                                  aria-describedby={errors.armCurlingPercent ? "health-observation-arm-curling-percent-error" : undefined}
                                  {...register("armCurlingPercent")}
                                />
                                <span className="flex h-11 min-w-11 items-center justify-center rounded-[inherit] px-2 text-sm font-medium transition-colors peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring motion-reduce:transition-none">
                                  {percentage}%
                                </span>
                              </label>
                            ))}
                          </div>
                          <FieldError
                            id="health-observation-arm-curling-percent-error"
                            message={errors.armCurlingPercent?.message}
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            />
          </div>

          <p className="text-sm text-muted-foreground">
            Photo uploads are temporarily unavailable.
          </p>

          <div className="grid gap-2">
            <Label htmlFor="health-observation-notes">Notes</Label>
            <Textarea
              id="health-observation-notes"
              rows={3}
              {...register("notes")}
            />
            <FieldError
              id="health-observation-notes-error"
              message={errors.notes?.message}
            />
          </div>

          <InitialsField
            idPrefix="health-observation"
            registration={register("recorderInitials")}
            error={errors.recorderInitials?.message}
          />

          <FieldError message={serverError ?? undefined} />
          {saved && (
            <p className="text-sm text-emerald-700 dark:text-emerald-400" role="status" aria-live="polite">
              Health observation saved.
            </p>
          )}

          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? "Saving…" : "Save observation"}
          </Button>
        </HydratedForm>
      </CardContent>
    </Card>
  );
}
