import { z } from "zod";

import { MAINTENANCE_TASK_TYPES } from "@/lib/config/reference-data";
import { dateField, recorderInitialsField, timeField } from "@/lib/validation/common-fields";

// Validation for the maintenance log form.
export const maintenanceLogSchema = z.object({
  date: dateField,
  time: timeField,
  systemId: z
    .string()
    .min(1, "Select a system")
    .regex(/^\d+$/, "Select a system")
    .transform(Number)
    .pipe(z.number().int().positive("Select a system")),
  taskType: z.enum(MAINTENANCE_TASK_TYPES),
  notes: z.string().max(2000, "Keep the notes under 2000 characters").optional(),
  recorderInitials: recorderInitialsField,
});

export type MaintenanceLogFormInput = z.input<typeof maintenanceLogSchema>;
export type MaintenanceLogFormValues = z.output<typeof maintenanceLogSchema>;
