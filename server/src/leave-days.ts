import { addDays, type SqlDatabase } from "./db.ts";
import { loadHolidayMap } from "./holidays.ts";

export const CONSECUTIVE_LEAVE_TYPES = new Set(["ML", "PL", "HOSP"]);

export function isSundayUtc(isoDate: string): boolean {
  return new Date(isoDate + "T00:00:00.000Z").getUTCDay() === 0;
}

export function inclusiveCalendarDays(startDate: string, endDate: string): number {
  const s = new Date(startDate + "T00:00:00.000Z").getTime();
  const e = new Date(endDate + "T00:00:00.000Z").getTime();
  return Math.round((e - s) / 86_400_000) + 1;
}

export function countLeaveDays(
  startDate: string,
  endDate: string,
  halfDay: string | null | undefined,
  leaveType: string,
  holidays: ReadonlySet<string>,
): number {
  if (halfDay && startDate === endDate) {
    if (CONSECUTIVE_LEAVE_TYPES.has(leaveType)) return 0.5;
    if (isSundayUtc(startDate) || holidays.has(startDate)) return 0;
    return 0.5;
  }
  if (CONSECUTIVE_LEAVE_TYPES.has(leaveType)) return inclusiveCalendarDays(startDate, endDate);
  let count = 0;
  let cursor = startDate;
  while (cursor <= endDate) {
    if (!isSundayUtc(cursor) && !holidays.has(cursor)) count += 1;
    cursor = addDays(cursor, 1);
  }
  return count;
}

export function leaveDaysInYear(
  startDate: string,
  endDate: string,
  halfDay: string | null | undefined,
  year: number,
  leaveType: string,
  holidays: ReadonlySet<string>,
): number {
  const yearStart = year + "-01-01";
  const yearEnd = year + "-12-31";
  if (endDate < yearStart || startDate > yearEnd) return 0;
  const effStart = startDate < yearStart ? yearStart : startDate;
  const effEnd = endDate > yearEnd ? yearEnd : endDate;
  return countLeaveDays(effStart, effEnd, halfDay && startDate === endDate ? halfDay : null, leaveType, holidays);
}

export async function loadHolidayDateSet(db: SqlDatabase): Promise<Set<string>> {
  const map = await loadHolidayMap(db);
  return new Set(map.keys());
}
