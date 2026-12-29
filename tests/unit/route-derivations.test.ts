import assert from "node:assert/strict";
import test from "node:test";

import {
  deriveDailyOperationsOptions,
  deriveOpenFeedings,
  deriveStarTreatmentScope,
  type DailyOperationsSourceData,
} from "@/app/protected/daily-operations/derivations";
import {
  openFeedingLabel,
  openFeedingsForCheck,
  type OpenFeeding,
} from "@/lib/daily-operations/open-feedings";

const source: DailyOperationsSourceData = {
  systems: [
    { id: 1, name: "Graham", requires_temperature: true },
    { id: 2, name: "Micro-Algae", requires_temperature: false },
  ],
  tanks: [
    { id: 10, name: "Graham 1", system_id: 1, shelf_position: "lower", size_liters: "9.5" },
    { id: 20, name: "Moss 1", system_id: 2, shelf_position: null, size_liters: null },
  ],
  animals: [
    { id: 100, name: "Sitara", tank_id: 10, species_id: 7, tracking_type: "individual" },
    { id: 101, name: "Larvae A", tank_id: 20, species_id: 8, tracking_type: "cohort" },
  ],
  waterQualityTargets: [
    { id: 1, system_id: 1, parameter_key: "ph", min_value: "7.9", max_value: null },
    { id: 2, system_id: 1, parameter_key: "not_a_parameter", min_value: 1, max_value: 2 },
  ],
  chemicalCatalog: [{ id: 3, name: "Mg", default_unit: "mL" }],
  foodCatalog: [{ id: 4, name: "Krill", default_unit: "pieces" }],
  starTreatmentCatalog: [
    { id: 5, name: "Probiotics", default_amount_unit: "mL", default_concentration_unit: "ppm" },
  ],
};

test("derives animal scope from tanks that hold animals and marks cohorts", () => {
  const options = deriveDailyOperationsOptions(source);

  assert.deepEqual(options.animalTanks.map((tank) => tank.id), [10, 20]);
  assert.deepEqual(
    options.tanks.map(({ shelfPosition, sizeLiters }) => [shelfPosition, sizeLiters]),
    [["lower", 9.5], [null, null]],
  );
  assert.deepEqual(options.animalSystems.map((system) => system.id), [1, 2]);
  assert.deepEqual(
    options.animals.map((animal) => animal.detail),
    [undefined, "Cohort"],
  );
});

test("keeps each system's temperature requirement for the daily check", () => {
  const { systems } = deriveDailyOperationsOptions(source);

  assert.deepEqual(systems.map((system) => system.requiresTemperature), [true, false]);
});

test("drops unknown water-quality parameters and converts bounds to numbers", () => {
  const { waterQualityTargets } = deriveDailyOperationsOptions(source);

  assert.equal(waterQualityTargets.length, 1);
  assert.deepEqual(waterQualityTargets[0], {
    id: 1,
    systemId: 1,
    parameterKey: "ph",
    minValue: 7.9,
    maxValue: null,
  });
});

test("maps catalog rows to camelCase options", () => {
  const options = deriveDailyOperationsOptions(source);

  assert.deepEqual(options.chemicalCatalog, [{ id: 3, name: "Mg", defaultUnit: "mL" }]);
  assert.deepEqual(options.starTreatmentCatalog, [
    { id: 5, name: "Probiotics", defaultAmountUnit: "mL", defaultConcentrationUnit: "ppm" },
  ]);
});

test("limits Star treatment scope to individually tracked star animals", () => {
  const options = deriveDailyOperationsOptions(source);
  const scope = deriveStarTreatmentScope(
    options.systems,
    [
      { id: 10, name: "Graham 1", systemId: 1 },
      { id: 20, name: "Moss 1", systemId: 2 },
    ],
    source.animals,
    [{ id: 7, common_name: "Sunflower star" }],
  );

  assert.deepEqual(scope.stars, [
    { id: 100, name: "Sitara", tankId: 10, detail: "Sunflower star" },
  ]);
  assert.deepEqual(scope.starTanks.map((tank) => tank.id), [10]);
  assert.deepEqual(scope.starSystems.map((system) => system.id), [1]);
});

test("maps open feedings with catalog food and drops rows without an animal", () => {
  assert.deepEqual(
    deriveOpenFeedings([
      { id: 1, animal_id: 100, fed_at: "2026-10-03T18:00:00Z", amount_value: "1.5", food_catalog: { name: "Abalone", default_unit: "pieces" } },
      { id: 2, animal_id: 100, fed_at: "2026-10-03T19:00:00Z", amount_value: null, food_catalog: null },
      { id: 3, animal_id: null, fed_at: "2026-10-03T20:00:00Z", amount_value: 1, food_catalog: { name: "Krill", default_unit: "pieces" } },
    ]),
    [
      { id: 1, animalId: 100, fedAt: "2026-10-03T18:00:00Z", foodName: "Abalone", amount: 1.5, unit: "pieces" },
      { id: 2, animalId: 100, fedAt: "2026-10-03T19:00:00Z", foodName: "Unknown food", amount: null, unit: null },
    ],
  );
});

test("lists an animal's open feedings from the 7 Pacific days before a current check date", () => {
  const feeding = (id: number, fedAt: string, animalId = 100): OpenFeeding => ({
    id, animalId, fedAt, foodName: "Abalone", amount: 1, unit: "pieces",
  });
  const feedings = [
    feeding(1, "2026-10-10T06:30:00Z"), // Oct 9, 11:30 PM PDT: yesterday
    feeding(2, "2026-10-10T07:30:00Z"), // Oct 10, 12:30 AM PDT: same day, waits
    feeding(3, "2026-10-03T07:30:00Z"), // Oct 3, 12:30 AM PDT: first lookback day
    feeding(4, "2026-10-03T06:30:00Z"), // Oct 2, 11:30 PM PDT: past the lookback
    feeding(5, "2026-10-09T18:00:00Z", 101),
  ].sort((a, b) => a.fedAt.localeCompare(b.fedAt));
  const ids = (checkDate: string, today = "2026-10-10") =>
    openFeedingsForCheck(feedings, 100, checkDate, today).map(({ id }) => id);

  assert.deepEqual(ids("2026-10-10"), [3, 1]);
  assert.deepEqual(ids("2026-10-10", "2026-10-11"), [3, 1]); // yesterday's late entry
  assert.deepEqual(ids("2026-10-10", "2026-10-12"), []); // backdated
  assert.deepEqual(ids("2026-10-10", "2026-10-09"), []); // future
  assert.deepEqual(ids(""), []);
});

test("labels open feedings with the catalog unit or a missing amount", () => {
  const base: OpenFeeding = {
    id: 1, animalId: 100, fedAt: "2026-10-09T18:00:00Z", foodName: "Abalone", amount: 1, unit: "pieces",
  };
  assert.equal(openFeedingLabel(base), "Abalone, 1 pieces");
  assert.equal(openFeedingLabel({ ...base, amount: null }), "Abalone, amount not recorded");
});
