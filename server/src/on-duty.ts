import { addDays, ApiError, isValidHhMm, klParts } from "./db.ts";
import { windowBoundsUtc } from "./ot.ts";
import { hasRole } from "./rbac.ts";
import type { SqlAdapter } from "./framework/db.ts";
import type { RequestContext } from "./framework/context.ts";
import { preferredStaffName, type SessionUser, type UserRecord } from "./types.ts";

const LIVE_WINDOW_MS = 5 * 60 * 1000;
const APPROVED_OT = new Set(["approved", "auto_approved"]);

export interface OnDutyPerson {
  userId: string;
  displayName: string;
  role: string;
  department: string;
  type: "shift" | "ot" | "shift+ot";
  shiftCode: string | null;
  shiftWindow: string | null;
  otWindow: string | null;
  clockStatus: "clocked_in" | "scheduled" | "on_ot";
  isClockedIn: boolean;
}

export interface OnDutyDepartment {
  department: string;
  onDutyCount: number;
  otCount: number;
  staff: OnDutyPerson[];
}

export interface OnDutySnapshot {
  at: string;
  atMytDate: string;
  atMytTime: string;
  live: boolean;
  compareAt: string | null;
  totalOnDuty: number;
  totalOnOt: number;
  departments: OnDutyDepartment[];
  staff: OnDutyPerson[];
  cameOnDuty: OnDutyPerson[];
  wentOffDuty: OnDutyPerson[];
}

interface ShiftRow {
  code: string;
  start_time: string;
  end_time: string;
  overnight: number;
  active: number;
}

interface RosterRow {
  uid: string;
  published_days_json: string;
}

interface OtRow {
  uid: string;
  work_date: string;
  start_time: string;
  end_time: string;
  status: string;
  ot_clock_in_at: string | null;
  ot_clock_out_at: string | null;
}

interface LedgerRow {
  uid: string;
  work_date: string;
  clock_in_at: string | null;
  clock_out_at: string | null;
}

interface RosterDay {
  dayType?: string;
  shiftCode?: string;
}

interface DutyAcc {
  user: UserRecord;
  shiftCode: string | null;
  shiftWindow: string | null;
  otWindow: string | null;
  onShift: boolean;
  onOt: boolean;
  shiftClockedIn: boolean;
  otClockedIn: boolean;
}

export function canViewOnDuty(actor: SessionUser): boolean {
  return hasRole(actor, "hod") || hasRole(actor, "hm") || hasRole(actor, "admin") || hasRole(actor, "superuser");
}

const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const MIN_TIMESTAMP_YEAR = 2000;
const MAX_TIMESTAMP_YEAR = 2100;

function parseIsoTimestamp(raw: string | null, fallback: Date, label: string): Date {
  if (raw == null || raw.trim() === "") return fallback;
  const trimmed = raw.trim();
  const match = ISO_TIMESTAMP_RE.exec(trimmed);
  if (!match) {
    throw new ApiError(400, "INVALID_TIMESTAMP", label + " must be a valid ISO timestamp.");
  }
  const year = Number(match[1]);
  if (year < MIN_TIMESTAMP_YEAR || year > MAX_TIMESTAMP_YEAR) {
    throw new ApiError(400, "INVALID_TIMESTAMP", label + " must be a valid ISO timestamp.");
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    throw new ApiError(400, "INVALID_TIMESTAMP", label + " must be a valid ISO timestamp.");
  }
  const parsed = new Date(ms);
  if (!Number.isFinite(parsed.getTime())) {
    throw new ApiError(400, "INVALID_TIMESTAMP", label + " must be a valid ISO timestamp.");
  }
  try {
    klParts(parsed);
  } catch (err) {
    console.error("on_duty.timestamp_kl_parts_failed", label, err instanceof Error ? err.message : String(err));
    throw new ApiError(400, "INVALID_TIMESTAMP", label + " must be a valid ISO timestamp.");
  }
  return parsed;
}

function formatWindow(start: string, end: string): string {
  return start + "–" + end;
}

