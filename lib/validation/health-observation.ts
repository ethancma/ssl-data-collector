import { z } from "zod";

import {
  ARM_CURLING_PERCENTAGES,
  CHECK_TYPES,
  HEALTH_ISSUE_TYPES,
  SEVERITY_MAX,
  SEVERITY_MIN,
} from "@/lib/config/reference-data";
import { dateField, idField, recorderInitialsField, timeField } from "@/lib/validation/common-fields";

const severityMessage = `Enter a whole number from ${SEVERITY_MIN} to ${SEVERITY_MAX}`;

// Severity starts blank and must be entered on every row, so every animal is reviewed.
// Spines found applies only to Spine drop; blank means not counted and saves null.
export const healthObservationRowSchema = z.object({
  animalId: idField("Select an animal"),
  tankId: idField("Select an animal"),
  severity: z
    .string()
    .trim()
    .min(1, "Choose a severity")
    .regex(/^\d+$/, severityMessage)
    .transform(Number)
    .pipe(z.number().int().min(SEVERITY_MIN, severityMessage).max(SEVERITY_MAX, severityMessage)),
  issues: z.array(z.enum(HEALTH_ISSUE_TYPES)).default([]),
  spineCount: z.string().trim().optional(),
  armCurlingPercent: z.string().trim().optional(),
  notes: z.string().max(2000, "Keep notes under 2000 characters").optional(),
}).superRefine((values, ctx) => {
  if (
    values.issues.includes("spine_drop")
    && values.spineCount
    && (!/^\d+$/.test(values.spineCount) || Number(values.spineCount) < 1)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["spineCount"],
      message: "Enter a whole number of 1 or more, or leave blank",
    });
  }
  if (!values.issues.includes("arm_curling")) return;
  if (!values.armCurlingPercent) {
    ctx.addIssue({
      code: "custom",
      path: ["armCurlingPercent"],
      message: "Select the percentage of arms curling",
    });
  } else if (!ARM_CURLING_PERCENTAGES.some((percentage) => String(percentage) === values.armCurlingPercent)) {
    ctx.addIssue({
      code: "custom",
      path: ["armCurlingPercent"],
      message: "Choose one of the listed percentages",
    });
  }
}).transform(({ spineCount, armCurlingPercent, ...values }) => ({
  ...values,
  spineCount: values.issues.includes("spine_drop") && spineCount ? Number(spineCount) : null,
  armCurlingPercent: values.issues.includes("arm_curling") && armCurlingPercent
    ? Number(armCurlingPercent)
    : null,
}));

export const healthObservationSchema = z.object({
  date: dateField,
  time: timeField,
  observationPeriod: z.enum(CHECK_TYPES, { error: "Choose AM or PM" }),
  recorderInitials: recorderInitialsField,
  rows: z.array(healthObservationRowSchema).min(1, "Select a system with animals"),
});

export type HealthObservationRowInput = z.input<typeof healthObservationRowSchema>;
export type HealthObservationFormInput = z.input<typeof healthObservationSchema>;
export type HealthObservationFormValues = z.output<typeof healthObservationSchema>;
