import { ApiError, type SqlDatabase } from "./db.ts";

export const LABOR_LAW_LEAVE_KEY = "labor_law_leave_entitlements";

export const LABOR_LAW_LEAVE_LABELS = {
  MC: "MC",
  HOSP: "Hospitalisation",
  ML: "Maternity",
  PL: "Paternity",
  CL: "Compassionate",
} as const;

export type LaborLawLeaveType = keyof typeof LABOR_LAW_LEAVE_LABELS;
export type LaborLawEntitlements = Record<LaborLawLeaveType, number>;

export const DEFAULT_LABOR_LAW_ENTITLEMENTS: LaborLawEntitlements = { MC: 14, HOSP: 60, ML: 98, PL: 7, CL: 3 };

export function computeAnnualLeaveEntitlement(startDate: string | null | undefined, year: number): number {
  if (!startDate || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !Number.isInteger(year)) return 14;
  return startDate <= `${year - 5}-01-01` ? 18 : 14;
}

export function isValidLeaveDays(days: unknown, min = 0): days is number {
  return typeof days === "number" && Number.isFinite(days) && days >= min && days <= 366 && Number.isInteger(days * 2);
}

export function isLaborLawLeaveType(type: string): type is LaborLawLeaveType {
  return Object.hasOwn(LABOR_LAW_LEAVE_LABELS, type);
}

export function validateLaborLawEntitlements(value: unknown): LaborLawEntitlements {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "INVALID_SETTING", "Labor Law Leave Entitled must be an object of leave types.");
  }
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!isLaborLawLeaveType(key)) throw new ApiError(400, "INVALID_SETTING", `Unknown labor law leave type: ${key}`);
  }
  const out = { ...DEFAULT_LABOR_LAW_ENTITLEMENTS };
  for (const key of Object.keys(out) as LaborLawLeaveType[]) {
    const days = input[key];
    if (!isValidLeaveDays(days)) {
      throw new ApiError(400, "INVALID_SETTING", `${LABOR_LAW_LEAVE_LABELS[key]} entitlement must be between 0 and 366 days in half-day steps.`);
    }
    out[key] = days;
  }
  return out;
}

export async function getLaborLawEntitlements(db: SqlDatabase): Promise<LaborLawEntitlements> {
  const row = await db.first<{ value_json: string }>("SELECT value_json FROM settings WHERE key = ?", [LABOR_LAW_LEAVE_KEY]);
  if (!row) return { ...DEFAULT_LABOR_LAW_ENTITLEMENTS };
  try {
    return validateLaborLawEntitlements({ ...DEFAULT_LABOR_LAW_ENTITLEMENTS, ...JSON.parse(row.value_json) });
  } catch {
    return { ...DEFAULT_LABOR_LAW_ENTITLEMENTS };
  }
}
