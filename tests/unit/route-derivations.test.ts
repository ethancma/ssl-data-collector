import assert from "node:assert/strict";
import test from "node:test";

import {
  deriveDailyOperationsOptions,
  derivePendingFeedingLogs,
  deriveStarTreatmentScope,
  type DailyOperationsSourceData,
} from "@/app/protected/daily-operations/derivations";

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

test("keeps only today's pending feedings and skips rows without a tank", () => {
  const todayKey = "2026-10-03";
  const logs = [
    { id: 1, fed_at: "2026-10-03T18:00:00Z", animals: { name: "Sitara" }, tanks: { system_id: 1 } },
    { id: 2, fed_at: "2026-10-01T18:00:00Z", animals: { name: "Old" }, tanks: { system_id: 1 } },
    { id: 3, fed_at: "2026-10-03T19:00:00Z", animals: null, tanks: { system_id: 2 } },
    { id: 4, fed_at: "2026-10-03T20:00:00Z", animals: { name: "Orphan" }, tanks: null },
  ];

  assert.deepEqual(derivePendingFeedingLogs(logs, todayKey), [
    { id: 1, animalName: "Sitara", systemId: 1 },
    { id: 3, animalName: "Unknown animal", systemId: 2 },
  ]);
});
