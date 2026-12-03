import {
  ClipboardCheck,
  Droplets,
  FlaskConical,
  HeartPulse,
  Syringe,
  type LucideIcon,
  UtensilsCrossed,
  Wrench,
} from "lucide-react";

import { ChemicalAdditionForm } from "@/components/daily-operations/chemical-addition-form";
import { DailyCheckForm } from "@/components/daily-operations/daily-check-form";
import { FeedingLogForm } from "@/components/daily-operations/feeding-log-form";
import { HealthObservationForm } from "@/components/daily-operations/health-observation-form";
import { MaintenanceLogForm } from "@/components/daily-operations/maintenance-log-form";
import { StarTreatmentForm } from "@/components/star-treatments/star-treatment-form";
import { WaterQualityForm } from "@/components/daily-operations/water-quality-form";
import type {
  BatchScopeAnimal,
  BatchScopeSystem,
  BatchScopeTank,
} from "@/lib/daily-operations/batch-selection";
import type {
  ChemicalAdditionCatalogItem,
  FoodCatalogItem,
  StarTreatmentCatalogItem,
} from "@/lib/daily-operations/quick-pick-catalogs";
import type { WaterQualityTargetRange } from "@/lib/daily-operations/water-quality-targets";
import { CHECK_TYPES } from "@/lib/config/reference-data";

export type LogTypeId =
  | "daily-check"
  | "feeding"
  | "water-quality"
  | "chemical-addition"
  | "star-treatment"
  | "health-observation"
  | "maintenance-log";

export type LogType = {
  id: LogTypeId;
  label: string;
  icon: LucideIcon;
};

export type SharedFormData = {
  systems: { id: number; name: string; requiresTemperature: boolean }[];
  animalSystems: BatchScopeSystem[];
  animalTanks: BatchScopeTank[];
  animals: BatchScopeAnimal[];
  canManageStarTreatments: boolean;
  starSystems: BatchScopeSystem[];
  starTanks: BatchScopeTank[];
  stars: BatchScopeAnimal[];
  pendingFeedingLogs: {
    id: number;
    animalName: string;
    systemId: number;
  }[];
  pendingFeedingLoadError?: string;
  chemicalCatalog: ChemicalAdditionCatalogItem[];
  chemicalCatalogLoadError?: string;
  foodCatalog: FoodCatalogItem[];
  foodCatalogLoadError?: string;
  starTreatmentCatalog: StarTreatmentCatalogItem[];
  starTreatmentCatalogLoadError?: string;
  waterQualityTargets: WaterQualityTargetRange[];
  waterQualityTargetLoadError?: string;
  referenceDataLoadError?: string;
  starTreatmentLoadError?: string;
};

export const LOG_TYPES: LogType[] = [
  {
    id: "daily-check",
    label: "Daily check",
    icon: ClipboardCheck,
  },
  {
    id: "health-observation",
    label: "Health observation",
    icon: HeartPulse,
  },
  {
    id: "feeding",
    label: "Feeding",
    icon: UtensilsCrossed,
  },
  {
    id: "water-quality",
    label: "Water quality",
    icon: Droplets,
  },
  {
    id: "chemical-addition",
    label: "System chemical addition",
    icon: FlaskConical,
  },
  {
    id: "star-treatment",
    label: "Star treatment",
    icon: Syringe,
  },
  {
    id: "maintenance-log",
    label: "Maintenance",
    icon: Wrench,
  },
];

// Single spot mapping a log type id to its real, already-tested form component.
export function renderLogForm(
  id: LogTypeId,
  data: SharedFormData,
  selected: {
    systemId?: string;
    checkType?: (typeof CHECK_TYPES)[number];
  },
) {
  if (data.referenceDataLoadError) {
    return (
      <p className="text-sm text-red-500" role="alert">
        Form choices could not be loaded: {data.referenceDataLoadError}
      </p>
    );
  }

  switch (id) {
    case "daily-check":
      return (
        <DailyCheckForm
          systems={data.systems}
          defaultCheckType={selected.checkType}
          pendingFeedingLogs={data.pendingFeedingLogs}
          pendingFeedingLoadError={data.pendingFeedingLoadError}
        />
      );
    case "feeding":
      return (
        <FeedingLogForm
          systems={data.animalSystems}
          tanks={data.animalTanks}
          animals={data.animals}
          catalogs={data.foodCatalog}
          catalogLoadError={data.foodCatalogLoadError}
        />
      );
    case "water-quality":
      return (
        <WaterQualityForm
          systems={data.systems}
          targets={data.waterQualityTargets}
          targetLoadError={data.waterQualityTargetLoadError}
          defaultSystemId={selected.systemId}
        />
      );
    case "chemical-addition":
      return (
        <ChemicalAdditionForm
          systems={data.systems}
          catalogs={data.chemicalCatalog}
          catalogLoadError={data.chemicalCatalogLoadError}
          defaultSystemId={selected.systemId}
        />
      );
    case "star-treatment":
      if (!data.canManageStarTreatments) return null;
      if (data.starTreatmentLoadError) {
        return (
          <p className="text-sm text-red-500" role="alert">
            Star treatment choices could not be loaded: {data.starTreatmentLoadError}
          </p>
        );
      }
      return (
        <StarTreatmentForm
          systems={data.starSystems}
          tanks={data.starTanks}
          stars={data.stars}
          catalogs={data.starTreatmentCatalog}
          catalogLoadError={data.starTreatmentCatalogLoadError}
        />
      );
    case "health-observation":
      return (
        <HealthObservationForm
          systems={data.animalSystems}
          tanks={data.animalTanks}
          animals={data.animals}
        />
      );
    case "maintenance-log":
      return <MaintenanceLogForm systems={data.systems} defaultSystemId={selected.systemId} />;
  }
}
