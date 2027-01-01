import assert from "node:assert/strict";
import test from "node:test";

import {
  buildIseauData,
  compareIds,
  isCurrent,
  iseauHistoryStart,
  lastTemperature,
  recentWater,
  starsFor,
  starData,
  targetFor,
  timelineDays,
  waterRangeStatus,
  type HealthRecord,
  type IseauSources,
  type Place,
  type TemperatureRecord,
  type WaterRecord,
} from "@/lib/iseau/data";

const NOW = Date.parse("2026-10-31T12:00:00.000Z");
const FIRST_PLACE: Place = { tankId: 1, tank: "Tank 1", systemId: 10, system: "System 1" };
const SECOND_PLACE: Place = { tankId: 2, tank: "Tank 2", systemId: 20, system: "System 2" };
const daysAgo = (days: number) => NOW - days * 24 * 60 * 60 * 1000;

const health = (
  id: number,
  animalId: number,
  days: number,
  severity: number,
  place: Place,
): HealthRecord => ({
  id,
  animalId,
  at: daysAgo(days),
  period: null,
  severity,
  issues: ["lesion"],
  spineCount: null,
  armCurlingPercent: null,
  notes: "",
  photo: false,
  by: "Tech",
  place,
});

function sources(overrides: Partial<IseauSources> = {}): IseauSources {
  const water = (id: number, days: number, place: Place): WaterRecord => ({
    id,
    at: daysAgo(days),
    systemId: place.systemId,
    system: place.system,
    by: "Tech",
    notes: "",
    values: {
      ph: 8,
      salinity: null,
      magnesium: null,
      ammonia: null,
      alkalinity: null,
      calcium: null,
      phosphate: null,
      nitrate: null,
      nitrite: null,
    },
  });
  const temperature = (id: number, days: number, place: Place): TemperatureRecord => ({
    id,
    at: daysAgo(days),
    systemId: place.systemId,
    system: place.system,
    by: "Tech",
    celsius: 12,
  });
  return {
    now: NOW,
    systems: [{ id: 10, name: "System 1" }, { id: 20, name: "System 2" }],
    animals: [
      { id: 101, name: "Past patient", species: "Sea star", status: "active", location: FIRST_PLACE, updatedAt: new Date(daysAgo(90)).toISOString() },
      { id: 202, name: "Current patient", species: "Sea star", status: "active", location: SECOND_PLACE, updatedAt: new Date(daysAgo(10)).toISOString() },
      { id: 303, name: "Healthy star", species: "Sea star", status: "active", location: FIRST_PLACE, updatedAt: new Date(daysAgo(1)).toISOString() },
    ],
    locationSnapshots: [
      { animalId: 202, at: daysAgo(20), place: FIRST_PLACE },
      { animalId: 202, at: daysAgo(10), place: SECOND_PLACE },
    ],
    health: [
      health(1, 101, 90, 2, FIRST_PLACE),
      health(2, 202, 20, 3, FIRST_PLACE),
      health(5, 202, 10, 2, SECOND_PLACE),
      health(3, 202, 5, 1, SECOND_PLACE),
      health(4, 303, 1, 1, FIRST_PLACE),
    ],
    treatments: [],
    feedings: [],
    water: [
      water(1, 50, FIRST_PLACE),
      water(2, 5, FIRST_PLACE),
      water(3, 4, SECOND_PLACE),
    ],
    temperatures: [
      temperature(1, 5, FIRST_PLACE),
      temperature(2, 4, SECOND_PLACE),
    ],
    chemicals: [],
    targets: [
      { systemId: null, parameter: "ph", min: 7.5, max: 8.5 },
      { systemId: 20, parameter: "ph", min: 7.8, max: 8.2 },
    ],
    ...overrides,
  };
}

test("patient eligibility includes an old severity 2+ observation and excludes healthy-only stars", () => {
  const data = buildIseauData(sources());

  assert.deepEqual(data.stars.map((star) => star.id), [202, 101]);
  assert.equal(isCurrent(data.stars.find((star) => star.id === 101)!, NOW), false);
  assert.equal(isCurrent(data.stars.find((star) => star.id === 202)!, NOW), true);
});

test("a recent severity 2 observation keeps a patient current after a severity 1 follow-up", () => {
  const data = buildIseauData(sources());
  const currentPatient = data.stars.find((star) => star.id === 202)!;

  assert.equal(currentPatient.health[0].severity, 1);
  assert.equal(isCurrent(currentPatient, NOW), true);
});

test("deceased patients are past despite recent observations; reactivation restores recency rules", () => {
  const initial = sources();
  const animals = initial.animals.map((animal) =>
    animal.id === 202 ? { ...animal, status: "deceased" as const } : animal);
  const deceased = buildIseauData(sources({ animals }));

  assert.deepEqual(starsFor(deceased, "current", "all").map((star) => star.id), []);
  assert.deepEqual(starsFor(deceased, "past", "all").map((star) => star.id).sort(), [101, 202]);
  assert.equal(isCurrent(deceased.stars.find((star) => star.id === 202)!, NOW), false);

  const reactivated = buildIseauData(initial);
  assert.deepEqual(starsFor(reactivated, "current", "all").map((star) => star.id), [202]);
});