function inWindow(atMs: number, startMs: number, endMs: number): boolean {
  return atMs >= startMs && atMs < endMs;
}

function parsePublishedDays(raw: string, uid: string): Record<string, RosterDay> {
  try {
    const parsed = JSON.parse(raw || "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.error("on_duty.roster_days_invalid", uid);
      return {};
    }
    return parsed as Record<string, RosterDay>;
  } catch (err) {
    console.error("on_duty.roster_days_parse_failed", uid, err instanceof Error ? err.message : String(err));
    return {};
  }
}

function userIsActiveOn(user: UserRecord, mytDate: string): boolean {
  if (user.active !== 1) return false;
  if (user.pending === 1) return false;
  if (user.resign_date && mytDate > user.resign_date) return false;
  if (user.attendance_starts_from && mytDate < user.attendance_starts_from) return false;
  if (user.role === "admin" || user.role === "superuser") return false;
  return true;
}

function ensureAcc(map: Map<string, DutyAcc>, user: UserRecord): DutyAcc {
  const existing = map.get(user.uid);
  if (existing) return existing;
  const created: DutyAcc = {
    user,
    shiftCode: null,
    shiftWindow: null,
    otWindow: null,
    onShift: false,
    onOt: false,
    shiftClockedIn: false,
    otClockedIn: false,
  };
  map.set(user.uid, created);
  return created;
}

function toPerson(acc: DutyAcc, live: boolean): OnDutyPerson {
  const type: OnDutyPerson["type"] = acc.onShift && acc.onOt ? "shift+ot" : acc.onOt ? "ot" : "shift";
  const isClockedIn = live && (acc.shiftClockedIn || acc.otClockedIn);
  let clockStatus: OnDutyPerson["clockStatus"] = "scheduled";
  if (live && acc.shiftClockedIn) clockStatus = "clocked_in";
  else if (acc.onOt || (live && acc.otClockedIn)) clockStatus = "on_ot";
  else if (live && acc.shiftClockedIn) clockStatus = "clocked_in";
  const department = String(acc.user.department || "").trim() || "Unassigned";
  return {
    userId: acc.user.uid,
    displayName: preferredStaffName(acc.user) || acc.user.uid,
    role: acc.user.role,
    department,
    type,
    shiftCode: acc.shiftCode,
    shiftWindow: acc.shiftWindow,
    otWindow: acc.otWindow,
    clockStatus,
    isClockedIn,
  };
}

