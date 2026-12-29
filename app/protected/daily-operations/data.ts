import type { SharedFormData } from "@/components/daily-operations/log-types";
import { OPEN_FEEDING_LOOKBACK_DAYS } from "@/lib/daily-operations/open-feedings";
import {
  addPacificCalendarDays,
  getPacificDateString,
  pacificDayBoundaryToIso,
} from "@/lib/pacific-date-time";
import { getCurrentProfile } from "@/lib/supabase/current-profile";
import { selectAll } from "@/lib/supabase/select-all";
import { createClient } from "@/lib/supabase/server";

import {
  deriveDailyOperationsOptions,
  deriveOpenFeedings,
  deriveStarTreatmentScope,
  type StarTreatmentScope,
} from "./derivations";

export async function loadDailyOperationsData(): Promise<SharedFormData> {
  const supabase = await createClient();
  const profile = await getCurrentProfile();
  const canManageStarTreatments =
    profile?.status === "active" &&
    ["admin", "technician", "volunteer"].includes(profile.role);

  // One extra day lets a check dated yesterday still see its full lookback.
  const openFeedingsSince = pacificDayBoundaryToIso(
    addPacificCalendarDays(getPacificDateString(), -(OPEN_FEEDING_LOOKBACK_DAYS + 1)),
  );
  const openFeedingQuery = selectAll((from, to) =>
    supabase
      .from("feeding_logs")
      .select("id, animal_id, fed_at, amount_value, food_catalog(name, default_unit)")
      .is("consumption_status", null)
      .gte("fed_at", openFeedingsSince)
      .order("fed_at")
      .order("id")
      .range(from, to),
  );

  // Star species is only needed for Star treatment roles; skip the request otherwise.
  const speciesQuery = canManageStarTreatments
    ? supabase
        .from("species")
        .select("id, common_name, category")
        .eq("category", "star")
        .order("common_name")
        .order("id")
    : Promise.resolve(null);

  const [
    { data: systems, error: systemsError },
    { data: tanks, error: tanksError },
    { data: animals, error: animalsError },
    { data: waterQualityTargets, error: waterQualityTargetsError },
    { data: chemicalCatalog, error: chemicalCatalogError },
    { data: foodCatalog, error: foodCatalogError },
    { data: starTreatmentCatalog, error: starTreatmentCatalogError },
    { data: openFeedingRows, error: openFeedingError },
    speciesResult,
  ] = await Promise.all([
    supabase
      .from("systems")
      .select("id, name, requires_temperature")
      .order("daily_operations_order", { ascending: true, nullsFirst: false })
      .order("name", { ascending: true })
      .order("id", { ascending: true }),
    supabase.from("tanks").select("id, name, system_id, shelf_position, size_liters").order("name").order("id"),
    supabase
      .from("animals")
      .select("id, name, tank_id, species_id, tracking_type, status")
      .eq("status", "active")
      .order("name"),
    supabase
      .from("water_quality_target_ranges")
      .select("id, system_id, parameter_key, min_value, max_value"),
    supabase
      .from("chemical_addition_catalog")
      .select("id, name, default_unit")
      .eq("is_active", true)
      .order("name"),
    supabase
      .from("food_catalog")
      .select("id, name, default_unit")
      .eq("is_active", true)
      .order("name"),
    supabase
      .from("star_treatment_catalog")
      .select("id, name, default_amount_unit, default_concentration_unit")
      .eq("is_active", true)
      .order("name"),
    openFeedingQuery,
    speciesQuery,
  ]);
  const { tanks: tankOptions, ...options } = deriveDailyOperationsOptions({
    systems: systems ?? [],
    tanks: tanks ?? [],
    animals: animals ?? [],
    waterQualityTargets: waterQualityTargets ?? [],
    chemicalCatalog: chemicalCatalog ?? [],
    foodCatalog: foodCatalog ?? [],
    starTreatmentCatalog: starTreatmentCatalog ?? [],
  });
  const referenceDataLoadError =
    systemsError?.message ??
    tanksError?.message ??
    animalsError?.message ??
    (options.systems.length === 0 ? "No systems are configured." : undefined);

  let starScope: StarTreatmentScope = { starSystems: [], starTanks: [], stars: [] };
  let starTreatmentLoadError: string | undefined;

  if (speciesResult) {
    starScope = deriveStarTreatmentScope(
      options.systems,
      tankOptions,
      animals ?? [],
      speciesResult.data ?? [],
    );
    starTreatmentLoadError =
      systemsError?.message ??
      animalsError?.message ??
      tanksError?.message ??
      speciesResult.error?.message ??
      ((speciesResult.data ?? []).length === 0
        ? "No star species are configured."
        : undefined);
  }

  return {
    ...options,
    canManageStarTreatments,
    ...starScope,
    openFeedings: deriveOpenFeedings(openFeedingRows ?? []),
    openFeedingLoadError: openFeedingError?.message,
    chemicalCatalogLoadError: chemicalCatalogError?.message,
    foodCatalogLoadError: foodCatalogError?.message,
    starTreatmentCatalogLoadError: starTreatmentCatalogError?.message,
    waterQualityTargetLoadError: waterQualityTargetsError?.message,
    referenceDataLoadError,
    starTreatmentLoadError,
  };
}