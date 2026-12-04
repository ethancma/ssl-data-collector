// Shared enums mirroring the Postgres enums in docs/platform-architecture.md §4.
// Keep this file as the single source of truth for dropdown options and future
// zod/DB-check-constraint validation, so the app and schema never drift apart.

export const CONSUMPTION_STATUSES = ["full", "partial", "none", "unknown"] as const;

export const HEALTH_ISSUE_TYPES = [
  "arm_drop",
  "spine_drop",
  "lesion",
  "arm_curling",
  "flattening",
  "balding",
  "other",
] as const;
export type HealthIssueType = (typeof HEALTH_ISSUE_TYPES)[number];

export const HEALTH_ISSUE_LABELS: Record<HealthIssueType, string> = {
  arm_drop: "Arm drop",
  spine_drop: "Spine drop",
  lesion: "Lesion",
  arm_curling: "Arm curling",
  flattening: "Flattening",
  balding: "Balding",
  other: "Other",
};

export const ARM_CURLING_PERCENTAGES = [10, 25, 50, 75, 100] as const;

// Whole-number health score: 1 = healthy, 5 = dead. A star with no observation is a 1.
export const SEVERITY_MIN = 1;
export const SEVERITY_MAX = 5;
// Dashboard thresholds: 2 = watch, 3 and above = attention.
const SEVERITY_WATCH = 2;
const SEVERITY_ATTENTION = 3;
export type SeverityStatus = "ok" | "watch" | "attention";
export function severityStatus(score: number): SeverityStatus {
  if (score >= SEVERITY_ATTENTION) return "attention";
  return score >= SEVERITY_WATCH ? "watch" : "ok";
}
export const SEVERITY_BADGE_VARIANT = {
  ok: "secondary",
  watch: "default",
  attention: "destructive",
} as const satisfies Record<SeverityStatus, string>;

export const CHECK_TYPES = ["AM", "PM"] as const;

export const MAINTENANCE_TASK_TYPES = ["filter_change", "sump_flush", "other"] as const;
export type MaintenanceTaskType = (typeof MAINTENANCE_TASK_TYPES)[number];

export const MAINTENANCE_TASK_LABELS: Record<MaintenanceTaskType, string> = {
  filter_change: "Filter change",
  sump_flush: "Sump flush",
  other: "Other",
};

export const PH_SOURCES = ["manual", "apex_probe"] as const;

// Suggested unit dropdown options; forms also offer "Other" free text, so the DB accepts any unit.
export const MEASUREMENT_UNITS = ["mL", "L", "g", "mg", "ppm"] as const;

export const FOOD_UNITS = ["pieces", "mL", "L"] as const;

export const PROFILE_ROLES = ["admin", "technician", "volunteer", "viewer"] as const;
export type ProfileRole = (typeof PROFILE_ROLES)[number];

export type ProfileStatus = "pending" | "active" | "denied";

// Weekly water-quality parameters. Mutable targets live in
// core.water_quality_target_ranges; fixed units, labels, and chart colors live here.
// Adding a new test
// (once its DB column exists) is a one-line addition to this array — every
// consumer (validation, form, charts, types, data fetch) derives from it.
export type WaterQualityParamConfig = {
  key: string;
  label: string;
  unit: string | null;
  color: string;
};

export const WATER_QUALITY_PARAMS = [
  { key: "ph", label: "pH", unit: null, color: "#6366f1" },
  { key: "magnesium", label: "Magnesium", unit: "ppm", color: "#f59e0b" },
  { key: "ammonia", label: "Ammonia", unit: "ppm", color: "#ef4444" },
  { key: "alkalinity", label: "Alkalinity", unit: "dKH", color: "#10b981" },
  { key: "calcium", label: "Calcium", unit: "ppm", color: "#3b82f6" },
  { key: "phosphate", label: "Phosphate", unit: "ppm", color: "#a855f7" },
  { key: "salinity", label: "Salinity", unit: "ppt", color: "#14b8a6" },
  { key: "nitrate", label: "Nitrate", unit: "ppm", color: "#f97316" },
  { key: "nitrite", label: "Nitrite", unit: "ppb", color: "#84cc16" },
] as const satisfies readonly WaterQualityParamConfig[];

export type WaterQualityParameter = (typeof WATER_QUALITY_PARAMS)[number]["key"];
export const WATER_QUALITY_PARAMETERS = WATER_QUALITY_PARAMS.map(
  (p) => p.key,
) as WaterQualityParameter[];
