export const CONSECUTIVE_LEAVE_TYPES = new Set(["Maternity", "Paternity", "Hospitalization", "ML", "PL", "HOSP"]);

export function isSundayUtc(isoDate: string): boolean {
  return new Date(isoDate + "T00:00:00.000Z").getUTCDay() === 0;
}

export function inclusiveCalendarDays(startDate: string, endDate: string): number {
  const s = new Date(startDate + "T00:00:00.000Z").getTime();
  const e = new Date(endDate + "T00:00:00.000Z").getTime();
  if (isNaN(s) || isNaN(e) || e < s) return -1;
  return Math.round((e - s) / 86_400_000) + 1;
}

export function countLeaveDays(
  startDate: string,
  endDate: string,
  halfDay: boolean,
  leaveType: string,
  holidays: ReadonlySet<string>,
): number {
  if (halfDay) {
    if (CONSECUTIVE_LEAVE_TYPES.has(leaveType)) return 0.5;
    if (isSundayUtc(startDate) || holidays.has(startDate)) return 0;
    return 0.5;
  }
  const span = inclusiveCalendarDays(startDate, endDate);
  if (span < 0) return -1;
  if (CONSECUTIVE_LEAVE_TYPES.has(leaveType)) return span;
  let count = 0;
  for (let t = new Date(startDate + "T00:00:00.000Z").getTime(); t <= new Date(endDate + "T00:00:00.000Z").getTime(); t += 86_400_000) {
    const iso = new Date(t).toISOString().slice(0, 10);
    if (!isSundayUtc(iso) && !holidays.has(iso)) count += 1;
  }
  return count;
}
