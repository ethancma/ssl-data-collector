import {
  HEALTH_ISSUE_LABELS,
  WATER_QUALITY_PARAMS,
  type HealthIssueType,
  type WaterQualityParameter,
} from "@/lib/config/reference-data";
import { addPacificCalendarDays, pacificDateKey, pacificDayBoundaryToIso } from "@/lib/pacific-date-time";
import type { AnimalRecord } from "@/lib/validation/animal-setup";

const DAY = 24 * 60 * 60 * 1000;
export const RANGES = [7, 14, 30, 60] as const;
const MAX_RANGE = RANGES[RANGES.length - 1];
export type Range = (typeof RANGES)[number];
export type Parameter = WaterQualityParameter;
type Issue = HealthIssueType;
export type Severity = number;
export type Status = "current" | "past";
export type SystemFilter = "all" | number;
export type TargetRange = { min: number | null; max: number | null };
export type IseauSystem = { id: number; name: string };
export type Place = { tankId: number; tank: string; systemId: number; system: string };

export type HealthRecord = {
  id: number;
  animalId: number;
  at: number;
  period: "AM" | "PM" | null;
  severity: number;
  issues: Issue[];
  spineCount: number | null;
  armCurlingPercent: number | null;
  notes: string;
  photo: boolean;
  by: string;
  place: Place;
};
type TreatmentRecord = {
  id: number;
  animalId: number;
  at: number;
  type: string;
  amount: number | null;
  amountUnit: string | null;
  concentration: number | null;
  concentrationUnit: string | null;
  notes: string;
  by: string;
  place: Place;
};
type FeedingStatus = "full" | "partial" | "none" | "unknown";
type FeedingRecord = {
  id: number;
  animalId: number;
  at: number;
  food: string;
  amount: number | null;
  unit: string | null;
  status: FeedingStatus;
  checkedAt: number | null;
  checkedBy: string | null;
  notes: string;
  by: string;
  place: Place;
};
type FoodCheckRecord = { id: number; at: number; by: string | null; feeding: FeedingRecord };
export type WaterRecord = {
  id: number;
  at: number;
  systemId: number;
  system: string;
  by: string;
  values: Record<Parameter, number | null>;
  notes: string;
};
export type TemperatureRecord = {
  id: number;
  at: number;
  systemId: number;
  system: string;
  by: string;
  celsius: number;
};
type ChemicalRecord = {
  id: number;
  at: number;
  systemId: number;
  system: string;
  by: string;
  name: string;
  amount: number;
  unit: string;
  reason: string;
};
export type Star = {
  id: number;
  name: string;
  species: string;
  animalStatus: AnimalRecord["status"];
  location: Place;
  moves: { since: number; place: Place }[];
  health: HealthRecord[];
  treatments: TreatmentRecord[];
  feedings: FeedingRecord[];
};
export type IseauData = {
  now: number;
  systems: IseauSystem[];
  stars: Star[];
  water: WaterRecord[];
  temperatures: TemperatureRecord[];
  chemicals: ChemicalRecord[];
  targetsBySystem: Record<number, Record<Parameter, TargetRange | null>>;
};

export type IseauSources = {
  now: number;
  systems: IseauSystem[];
  animals: { id: number; name: string; species: string; status: Star["animalStatus"]; location: Place; updatedAt: string }[];
  locationSnapshots: { animalId: number; at: number; place: Place }[];
  health: HealthRecord[];
  treatments: TreatmentRecord[];
  feedings: FeedingRecord[];
  water: WaterRecord[];
  temperatures: TemperatureRecord[];
  chemicals: ChemicalRecord[];
  targets: { systemId: number | null; parameter: Parameter; min: number | null; max: number | null }[];
};

export const ISSUE_LABELS = HEALTH_ISSUE_LABELS;

export function patientAnimalIds(observations: { animalId: number; severity: number }[]) {
  return new Set(observations.filter((row) => row.severity >= 2).map((row) => row.animalId));
}

