export const HK_END_SHIFT_LEAD_MS = 60 * 60_000;
export const HK_CLOCK_OUT_LEAD_MS = 15 * 60_000;

export function isHkAttendantRole(role: string | undefined | null): boolean {
  return role === "attendant" || role === "night_hk";
}

export function hkEndShiftVisible(nowMs: number, shiftEndMs: number): boolean {
  return nowMs >= shiftEndMs - HK_END_SHIFT_LEAD_MS;
}

export function hkClockOutAvailable(nowMs: number, shiftEndMs: number): boolean {
  return nowMs >= shiftEndMs - HK_CLOCK_OUT_LEAD_MS;
}