async function loadDutyAt(
  sql: SqlAdapter,
  tenantId: string,
  at: Date,
  now: Date,
): Promise<OnDutyPerson[]> {
  const atMs = at.getTime();
  const live = Math.abs(atMs - now.getTime()) <= LIVE_WINDOW_MS;
  const kl = klParts(at);
  const prevDate = addDays(kl.date, -1);
  const liveKl = klParts(now);
  const liveYesterday = addDays(liveKl.date, -1);

  const users = await sql.query<UserRecord>(
    `SELECT * FROM users
     WHERE active = 1 AND pending = 0
       AND (
         uid IN (SELECT uid FROM rosters WHERE tenant_id = ?)
         OR uid IN (SELECT uid FROM ot_requests WHERE tenant_id = ?)
         OR uid IN (SELECT uid FROM attendance_daily_ledger WHERE tenant_id = ?)
       )`,
    [tenantId, tenantId, tenantId],
  );
  const usersByUid = new Map(users.map((user) => [user.uid, user]));

  const shifts = await sql.query<ShiftRow>(
    "SELECT code, start_time, end_time, overnight, active FROM shifts WHERE tenant_id = ?",
    [tenantId],
  );
  const shiftsByCode = new Map(shifts.map((shift) => [shift.code, shift]));

  const rosterMonths = [...new Set([kl.date.slice(0, 7), prevDate.slice(0, 7)])];
  const rosterPlaceholders = rosterMonths.map(() => "?").join(", ");
  const rosters = await sql.query<RosterRow>(
    `SELECT uid, published_days_json FROM rosters WHERE tenant_id = ? AND year_month IN (${rosterPlaceholders})`,
    [tenantId, ...rosterMonths],
  );
  const rosterByUid = new Map<string, Record<string, RosterDay>>();
  for (const roster of rosters) {
    const days = parsePublishedDays(roster.published_days_json, roster.uid);
    const existing = rosterByUid.get(roster.uid) ?? {};
    rosterByUid.set(roster.uid, { ...existing, ...days });
  }

  const otRows = await sql.query<OtRow>(
    `SELECT uid, work_date, start_time, end_time, status, ot_clock_in_at, ot_clock_out_at
     FROM ot_requests
     WHERE tenant_id = ? AND work_date IN (?, ?) AND status IN ('approved', 'auto_approved')`,
    [tenantId, prevDate, kl.date],
  );

  const ledgers = await sql.query<LedgerRow>(
    `SELECT uid, work_date, clock_in_at, clock_out_at
     FROM attendance_daily_ledger
     WHERE tenant_id = ? AND clock_in_at IS NOT NULL AND clock_out_at IS NULL`,
    [tenantId],
  );

  const duty = new Map<string, DutyAcc>();

  const considerShift = (uid: string, workDate: string) => {
    const user = usersByUid.get(uid);
    if (!user || !userIsActiveOn(user, kl.date)) {
      if (!user) console.error("on_duty.roster_user_missing", uid, tenantId);
      return;
    }
    const days = rosterByUid.get(uid);
    if (!days) {
      console.error("on_duty.roster_missing_for_shift_check", uid, workDate);
      return;
    }
    const entry = days[workDate];
    if (!entry) return;
    if (entry.dayType !== "W" && entry.dayType !== "PH") return;
    const shiftCode = String(entry.shiftCode || user.default_shift_code || "").trim();
    if (!shiftCode) {
      console.error("on_duty.shift_code_missing", uid, workDate);
      return;
    }
    const shift = shiftsByCode.get(shiftCode);
    if (!shift) {
      console.error("on_duty.shift_missing", tenantId, shiftCode, uid);
      return;
    }
    if (!isValidHhMm(shift.start_time) || !isValidHhMm(shift.end_time) || shift.start_time === shift.end_time) {
      console.error("on_duty.shift_window_invalid", tenantId, shiftCode, shift.start_time, shift.end_time);
      return;
    }
    const overnight = shift.overnight === 1 || shift.end_time < shift.start_time;
    if (workDate === prevDate && !overnight) return;
    const bounds = windowBoundsUtc(workDate, shift.start_time, shift.end_time);
    if (!inWindow(atMs, bounds.startMs, bounds.endMs)) return;
    const acc = ensureAcc(duty, user);
    acc.onShift = true;
    acc.shiftCode = shiftCode;
    acc.shiftWindow = formatWindow(shift.start_time, shift.end_time);
  };

  for (const uid of rosterByUid.keys()) {
    considerShift(uid, kl.date);
    considerShift(uid, prevDate);
  }

  for (const ot of otRows) {
    if (!APPROVED_OT.has(ot.status)) {
      console.error("on_duty.ot_status_skipped", ot.uid, ot.status);
      continue;
    }
    const user = usersByUid.get(ot.uid);
    if (!user || !userIsActiveOn(user, kl.date)) {
      if (!user) console.error("on_duty.ot_user_missing", ot.uid, tenantId);
      continue;
    }
    if (!isValidHhMm(ot.start_time) || !isValidHhMm(ot.end_time) || ot.start_time === ot.end_time) {
      console.error("on_duty.ot_window_invalid", ot.uid, ot.work_date, ot.start_time, ot.end_time);
      continue;
    }
    const bounds = windowBoundsUtc(ot.work_date, ot.start_time, ot.end_time);
    const coversAt = inWindow(atMs, bounds.startMs, bounds.endMs);
    const openOtPunch = Boolean(ot.ot_clock_in_at && !ot.ot_clock_out_at);
    if (!coversAt && !(live && openOtPunch)) continue;
    const acc = ensureAcc(duty, user);
    acc.onOt = true;
    acc.otWindow = formatWindow(ot.start_time, ot.end_time);
    if (live && openOtPunch) acc.otClockedIn = true;
  }

  if (live) {
    for (const ledger of ledgers) {
      if (ledger.work_date !== liveKl.date && ledger.work_date !== liveYesterday) {
        console.error("on_duty.stale_open_ledger_skipped", ledger.uid, ledger.work_date, liveKl.date);
        continue;
      }
      const user = usersByUid.get(ledger.uid);
      if (!user || !userIsActiveOn(user, kl.date)) {
        if (!user) console.error("on_duty.ledger_user_missing", ledger.uid, tenantId);
        continue;
      }
      const acc = ensureAcc(duty, user);
      acc.shiftClockedIn = true;
      if (!acc.onShift && !acc.onOt) acc.onShift = true;
    }
    const openOt = await sql.query<OtRow>(
      `SELECT uid, work_date, start_time, end_time, status, ot_clock_in_at, ot_clock_out_at
       FROM ot_requests
       WHERE tenant_id = ? AND ot_clock_in_at IS NOT NULL AND ot_clock_out_at IS NULL`,
      [tenantId],
    );
    for (const ot of openOt) {
      const user = usersByUid.get(ot.uid);
      if (!user || !userIsActiveOn(user, kl.date)) {
        if (!user) console.error("on_duty.open_ot_user_missing", ot.uid, tenantId);
        continue;
      }
      const acc = ensureAcc(duty, user);
      acc.onOt = true;
      acc.otClockedIn = true;
      if (!acc.otWindow && isValidHhMm(ot.start_time) && isValidHhMm(ot.end_time)) {
        acc.otWindow = formatWindow(ot.start_time, ot.end_time);
      }
    }
  }

  return [...duty.values()]
    .map((acc) => toPerson(acc, live))
    .sort((a, b) => a.department.localeCompare(b.department) || a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId));
}