export function buildIseauData(sources: IseauSources): IseauData {
  const patientIds = patientAnimalIds(sources.health);
  const healthByAnimal = new Map<number, HealthRecord[]>();
  const treatmentsByAnimal = new Map<number, TreatmentRecord[]>();
  const feedingsByAnimal = new Map<number, FeedingRecord[]>();
  const add = <T extends { animalId: number }>(map: Map<number, T[]>, row: T) => {
    const records = map.get(row.animalId) ?? [];
    records.push(row);
    map.set(row.animalId, records);
  };
  for (const row of sources.health) add(healthByAnimal, row);
  for (const row of sources.treatments) add(treatmentsByAnimal, row);
  for (const row of sources.feedings) add(feedingsByAnimal, row);
  const locationsByAnimal = new Map<number, { since: number; place: Place }[]>();
  const addLocation = (animalId: number, at: number, place: Place) => {
    const snapshots = locationsByAnimal.get(animalId) ?? [];
    snapshots.push({ since: at, place });
    locationsByAnimal.set(animalId, snapshots);
  };
  for (const row of sources.health) addLocation(row.animalId, row.at, row.place);
  for (const row of sources.locationSnapshots) addLocation(row.animalId, row.at, row.place);

  const stars = sources.animals
    .filter((animal) => patientIds.has(animal.id))
    .map((animal): Star => {
      const health = (healthByAnimal.get(animal.id) ?? []).sort((a, b) => b.at - a.at || b.id - a.id);
      const treatments = (treatmentsByAnimal.get(animal.id) ?? []).sort((a, b) => b.at - a.at || b.id - a.id);
      const feedings = (feedingsByAnimal.get(animal.id) ?? []).sort((a, b) => b.at - a.at || b.id - a.id);
      const snapshots = (locationsByAnimal.get(animal.id) ?? [])
        .sort((a, b) => a.since - b.since || a.place.tankId - b.place.tankId);
      const moves: Star["moves"] = [];
      for (const snapshot of snapshots) {
        if (moves.at(-1)?.place.tankId !== snapshot.place.tankId) moves.push(snapshot);
      }
      const updatedAt = Date.parse(animal.updatedAt);
      if (moves.at(-1)?.place.tankId !== animal.location.tankId) {
        moves.push({
          since: Math.min(sources.now, Math.max(Number.isFinite(updatedAt) ? updatedAt : sources.now, (moves.at(-1)?.since ?? 0) + 1)),
          place: animal.location,
        });
      }
      return { id: animal.id, name: animal.name, species: animal.species, animalStatus: animal.status, location: animal.location, moves, health, treatments, feedings };
    })
    .filter((star) => star.health.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);

  const targetsBySystem: IseauData["targetsBySystem"] = {};
  const globalTargets = new Map<Parameter, TargetRange>();
  const systemTargets = new Map<number, Map<Parameter, TargetRange>>();
  for (const target of sources.targets) {
    const value = { min: target.min, max: target.max };
    if (target.systemId === null) {
      globalTargets.set(target.parameter, value);
      continue;
    }
    const targets = systemTargets.get(target.systemId) ?? new Map<Parameter, TargetRange>();
    targets.set(target.parameter, value);
    systemTargets.set(target.systemId, targets);
  }
  for (const system of sources.systems) {
    const values = {} as Record<Parameter, TargetRange | null>;
    for (const { key } of WATER_QUALITY_PARAMS) {
      values[key] = systemTargets.get(system.id)?.get(key) ?? globalTargets.get(key) ?? null;
    }
    targetsBySystem[system.id] = values;
  }

  return {
    now: sources.now,
    systems: sources.systems,
    stars,
    water: sources.water.sort((a, b) => a.at - b.at || a.id - b.id),
    temperatures: sources.temperatures.sort((a, b) => a.at - b.at || a.id - b.id),
    chemicals: sources.chemicals.sort((a, b) => a.at - b.at || a.id - b.id),
    targetsBySystem,
  };
}