test("transferred patients retain existing recency classification", () => {
  const initial = sources();
  const animals = initial.animals.map((animal) =>
    animal.id === 202 ? { ...animal, status: "transferred" as const } : animal);
  const data = buildIseauData(sources({ animals }));

  assert.deepEqual(starsFor(data, "current", "all").map((star) => star.id), [202]);
});

test("marking a recent patient deceased preserves records more than a day after its last observation", () => {
  const initial = sources();
  const at = daysAgo(3);
  const data = buildIseauData({
    ...initial,
    animals: initial.animals.map((animal) =>
      animal.id === 202 ? { ...animal, status: "deceased" } : animal),
    treatments: [{
      id: 1, animalId: 202, at, place: SECOND_PLACE, type: "Bath", amount: null,
      amountUnit: null, concentration: null, concentrationUnit: null, notes: "", by: "Tech",
    }],
    water: [{ ...initial.water[2], at }],
    temperatures: [{ ...initial.temperatures[1], at }],
  });
  const star = starsFor(data, "past", "all").find((patient) => patient.id === 202)!;

  assert.deepEqual(starData(star, 14, data).treatments.map((entry) => entry.id), [1]);
  assert.ok(timelineDays(star, 14, data).some(({ records }) =>
    records.some((record) => record.kind === "treatment" && record.entry.id === 1)));
  assert.equal(lastTemperature(star, data)?.at, at);
  assert.deepEqual(recentWater(star, 1, data).map((entry) => entry.at), [at]);
});

test("a healthy follow-up does not make an old patient current", () => {
  const data = buildIseauData(sources({
    health: [health(1, 101, 90, 2, FIRST_PLACE), health(2, 101, 1, 1, FIRST_PLACE)],
  }));

  assert.equal(isCurrent(data.stars[0], NOW), false);
  assert.deepEqual(starsFor(data, "current", "all"), []);
  assert.deepEqual(starsFor(data, "past", "all").map((star) => star.id), [101]);
});

test("current status includes exactly 14 days ago but excludes older and future sightings", () => {
  const observation = health(1, 101, 14, 2, FIRST_PLACE);
  const patient = (at: number) => buildIseauData(sources({
    health: [{ ...observation, at }],
  })).stars[0];

  assert.equal(isCurrent(patient(observation.at), NOW), true);
  assert.equal(isCurrent(patient(observation.at - 1), NOW), false);
  assert.equal(isCurrent(patient(NOW), NOW), true);
  assert.equal(isCurrent(patient(NOW + 1), NOW), false);
});

test("water and temperature readings follow the tank snapshot for each reading time", () => {
  const data = buildIseauData(sources());
  const currentPatient = data.stars.find((star) => star.id === 202)!;
  const readings = starData(currentPatient, 30, data);

  assert.deepEqual(readings.water.map((reading) => reading.id), [3]);
  assert.deepEqual(readings.temperatures.map((reading) => reading.id), [2]);
});

test("system-specific targets override the lab-wide target while other systems inherit it", () => {
  const data = buildIseauData(sources());

  assert.deepEqual(targetFor(10, "ph", data), { min: 7.5, max: 8.5 });
  assert.deepEqual(targetFor(20, "ph", data), { min: 7.8, max: 8.2 });
  assert.equal(targetFor(10, "ammonia", data), null);
});

test("patient lists split by recency and compare ids discard unknowns and duplicates", () => {
  const data = buildIseauData(sources());

  assert.deepEqual(starsFor(data, "current", "all").map((star) => star.id), [202]);
  assert.deepEqual(starsFor(data, "past", "all").map((star) => star.id), [101]);
  assert.deepEqual(compareIds("101,101,nope,202", data), ["101", "202"]);
  assert.deepEqual(compareIds(null, data), ["202", "101"]);
});

test("the seven-day timeline uses Pacific dates across the fall clock change", () => {
  const now = Date.parse("2026-11-02T18:00:00Z");
  const observations = [
    { ...health(1, 202, 0, 2, SECOND_PLACE), at: Date.parse("2026-10-27T06:59:59Z") },
    { ...health(2, 202, 0, 2, SECOND_PLACE), at: Date.parse("2026-10-27T07:00:00Z"), spineCount: 0 },
    { ...health(3, 202, 0, 2, SECOND_PLACE), at: Date.parse("2026-11-01T08:30:00Z") },
    { ...health(4, 202, 0, 2, SECOND_PLACE), at: Date.parse("2026-11-01T09:30:00Z") },
    { ...health(5, 202, 0, 2, SECOND_PLACE), at: now + 1 },
  ];
  const data = buildIseauData(sources({ now, health: observations, water: [], temperatures: [] }));
  const days = timelineDays(data.stars[0], 7, data);

  assert.deepEqual(days.map(({ date }) => date), [
    "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02",
  ]);
  assert.deepEqual(days[0].records, [{ kind: "health", entry: observations[1] }]);
  assert.deepEqual(days[5].records.map(({ entry }) => entry.id), [3, 4]);
  assert.deepEqual(days[6].records, []);
});

