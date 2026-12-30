export interface CutoffDays {
  startDay: number;
  endDay: number;
}

export const DEFAULT_SALARY_CUTOFF: CutoffDays = { startDay: 26, endDay: 25 };
export const DEFAULT_OT_CUTOFF: CutoffDays = { startDay: 21, endDay: 20 };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function parseCutoffDays(value: unknown, fallback: CutoffDays): CutoffDays {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...fallback };
  const rec = value as { startDay?: unknown; endDay?: unknown };
  const startDay = Number(rec.startDay);
  const endDay = Number(rec.endDay);
  if (!Number.isInteger(startDay) || startDay < 1 || startDay > 28) return { ...fallback };
  if (!Number.isInteger(endDay) || endDay < 1 || endDay > 28) return { ...fallback };
  return { startDay, endDay };
}

export function validateCutoffDays(value: unknown, key: string): CutoffDays {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(key + " must be an object with startDay and endDay.");
  }
  const rec = value as { startDay?: unknown; endDay?: unknown };
  const startDay = Number(rec.startDay);
  const endDay = Number(rec.endDay);
  if (!Number.isInteger(startDay) || startDay < 1 || startDay > 28) {
    throw new Error(key + ".startDay must be an integer between 1 and 28.");
  }
  if (!Number.isInteger(endDay) || endDay < 1 || endDay > 28) {
    throw new Error(key + ".endDay must be an integer between 1 and 28.");
  }
  return { startDay, endDay };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const dt = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1 };
}

function addDaysIso(isoDate: string, delta: number): string {
  const dt = new Date(isoDate + "T00:00:00.000Z");
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

export function cutoffPeriod(today: string, cutoff: CutoffDays): { start: string; end: string; label: string } {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const day = Number(today.slice(8, 10));
  let startYear = year;
  let startMonth = month;
  let endYear = year;
  let endMonth = month;
  if (day >= cutoff.startDay) {
    const next = addMonths(year, month, 1);
    endYear = next.year;
    endMonth = next.month;
  } else {
    const prev = addMonths(year, month, -1);
    startYear = prev.year;
    startMonth = prev.month;
  }
  const start = startYear + "-" + pad2(startMonth) + "-" + pad2(cutoff.startDay);
  const end = endYear + "-" + pad2(endMonth) + "-" + pad2(cutoff.endDay);
  return { start, end, label: start + " – " + end };
}

export function payrollMonthForDate(isoDate: string, salaryCutoff: CutoffDays): { key: string; label: string; year: number; month: number } {
  const period = cutoffPeriod(isoDate, salaryCutoff);
  const year = Number(period.end.slice(0, 4));
  const month = Number(period.end.slice(5, 7));
  return { key: period.end.slice(0, 7), label: MONTHS[month - 1] + " " + year, year, month };
}

export function payrollMonthForLeave(
  fromDate: string,
  toDate: string,
  salaryCutoff: CutoffDays,
): { months: { key: string; label: string }[]; split: boolean; afterCutoff: boolean; endDay: number; showTag: boolean } {
  const months: { key: string; label: string }[] = [];
  const seen = new Set<string>();
  let afterCutoff = false;
  if (!fromDate || !toDate || fromDate > toDate) {
    return { months, split: false, afterCutoff: false, endDay: salaryCutoff.endDay, showTag: false };
  }
  for (let cursor = fromDate; cursor <= toDate; cursor = addDaysIso(cursor, 1)) {
    const day = Number(cursor.slice(8, 10));
    if (day > salaryCutoff.endDay) afterCutoff = true;
    const payroll = payrollMonthForDate(cursor, salaryCutoff);
    if (!seen.has(payroll.key)) {
      seen.add(payroll.key);
      months.push({ key: payroll.key, label: payroll.label });
    }
  }
  const split = months.length > 1;
  return { months, split, afterCutoff, endDay: salaryCutoff.endDay, showTag: afterCutoff || split };
}

export function cycleBoundsForPeriod(periodKey: string, cutoff: CutoffDays): { periodKey: string; cycleStart: string; cycleEnd: string } {
  const m = /^(\d{4})-(\d{2})$/.exec(periodKey);
  if (!m) {
    throw new Error("Period key must be YYYY-MM.");
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) {
    throw new Error("Period month must be between 01 and 12.");
  }
  const prev = addMonths(year, month, -1);
  return {
    periodKey,
    cycleStart: prev.year + "-" + pad2(prev.month) + "-" + pad2(cutoff.startDay),
    cycleEnd: year + "-" + pad2(month) + "-" + pad2(cutoff.endDay),
  };
}

export function periodKeyForCutoffDate(workDate: string, cutoff: CutoffDays): string {
  const year = Number(workDate.slice(0, 4));
  const month = Number(workDate.slice(5, 7));
  const day = Number(workDate.slice(8, 10));
  if (day >= cutoff.startDay) {
    const next = addMonths(year, month, 1);
    return next.year + "-" + pad2(next.month);
  }
  return year + "-" + pad2(month);
}