function locationAt(star: Star, time: number): Place {
  return [...star.moves].reverse().find((move) => move.since <= time)?.place ?? star.moves[0]?.place ?? star.location;
}

export function lastHealth(star: Star) {
  return star.health[0];
}

function hasRecentQualifyingObservation(star: Star, now: number) {
  return star.health.some((entry) =>
    entry.severity >= 2 && entry.at >= now - 14 * DAY && entry.at <= now);
}

export function isCurrent(star: Star, now: number) {
  return star.animalStatus !== "deceased" && hasRecentQualifyingObservation(star, now);
}

export function starsFor(data: IseauData, status: Status, system: SystemFilter) {
  return data.stars
    .filter((star) => isCurrent(star, data.now) === (status === "current")
      && (system === "all" || star.location.systemId === system))
    .sort((first, second) => lastHealth(second).severity - lastHealth(first).severity || lastHealth(second).at - lastHealth(first).at);
}

export function compareIds(param: string | null, data: IseauData) {
  const validIds = new Set(data.stars.map((star) => String(star.id)));
  const ids = (param?.split(",") ?? []).filter((id, index, all) => validIds.has(id) && all.indexOf(id) === index);
  const filler = [...starsFor(data, "current", "all"), ...starsFor(data, "past", "all")]
    .map((star) => String(star.id))
    .filter((id) => !ids.includes(id));
  return [...ids, ...filler].slice(0, 3);
}

export function daysSince(time: number, now: number) {
  return Math.floor((now - time) / DAY);
}

export function trend(star: Star): "improving" | "worsening" | "steady" | "new" {
  const [latest, previous] = star.health;
  if (!previous) return "new";
  const delta = latest.severity - previous.severity;
  return delta < 0 ? "improving" : delta > 0 ? "worsening" : "steady";
}

export function starData(star: Star, range: Range, data: IseauData) {
  const end = hasRecentQualifyingObservation(star, data.now) ? data.now : lastHealth(star).at + DAY;
  const start = end - range * DAY;
  const within = (time: number) => time >= start && time <= end;
  const inLocation = (time: number, systemId: number) => locationAt(star, time).systemId === systemId;
  return {
    start,
    end,
    health: star.health.filter((entry) => within(entry.at)),
    treatments: star.treatments.filter((entry) => within(entry.at)),
    feedings: star.feedings.filter((entry) => within(entry.at)),
    water: data.water.filter((entry) => within(entry.at) && inLocation(entry.at, entry.systemId)),
    temperatures: data.temperatures.filter((entry) => within(entry.at) && inLocation(entry.at, entry.systemId)),
  };
}

function timelineStartDate(end: number, range: Range) {
  return addPacificCalendarDays(pacificDateKey(new Date(end)), 1 - range);
}

export function iseauHistoryStart(now: number, observations: readonly { animal_id: number; observed_at: string }[]) {
  const latestByAnimal = new Map<number, number>();
  for (const { animal_id, observed_at } of observations) {
    const time = Date.parse(observed_at);
    if (time > (latestByAnimal.get(animal_id) ?? -Infinity)) latestByAnimal.set(animal_id, time);
  }
  const earliest = [...latestByAnimal.values()].reduce((end, latest) => Math.min(end, latest), now);
  // Cover both the Pacific calendar and Compare's existing elapsed-day window.
  const calendarStart = pacificDayBoundaryToIso(timelineStartDate(earliest, MAX_RANGE));
  return new Date(Math.min(earliest - MAX_RANGE * DAY, Date.parse(calendarStart))).toISOString();
}

