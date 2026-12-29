import type {
  BatchScopeSystem,
  BatchScopeTank,
} from "@/lib/daily-operations/batch-selection";
import type { SharedFormData } from "@/components/daily-operations/log-types";
import type { OpenFeeding } from "@/lib/daily-operations/open-feedings";
import type {
  ChemicalAdditionCatalogItem,
  FoodCatalogItem,
  StarTreatmentCatalogItem,
} from "@/lib/daily-operations/quick-pick-catalogs";
import type { WaterQualityTargetRange } from "@/lib/daily-operations/water-quality-targets";
import {
  WATER_QUALITY_PARAMETERS,
  type WaterQualityParameter,
} from "@/lib/config/reference-data";

export type DailyOperationsAnimalRow = {
  id: number;
  name: string;
  tank_id: number;
  species_id: number;
  tracking_type: string;
};

export type DailyOperationsSourceData = {
  systems: { id: number; name: string; requires_temperature: boolean }[];
  tanks: {
    id: number;
    name: string;
    system_id: number;
    shelf_position: string | null;
    size_liters: number | string | null;
  }[];
  animals: DailyOperationsAnimalRow[];
  waterQualityTargets: {
    id: number;
    system_id: number;
    parameter_key: string;
    min_value: number | string | null;
    max_value: number | string | null;
  }[];
  chemicalCatalog: { id: number; name: string; default_unit: string }[];
  foodCatalog: { id: number; name: string; default_unit: string }[];
  starTreatmentCatalog: {
    id: number;
    name: string;
    default_amount_unit: string | null;
    default_concentration_unit: string | null;
  }[];
};

export type DailyOperationsOptions = Pick<
  SharedFormData,
  | "systems"
  | "animalSystems"
  | "animalTanks"
  | "animals"
  | "waterQualityTargets"
  | "chemicalCatalog"
  | "foodCatalog"
  | "starTreatmentCatalog"
> & { tanks: BatchScopeTank[] };

export type OpenFeedingRow = {
  id: number;
  animal_id: number | null;
  fed_at: string;
  amount_value: number | string | null;
  food_catalog: unknown;
};

export type StarTreatmentScope = Pick<SharedFormData, "starSystems" | "starTanks" | "stars">;

export function deriveDailyOperationsOptions(
  source: DailyOperationsSourceData,
): DailyOperationsOptions {
  const systemOptions = source.systems.map((system) => ({
    id: system.id,
    name: system.name,
    requiresTemperature: system.requires_temperature,
  }));
  const tankOptions = source.tanks.map((tank) => ({
    id: tank.id,
    name: tank.name,
    systemId: tank.system_id,
    shelfPosition: tank.shelf_position,
    sizeLiters: tank.size_liters == null ? null : Number(tank.size_liters),
  }));
  const animalOptions = source.animals.map((animal) => ({
    id: animal.id,
    name: animal.name,
    tankId: animal.tank_id,
    detail: animal.tracking_type === "cohort" ? "Cohort" : undefined,
  }));
  const animalTankIds = new Set(animalOptions.map((animal) => animal.tankId));
  const animalTanks = tankOptions.filter((tank) => animalTankIds.has(tank.id));
  const animalSystemIds = new Set(animalTanks.map((tank) => tank.systemId));
  const animalSystems = systemOptions.filter((system) => animalSystemIds.has(system.id));
  const targetOptions = source.waterQualityTargets.flatMap((target) => {
    if (
      !WATER_QUALITY_PARAMETERS.includes(
        target.parameter_key as WaterQualityParameter,
      )
    ) {
      return [];
    }

    return [
      {
        id: target.id,
        systemId: target.system_id,
        parameterKey: target.parameter_key as WaterQualityParameter,
        minValue: target.min_value === null ? null : Number(target.min_value),
        maxValue: target.max_value === null ? null : Number(target.max_value),
      } satisfies WaterQualityTargetRange,
    ];
  });
  const chemicalCatalogOptions: ChemicalAdditionCatalogItem[] = source.chemicalCatalog.map(
    (item) => ({
      id: item.id,
      name: item.name,
      defaultUnit: item.default_unit,
    }),
  );
  const foodCatalogOptions: FoodCatalogItem[] = source.foodCatalog.map((item) => ({
    id: item.id,
    name: item.name,
    defaultUnit: item.default_unit,
  }));
  const starTreatmentCatalogOptions: StarTreatmentCatalogItem[] = source.starTreatmentCatalog.map(
    (item) => ({
      id: item.id,
      name: item.name,
      defaultAmountUnit: item.default_amount_unit,
      defaultConcentrationUnit: item.default_concentration_unit,
    }),
  );

  return {
    systems: systemOptions,
    animals: animalOptions,
    tanks: tankOptions,
    animalSystems,
    animalTanks,
    chemicalCatalog: chemicalCatalogOptions,
    foodCatalog: foodCatalogOptions,
    starTreatmentCatalog: starTreatmentCatalogOptions,
    waterQualityTargets: targetOptions,
  };
}

export function deriveOpenFeedings(rows: OpenFeedingRow[]): OpenFeeding[] {
  return rows.flatMap((row) => {
    if (row.animal_id === null) return [];
    const food = row.food_catalog as { name: string; default_unit: string | null } | null;
    const amount = row.amount_value === null ? null : Number(row.amount_value);
    return [{
      id: row.id,
      animalId: row.animal_id,
      fedAt: row.fed_at,
      foodName: food?.name ?? "Unknown food",
      amount: amount !== null && Number.isFinite(amount) ? amount : null,
      unit: food?.default_unit ?? null,
    }];
  });
}

export function deriveStarTreatmentScope(
  systems: BatchScopeSystem[],
  tanks: BatchScopeTank[],
  animals: DailyOperationsAnimalRow[],
  species: { id: number; common_name: string }[],
): StarTreatmentScope {
  const starSpeciesById = new Map(
    species.map((entry) => [entry.id, entry.common_name]),
  );
  const stars = animals
    .filter(
      (animal) =>
        animal.tracking_type === "individual" && starSpeciesById.has(animal.species_id),
    )
    .map((animal) => ({
      id: animal.id,
      name: animal.name,
      tankId: animal.tank_id,
      detail: starSpeciesById.get(animal.species_id) ?? "Star",
    }));
  const eligibleTankIds = new Set(stars.map((star) => star.tankId));
  const starTanks = tanks.filter((tank) => eligibleTankIds.has(tank.id));
  const eligibleSystemIds = new Set(starTanks.map((tank) => tank.systemId));
  const starSystems = systems.filter((system) => eligibleSystemIds.has(system.id));

  return { starSystems, starTanks, stars };
}