test("the food-check lane uses Pacific check dates independently of offer dates", () => {
  const firstDay = Date.parse("2026-10-25T07:00:00Z");
  const checkedAt = Date.parse("2026-10-29T07:00:00Z");
  const offered: IseauSources["feedings"][number] = {
    id: 1, animalId: 202, at: checkedAt - 1, food: "Krill", amount: 2, unit: "pieces",
    status: "full", checkedAt, checkedBy: "QC", by: "Tech", notes: "", place: SECOND_PLACE,
  };
  const data = buildIseauData(sources({ feedings: [
    offered,
    { ...offered, id: 2, at: firstDay - 1, checkedAt: firstDay, checkedBy: null },
    { ...offered, id: 3, at: firstDay - 1, checkedAt: firstDay - 1 },
    { ...offered, id: 4, status: "unknown", checkedAt: null },
    { ...offered, id: 5, checkedAt: null },
    { ...offered, id: 6, status: "partial" },
    { ...offered, id: 7, checkedAt: NOW + 1 },
  ] }));
  const days = timelineDays(data.stars.find((star) => star.id === 202)!, 7, data);
  assert.deepEqual(days.flatMap(({ date, records }) => records.flatMap((record) =>
    record.kind === "food_check" ? [[date, record.entry.id, record.entry.by]] : [])), [
    ["2026-10-25", 2, null], ["2026-10-29", 1, "QC"],
  ]);
  assert.deepEqual(days.filter(({ records }) => records.some((record) =>
    record.kind === "feeding" && record.entry.id === 1)).map(({ date }) => date), ["2026-10-28"]);
  assert.ok(!days.some(({ records }) => records.some((record) => record.kind === "feeding" && record.entry.id === 2)));
});

test("past timelines include historical system rows only from the recorded location at each instant", () => {
  const at = daysAgo(90);
  const recent = sources();
  const chemical = (id: number, time: number, place: Place) => ({
    id, at: time, systemId: place.systemId, system: place.system, by: "Tech",
    name: "Buffer", amount: 1, unit: "g", reason: "",
  });
  const data = buildIseauData(sources({
    health: [health(10, 101, 90, 2, SECOND_PLACE)],
    animals: [{ ...recent.animals[0], location: SECOND_PLACE }],
    locationSnapshots: [{ animalId: 101, at: at - 60 * 60 * 1000, place: FIRST_PLACE }],
    water: [{ ...recent.water[0], at: at + 1, systemId: SECOND_PLACE.systemId, system: SECOND_PLACE.system }],
    temperatures: [{ ...recent.temperatures[1], at: at + 3 }],
    chemicals: [
      chemical(1, at - 2 * 60 * 60 * 1000, FIRST_PLACE),
      chemical(2, at - 1, FIRST_PLACE),
      chemical(3, at + 1, FIRST_PLACE),
      chemical(4, at + 2, SECOND_PLACE),
    ],
  }));
  const day = timelineDays(data.stars[0], 14, data).find(({ records }) => records.some((record) => record.kind === "health"));
  assert.deepEqual(day?.records.map(({ kind, entry }) => [kind, entry.id]), [
    ["chemical", 2], ["health", 10], ["water", 1], ["chemical", 4], ["temperature", 2],
  ]);
  assert.equal(lastTemperature(data.stars[0], data), undefined);
  assert.deepEqual(recentWater(data.stars[0], 4, data), []);
  assert.equal(iseauHistoryStart(NOW, [
    { animal_id: 101, observed_at: new Date(at).toISOString() },
    { animal_id: 101, observed_at: new Date(daysAgo(365)).toISOString() },
    { animal_id: 202, observed_at: new Date(daysAgo(4)).toISOString() },
  ]), new Date(daysAgo(150)).toISOString());
});

test("water flags use strict configured bounds and preserve measured zero", () => {
  const target = { min: 7.8, max: 8.2 };
  assert.equal(waterRangeStatus(target, 7.8), null);
  assert.equal(waterRangeStatus(target, 8.2), null);
  assert.equal(waterRangeStatus(target, 7.799), "below");
  assert.equal(waterRangeStatus(target, 8.201), "above");
  assert.equal(waterRangeStatus({ min: 0.01, max: null }, 0), "below");
  assert.equal(waterRangeStatus(target, null), null);
  assert.equal(waterRangeStatus(null, 0), null);
});
