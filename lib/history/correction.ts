import { z } from "zod";

import {
  ARM_CURLING_PERCENTAGES,
  CHECK_TYPES,
  CONSUMPTION_STATUSES,
  HEALTH_ISSUE_TYPES,
  MAINTENANCE_TASK_TYPES,
  PH_SOURCES,
  WATER_QUALITY_PARAMS,
} from "@/lib/config/reference-data";
import { catalogNameKey } from "@/lib/daily-operations/quick-pick-catalogs";
import { DATASET_TABLES, type HistoryDataset } from "@/lib/history/datasets";
import { parsePacificInstant } from "@/lib/pacific-date-time";
import { nullIfBlank } from "@/lib/utils";

type CorrectionValue = string | number | boolean | string[] | null;
type TableCorrection = {
  kind: "table";
  table: string;
  values: Record<string, CorrectionValue>;
};
type StarTreatmentCorrection = {
  kind: "star-treatment";
  values: {
    treatment_type: string;
    amount: number | null;
    unit: string | null;
    concentration: number | null;
    concentration_unit: string | null;
    notes: string | null;
    administered_at: string | null;
  };
};

type HistoryCorrection = TableCorrection | StarTreatmentCorrection;
export type HistoryCorrectionResult =
  | { ok: true; correction: HistoryCorrection }
  | { ok: false; message: string };

const notes = z.string().max(2000, "Keep notes under 2000 characters");
const optionalFiniteNumber = z.string().trim()
  .refine((value) => value === "" || Number.isFinite(Number(value)), "Enter a valid number")
  .transform((value) => value === "" ? null : Number(value));
const optionalPositiveNumber = z.string().trim()
  .refine((value) => value === "" || (Number.isFinite(Number(value)) && Number(value) > 0), "Enter a positive number")
  .transform((value) => value === "" ? null : Number(value));
const optionalPositiveInteger = z.string().trim()
  .refine((value) => value === "" || (/^\d+$/.test(value) && Number(value) > 0), "Enter a whole number of 1 or more")
  .transform((value) => value === "" ? null : Number(value));

const schemas = {
  daily_check: z.object({
    water_running: z.boolean(),
    sump_level_checked: z.enum(["true", "false", ""]).optional(),
    temperature: optionalFiniteNumber,
    notes,
  }),
  feeding: z.object({
    food_catalog_id: z.string().regex(/^[1-9]\d*$/, "Select a food"),
    amount_value: optionalPositiveNumber,
    consumption_status: z.enum([...CONSUMPTION_STATUSES, ""]),
    notes,
  }),
  water_quality: z.object({
    ph_source: z.enum([...PH_SOURCES, ""]),
    notes,
    event_date: z.string().optional(),
    event_time: z.string().optional(),
  }).catchall(optionalFiniteNumber),
  chemical_addition: z.object({
    chemical_name: z.string().trim().min(1, "Enter a chemical name").max(200, "Keep the chemical name under 200 characters"),
    amount: z.string().trim().refine((value) => Number.isFinite(Number(value)) && Number(value) > 0, "Enter a positive amount").transform(Number),
    unit: z.string().trim().min(1, "Enter a unit").max(50, "Keep the unit under 50 characters"),
    reason: notes,
  }),
  health_observation: z.object({
    observation_period: z.enum([...CHECK_TYPES, ""]).optional(),
    severity: z.string().regex(/^[1-5]$/, "Enter a whole number from 1 to 5").transform(Number),
    issues: z.array(z.enum(HEALTH_ISSUE_TYPES)),
    spine_count: optionalPositiveInteger,
    arm_curling_percent: z.string().trim().optional()
      .refine(
        (value) => value === undefined || value === "" || ARM_CURLING_PERCENTAGES.some((percentage) => String(percentage) === value),
        "Choose one of the listed percentages",
      )
      .transform((value) => value ? Number(value) : null),
    notes,
  }),
  maintenance: z.object({
    task_type: z.enum(MAINTENANCE_TASK_TYPES),
    notes,
  }),
  star_treatment: z.object({
    treatment_type: z.string().trim().min(1, "Enter a treatment name").max(100, "Keep the treatment name under 100 characters"),
    amount: optionalPositiveNumber,
    unit: z.string().trim().max(50, "Keep the unit under 50 characters"),
    concentration: optionalPositiveNumber,
    concentration_unit: z.string().trim().max(50, "Keep the concentration unit under 50 characters"),
    notes: z.string().max(5000, "Keep notes under 5000 characters"),
  }).superRefine((value, context) => {
    if (catalogNameKey(value.treatment_type) !== "reefdip" && value.amount === null && value.concentration === null) {
      context.addIssue({ code: "custom", path: ["amount"], message: "Amount or concentration is required unless the treatment is Reef Dip." });
    }
    if (value.amount !== null && !value.unit) {
      context.addIssue({ code: "custom", path: ["unit"], message: "Enter an amount unit." });
    }
    if (value.concentration !== null && !value.concentration_unit) {
      context.addIssue({ code: "custom", path: ["concentration_unit"], message: "Enter a concentration unit." });
    }
  }),
};

