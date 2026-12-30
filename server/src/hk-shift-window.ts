export const HK_END_SHIFT_LEAD_MS = 60 * 60_000;
export const HK_CLOCK_OUT_LEAD_MS = 15 * 60_000;

export function isHousekeepingAttendant(user: { role?: string | null; department?: string | null }): boolean {
  return user.role === "staff" && user.department === "Housekeeping";
}

export function hkEndShiftOpensAt(shiftEndMs: number): number {
  return shiftEndMs - HK_END_SHIFT_LEAD_MS;
}

export function hkClockOutOpensAt(shiftEndMs: number): number {
  return shiftEndMs - HK_CLOCK_OUT_LEAD_MS;
}

export function hkEndShiftVisible(nowMs: number, shiftEndMs: number): boolean {
  return nowMs >= hkEndShiftOpensAt(shiftEndMs);
}

export function hkClockOutAvailable(nowMs: number, shiftEndMs: number): boolean {
  return nowMs >= hkClockOutOpensAt(shiftEndMs);
}
