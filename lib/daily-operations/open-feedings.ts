import { addPacificCalendarDays, pacificDateKey } from "@/lib/pacific-date-time";

// A feeding nobody has marked eaten yet; it carries forward as food still in the tank.
export type OpenFeeding = {
  id: number;
  animalId: number;
  fedAt: string;
  foodName: string;
  amount: number | null;
  unit: string | null;
};

export const OPEN_FEEDING_LOOKBACK_DAYS = 7;

// Feedings from earlier Pacific dates within the lookback, in the loader's fed_at order.
// Same-day feedings wait until the next day's check. Only checks dated today or yesterday
// see food, so future or backdated entries never mark current feedings eaten.
export function openFeedingsForCheck(
  feedings: OpenFeeding[],
  animalId: number,
  checkDate: string,
  today: string,
): OpenFeeding[] {
  let earliest: string;
  try {
    if (checkDate > today || checkDate < addPacificCalendarDays(today, -1)) return [];
    earliest = addPacificCalendarDays(checkDate, -OPEN_FEEDING_LOOKBACK_DAYS);
  } catch {
    return []; // Date field is mid-edit; the form blocks saving until it is valid.
  }
  return feedings.filter((feeding) => {
    if (feeding.animalId !== animalId) return false;
    const fedDate = pacificDateKey(feeding.fedAt);
    return fedDate >= earliest && fedDate < checkDate;
  });
}

export function openFeedingLabel(feeding: OpenFeeding) {
  if (feeding.amount === null) return `${feeding.foodName}, amount not recorded`;
  return `${feeding.foodName}, ${feeding.amount}${feeding.unit ? ` ${feeding.unit}` : ""}`;
}