export const EVENT_TIME_COLUMNS: Record<HistoryDataset, string> = {
  daily_check: "checked_at",
  feeding: "fed_at",
  water_quality: "tested_at",
  chemical_addition: "added_at",
  health_observation: "observed_at",
  maintenance: "performed_at",
  star_treatment: "administered_at",
};

// Returns the corrected event instant, or null when the Pacific date/time is unchanged.
function eventTimeChange(
  draft: Record<string, unknown>,
  changedFields: ReadonlySet<string>,
  current: unknown,
): { iso: string | null } | { error: string } {
  if (!changedFields.has("event_date") && !changedFields.has("event_time")) return { iso: null };
  const date = typeof draft.event_date === "string" ? draft.event_date : "";
  const time = typeof draft.event_time === "string" ? draft.event_time : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    return { error: "Enter the event date and time." };
  }
  const instant = parsePacificInstant(date, time);
  if (instant.error !== undefined) return { error: instant.error };
  const previous = typeof current === "string" ? new Date(current).getTime() : NaN;
  return { iso: new Date(instant.iso).getTime() === previous ? null : instant.iso };
}

function firstIssue(error: z.ZodError) {
  return error.issues[0]?.message ?? "Check the entered values.";
}

function valueFor(value: string | number | boolean | string[] | null): CorrectionValue {
  return typeof value === "string" ? nullIfBlank(value) : value;
}

function setChanged(
  values: Record<string, CorrectionValue>,
  changedFields: ReadonlySet<string>,
  current: Record<string, unknown>,
  draftKey: string,
  databaseKey: string,
  value: string | number | boolean | string[] | null,
) {
  if (!changedFields.has(draftKey)) return;
  const next = valueFor(value);
  const previous = current[databaseKey];
  const same = Array.isArray(next) && Array.isArray(previous)
    ? next.length === previous.length && next.every((item) => previous.includes(item))
    : next === null
      ? previous === null || previous === undefined
      : typeof next === "number"
        ? previous !== null && previous !== undefined && Number(previous) === next
        : next === previous;
  if (!same) values[databaseKey] = next;
}