export function starTimelineData(star: Star, range: Range, data: IseauData) {
  const end = hasRecentQualifyingObservation(star, data.now) ? data.now : Math.min(data.now, lastHealth(star).at + DAY);
  const firstDay = timelineStartDate(end, range);
  const start = Date.parse(pacificDayBoundaryToIso(firstDay));
  const dates = Array.from({ length: range }, (_, index) => addPacificCalendarDays(firstDay, index));
  const within = ({ at }: { at: number }) => at >= start && at <= end;
  const systemEntry = (entry: { at: number; systemId: number }) =>
    within(entry) && star.moves.findLast((move) => move.since <= entry.at)?.place.systemId === entry.systemId;
  return {
    dates,
    health: star.health.filter(within),
    treatments: star.treatments.filter(within),
    feedings: star.feedings.filter(within),
    foodChecks: star.feedings.flatMap((feeding): FoodCheckRecord[] => {
      const { checkedAt, checkedBy } = feeding;
      if (feeding.status !== "full" || checkedAt === null || !within({ at: checkedAt })) return [];
      return [{ id: feeding.id, at: checkedAt, by: checkedBy, feeding }];
    }),
    water: data.water.filter(systemEntry),
    temperatures: data.temperatures.filter(systemEntry),
    chemicals: data.chemicals.filter(systemEntry),
  };
}

export type TimelineRecord =
  | { kind: "health"; entry: HealthRecord }
  | { kind: "feeding"; entry: FeedingRecord }
  | { kind: "food_check"; entry: FoodCheckRecord }
  | { kind: "treatment"; entry: TreatmentRecord }
  | { kind: "chemical"; entry: ChemicalRecord }
  | { kind: "temperature"; entry: TemperatureRecord }
  | { kind: "water"; entry: WaterRecord };

export function timelineDays(star: Star, range: Range, data: IseauData) {
  const entries = starTimelineData(star, range, data);
  const records = new Map<string, TimelineRecord[]>(entries.dates.map((date) => [date, []]));
  const ordered: TimelineRecord[] = [
    ...entries.health.map((entry) => ({ kind: "health" as const, entry })),
    ...entries.feedings.map((entry) => ({ kind: "feeding" as const, entry })),
    ...entries.foodChecks.map((entry) => ({ kind: "food_check" as const, entry })),
    ...entries.treatments.map((entry) => ({ kind: "treatment" as const, entry })),
    ...entries.chemicals.map((entry) => ({ kind: "chemical" as const, entry })),
    ...entries.temperatures.map((entry) => ({ kind: "temperature" as const, entry })),
    ...entries.water.map((entry) => ({ kind: "water" as const, entry })),
  ];
  ordered.sort((first, second) => first.entry.at - second.entry.at || first.entry.id - second.entry.id);
  for (const record of ordered) records.get(pacificDateKey(new Date(record.entry.at)))?.push(record);
  return entries.dates.map((date) => ({ date, records: records.get(date)! }));
}

export function lastTemperature(star: Star, data: IseauData) {
  const cutoff = data.now - MAX_RANGE * DAY;
  const end = hasRecentQualifyingObservation(star, data.now) ? data.now : lastHealth(star).at + DAY;
  const systemId = locationAt(star, end).systemId;
  return data.temperatures.findLast((entry) => entry.at >= cutoff && entry.at <= end && entry.systemId === systemId);
}

export function recentWater(star: Star, count: number, data: IseauData) {
  const cutoff = data.now - MAX_RANGE * DAY;
  const end = hasRecentQualifyingObservation(star, data.now) ? data.now : lastHealth(star).at + DAY;
  return data.water.filter((entry) => entry.at >= cutoff && entry.at <= end && locationAt(star, entry.at).systemId === entry.systemId).slice(-count);
}

export function targetFor(systemId: number, parameter: Parameter, data: IseauData) {
  return data.targetsBySystem[systemId]?.[parameter] ?? null;
}

export function waterRangeStatus(target: TargetRange | null, value: number | null) {
  if (!target || value === null) return null;
  return target.max !== null && value > target.max ? "above"
    : target.min !== null && value < target.min ? "below"
      : null;
}