function groupByDepartment(staff: OnDutyPerson[]): OnDutyDepartment[] {
  const groups = new Map<string, OnDutyPerson[]>();
  for (const person of staff) {
    const list = groups.get(person.department) ?? [];
    list.push(person);
    groups.set(person.department, list);
  }
  return [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([department, people]) => ({
      department,
      onDutyCount: people.length,
      otCount: people.filter((person) => person.type === "ot" || person.type === "shift+ot").length,
      staff: people,
    }));
}

export async function getOnDutySnapshot(
  sql: SqlAdapter,
  ctx: RequestContext,
  actor: SessionUser,
  query: { at?: string | null; compareAt?: string | null },
  now: Date,
): Promise<OnDutySnapshot> {
  if (!canViewOnDuty(actor)) {
    throw new ApiError(403, "FORBIDDEN", "On Duty is available to managers, Hotel Manager, Admin, and Superuser.");
  }
  if (!ctx.tenantId) {
    throw new ApiError(400, "TENANT_REQUIRED", "Tenant context is required.");
  }
  const at = parseIsoTimestamp(query.at ?? null, now, "at");
  const compareAt = query.compareAt ? parseIsoTimestamp(query.compareAt, now, "compareAt") : null;
  const staff = await loadDutyAt(sql, ctx.tenantId, at, now);
  const previous = compareAt ? await loadDutyAt(sql, ctx.tenantId, compareAt, now) : [];
  const currentIds = new Set(staff.map((person) => person.userId));
  const previousIds = new Set(previous.map((person) => person.userId));
  const kl = klParts(at);
  return {
    at: at.toISOString(),
    atMytDate: kl.date,
    atMytTime: kl.time,
    live: Math.abs(at.getTime() - now.getTime()) <= LIVE_WINDOW_MS,
    compareAt: compareAt ? compareAt.toISOString() : null,
    totalOnDuty: staff.length,
    totalOnOt: staff.filter((person) => person.type === "ot" || person.type === "shift+ot").length,
    departments: groupByDepartment(staff),
    staff,
    cameOnDuty: compareAt ? staff.filter((person) => !previousIds.has(person.userId)) : [],
    wentOffDuty: compareAt ? previous.filter((person) => !currentIds.has(person.userId)) : [],
  };
}