export function prepareHistoryCorrection(
  dataset: HistoryDataset,
  draft: Record<string, unknown>,
  changedFields: ReadonlySet<string>,
  current: Record<string, unknown>,
  checkedAt: string,
): HistoryCorrectionResult {
  if (changedFields.size === 0) {
    return { ok: false, message: "No changes to save." };
  }
  const eventColumn = EVENT_TIME_COLUMNS[dataset];
  const eventTime = eventTimeChange(draft, changedFields, current[eventColumn]);
  if ("error" in eventTime) return { ok: false, message: eventTime.error };
  const tableCorrection = (values: Record<string, CorrectionValue>): HistoryCorrectionResult => {
    if (eventTime.iso) values[eventColumn] = eventTime.iso;
    if (Object.keys(values).length === 0) return { ok: false, message: "No changes to save." };
    return { ok: true, correction: { kind: "table", table: DATASET_TABLES[dataset], values } };
  };

  if (dataset === "daily_check") {
    const parsed = schemas.daily_check.safeParse(draft);
    if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) };
    const values: Record<string, CorrectionValue> = {};
    setChanged(values, changedFields, current, "water_running", "water_running", parsed.data.water_running);
    if (parsed.data.sump_level_checked !== undefined) {
      const sumpLevelChecked = parsed.data.sump_level_checked;
      setChanged(values, changedFields, current, "sump_level_checked", "sump_level_checked",
        sumpLevelChecked === "" ? null : sumpLevelChecked === "true");
    }
    setChanged(values, changedFields, current, "temperature", "temperature", parsed.data.temperature);
    setChanged(values, changedFields, current, "notes", "notes", parsed.data.notes);
    if (typeof values.temperature === "number" && (values.temperature < 0 || values.temperature > 50)) {
      return { ok: false, message: "Enter a temperature between 0 and 50 °C" };
    }
    return tableCorrection(values);
  }

  if (dataset === "feeding") {
    const parsed = schemas.feeding.safeParse(draft);
    if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) };
    const values: Record<string, CorrectionValue> = {};
    setChanged(values, changedFields, current, "food_catalog_id", "food_catalog_id", Number(parsed.data.food_catalog_id));
    setChanged(values, changedFields, current, "amount_value", "amount_value", parsed.data.amount_value);
    setChanged(values, changedFields, current, "notes", "notes", parsed.data.notes);
    if (changedFields.has("consumption_status")) {
      const status = parsed.data.consumption_status || null;
      const previousStatus = current.consumption_status ?? null;
      if (status !== previousStatus) {
        values.consumption_status = status;
        if (status === null) {
          values.consumption_checked_at = null;
          if (current.consumption_recorder_initials) values.consumption_recorder_initials = null;
        }
        else if (previousStatus === null) values.consumption_checked_at = checkedAt;
      }
    }
    return tableCorrection(values);
  }

  if (dataset === "water_quality") {
    const parsed = schemas.water_quality.safeParse(draft);
    if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) };
    const values: Record<string, CorrectionValue> = {};
    setChanged(values, changedFields, current, "ph_source", "ph_source", parsed.data.ph_source || null);
    for (const parameter of WATER_QUALITY_PARAMS) {
      const key = parameter.key;
      const reading = parsed.data[key];
      if (reading !== undefined) setChanged(values, changedFields, current, key, key, reading);
    }
    setChanged(values, changedFields, current, "notes", "notes", parsed.data.notes);
    return tableCorrection(values);
  }

  if (dataset === "chemical_addition") {
    const parsed = schemas.chemical_addition.safeParse(draft);
    if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) };
    const values: Record<string, CorrectionValue> = {};
    setChanged(values, changedFields, current, "chemical_name", "chemical_name", parsed.data.chemical_name);
    setChanged(values, changedFields, current, "amount", "amount", parsed.data.amount);
    setChanged(values, changedFields, current, "unit", "unit", parsed.data.unit);
    setChanged(values, changedFields, current, "reason", "reason", parsed.data.reason);
    return tableCorrection(values);
  }

  if (dataset === "health_observation") {
    const parsed = schemas.health_observation.safeParse(draft);
    if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) };
    const hasArmCurling = parsed.data.issues.includes("arm_curling");
    const values: Record<string, CorrectionValue> = {};
    if (parsed.data.observation_period !== undefined) {
      setChanged(values, changedFields, current, "observation_period", "observation_period", parsed.data.observation_period || null);
    }
    setChanged(values, changedFields, current, "severity", "severity", parsed.data.severity);
    setChanged(values, changedFields, current, "issues", "issues", parsed.data.issues);
    if (changedFields.has("issues") && !parsed.data.issues.includes("spine_drop")) {
      setChanged(values, new Set(["spine_count"]), current, "spine_count", "spine_count", null);
    } else {
      setChanged(values, changedFields, current, "spine_count", "spine_count", parsed.data.spine_count);
    }
    if (changedFields.has("issues") && !hasArmCurling) {
      setChanged(values, new Set(["arm_curling_percent"]), current, "arm_curling_percent", "arm_curling_percent", null);
    } else {
      setChanged(values, changedFields, current, "arm_curling_percent", "arm_curling_percent", parsed.data.arm_curling_percent);
    }
    setChanged(values, changedFields, current, "notes", "notes", parsed.data.notes);
    return tableCorrection(values);
  }

  if (dataset === "maintenance") {
    const parsed = schemas.maintenance.safeParse(draft);
    if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) };
    const values: Record<string, CorrectionValue> = {};
    setChanged(values, changedFields, current, "task_type", "task_type", parsed.data.task_type);
    setChanged(values, changedFields, current, "notes", "notes", parsed.data.notes);
    return tableCorrection(values);
  }

  const parsed = schemas.star_treatment.safeParse(draft);
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) };
  const starValues = {
    treatment_type: parsed.data.treatment_type,
    amount: parsed.data.amount,
    unit: parsed.data.amount === null ? null : nullIfBlank(parsed.data.unit),
    concentration: parsed.data.concentration,
    concentration_unit: parsed.data.concentration === null ? null : nullIfBlank(parsed.data.concentration_unit),
    notes: nullIfBlank(parsed.data.notes),
  };
  if (!eventTime.iso && Object.keys(starValues).every((key) => {
    const previous = current[key];
    const next = starValues[key as keyof typeof starValues];
    return next === null ? previous === null || previous === undefined : next === previous || (
      typeof next === "number" && previous !== null && previous !== undefined && Number(previous) === next
    );
  })) return { ok: false, message: "No changes to save." };
  return {
    ok: true,
    correction: {
      kind: "star-treatment",
      values: { ...starValues, administered_at: eventTime.iso },
    },
  };
}
