import { AttPerson, OtReq, StaffAppState, normalizePunch24h, parseKlMs } from "./staffData";

export const CLOCK_LEAD_MS = 15 * 60_000;
export const SHIFT_CLOCK_IN_LEAD_MS = 2 * 60 * 60_000;

export interface ShiftWindow { date: string; start: string; end: string; startMs: number; endMs: number }

export function addIsoDays(date: string, days: number): string {
  return new Date(Date.parse(date + "T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);
}

export function windowMs(date: string, start: string, end: string): { startMs: number; endMs: number } {
  return { startMs: parseKlMs(date, start), endMs: parseKlMs(end < start ? addIsoDays(date, 1) : date, end) };
}

export function otWindow(o: Pick<OtReq, "date" | "start" | "end">) {
  return windowMs(o.date, o.start, o.end);
}

function parseRange(label: string | undefined): { start: string; end: string } | null {
  const m = (label || "").match(/(\d{2}:\d{2})\s*[–-]\s*(\d{2}:\d{2})/);
  return m && m[1] !== m[2] ? { start: m[1], end: m[2] } : null;
}

/** The regular working shift for one staff member on one date, or null on rest, off, leave or PH days. */
export function regularShiftOn(sa: StaffAppState, person: AttPerson, date: string): ShiftWindow | null {
  const live = sa.regularShifts;
  if (live && live.uid === person.id && Math.abs(Date.parse(date) - Date.parse(live.date)) <= 86_400_000) {
    const hit = live.shifts.find((s) => s.date === date);
    return hit ? { ...hit, ...windowMs(hit.date, hit.start, hit.end) } : null;
  }
  if (sa.adminCfg.publicHolidays.some((h) => h.date === date)) return null;
  const entry = (sa.roster[person.id] || []).find((d) => d.date === date);
  let label = person.defaultShift || person.shift;
  if (entry) {
    const kind = entry.draft ? entry.publishedKind ?? entry.kind : entry.kind;
    if (kind !== "work") return null;
    label = entry.draft ? entry.publishedShift ?? entry.shift : entry.shift;
  } else if (!sa.roster[person.id]?.length && person.status === "Off") {
    return null;
  }
  const range = parseRange(label) || parseRange(person.defaultShift);
  return range ? { date, ...range, ...windowMs(date, range.start, range.end) } : null;
}

/** Client mirror of the server's OT_SHIFT_OVERLAP rule. */
export function otShiftConflict(sa: StaffAppState, person: AttPerson | undefined, date: string, start: string, end: string): string | null {
  if (!person) return null;
  const ot = windowMs(date, start, end);
  if (!Number.isFinite(ot.startMs) || !Number.isFinite(ot.endMs)) return null;
  const prev = regularShiftOn(sa, person, addIsoDays(date, -1));
  const same = regularShiftOn(sa, person, date);
  const next = regularShiftOn(sa, person, addIsoDays(date, 1));
  for (const s of [prev, same, next]) {
    if (s && ot.startMs < s.endMs && s.startMs < ot.endMs) {
      return "OT window (" + start + "–" + end + ") overlaps your regular shift (" + s.start + "–" + s.end + ")";
    }
  }
  const followsOvernight = !!prev && prev.end < prev.start && ot.startMs >= prev.endMs;
  if (same && ot.startMs < same.endMs && !followsOvernight) {
    return "OT/EOT can only start after the regular shift ends at " + same.end;
  }
  return null;
}

export function fmtClock(hhmm: string | undefined | null): string {
  const t = normalizePunch24h(hhmm);
  if (!t) return hhmm || "";
  const [h, m] = t.split(":").map(Number);
  return (h % 12 || 12) + ":" + String(m).padStart(2, "0") + " " + (h >= 12 ? "PM" : "AM");
}

export function fmtKlMs(ms: number): string {
  return fmtClock(new Date(ms + 8 * 3_600_000).toISOString().slice(11, 16));
}

export function fmtKlHhmm(ms: number): string {
  return new Date(ms + 8 * 3_600_000).toISOString().slice(11, 16);
}

export function clockInOpensAtMs(shiftStartMs: number): number {
  return shiftStartMs - SHIFT_CLOCK_IN_LEAD_MS;
}

export function shiftClockInOpen(nowMs: number, shiftStartMs: number): boolean {
  return nowMs >= clockInOpensAtMs(shiftStartMs);
}

export function scheduledShiftForClockIn(sa: StaffAppState, person: AttPerson, todayKl: string, nowMs: number): ShiftWindow | null {
  const yesterday = addIsoDays(todayKl, -1);
  const prev = regularShiftOn(sa, person, yesterday);
  if (prev && prev.end < prev.start && nowMs < prev.endMs) return prev;
  return regularShiftOn(sa, person, todayKl);
}

export function openOtSession(sa: StaffAppState, staffId: string): OtReq | undefined {
  return sa.ots.find((o) => o.staffId === staffId && !!o.otClockIn && !o.otClockOut && o.status !== "rejected" && o.status !== "cancelled" && !o.registerVoid);
}

export function shiftClockInGate(sa: StaffAppState, person: AttPerson | undefined, todayKl: string, nowMs: number): {
  otActive: boolean;
  eotActive: boolean;
  windowOpen: boolean;
  opensAtHhmm: string | null;
  shiftStartHhmm: string | null;
} {
  const openOt = person ? openOtSession(sa, person.id) : undefined;
  const shift = person ? scheduledShiftForClockIn(sa, person, todayKl, nowMs) : null;
  const windowOpen = !shift || shiftClockInOpen(nowMs, shift.startMs);
  return {
    otActive: Boolean(openOt),
    eotActive: openOt?.otType === "emergency",
    windowOpen,
    opensAtHhmm: shift && !windowOpen ? fmtKlHhmm(clockInOpensAtMs(shift.startMs)) : null,
    shiftStartHhmm: shift ? shift.start : null,
  };
}
