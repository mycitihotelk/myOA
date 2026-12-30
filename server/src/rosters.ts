import { appendAuditLog } from "./audit-log.ts";
import { addDays, ApiError, isValidHhMm, isValidIsoDate, klParts, pad2, type SqlDatabase } from "./db.ts";
import { canAccessDepartment, canLockMonth, canManageRoster, hasRole, isAdminLike, isNonStaff, isValidDepartment, seesAllDepartments, canManageDepartment, isManagerLike } from "./rbac.ts";
import { loadHolidayMap, type HolidayMap } from "./holidays.ts";
import { getSettings } from "./notifications.ts";
import {
  cycleBoundsForPeriod,
  DEFAULT_SALARY_CUTOFF,
  parseCutoffDays,
  periodKeyForCutoffDate,
  type CutoffDays,
} from "./payroll-cutoff.ts";
import {
  type Department,
  type SessionUser,
  type UserRecord,
} from "./types.ts";

export interface RosterDayEntry {
  dayType: "W" | "R" | "PH";
  shiftCode?: string;
}

export interface ShiftRow {
  code: string;
  name: string;
  department: Department;
  start_time: string;
  end_time: string;
  break_minutes: number;
  overnight: number;
  active: number;
  created_at: string;
  updated_at: string;
}

export interface RosterRow {
  id: string;
  uid: string;
  year_month: string;
  department: Department;
  status: "draft" | "published";
  draft_days_json: string;
  published_days_json: string;
  published_by: string | null;
  published_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export async function salaryCutoffFromDb(db: SqlDatabase): Promise<CutoffDays> {
  const settings = await getSettings(db);
  return parseCutoffDays(settings.salary_cutoff, DEFAULT_SALARY_CUTOFF);
}

export function getCycleBounds(periodKey: string, cutoff: CutoffDays = DEFAULT_SALARY_CUTOFF): { periodKey: string; cycleStart: string; cycleEnd: string } {
  const m = /^(\d{4})-(\d{2})$/.exec(periodKey);
  if (!m) {
    throw new ApiError(400, "INVALID_PERIOD", "Period key must be YYYY-MM.");
  }
  const month = Number(m[2]);
  if (month < 1 || month > 12) {
    throw new ApiError(400, "INVALID_PERIOD", "Period month must be between 01 and 12.");
  }
  try {
    return cycleBoundsForPeriod(periodKey, cutoff);
  } catch (err) {
    throw new ApiError(400, "INVALID_PERIOD", err instanceof Error ? err.message : "Invalid period.");
  }
}

export function periodKeyForDate(workDate: string, cutoff: CutoffDays = DEFAULT_SALARY_CUTOFF): string {
  if (!isValidIsoDate(workDate)) throw new ApiError(400, "INVALID_DATE", "Date must be a valid YYYY-MM-DD.");
  return periodKeyForCutoffDate(workDate, cutoff);
}

export async function isDateLocked(db: SqlDatabase, workDate: string): Promise<boolean> {
  const cutoff = await salaryCutoffFromDb(db);
  const periodKey = periodKeyForDate(workDate, cutoff);
  const lock = await db.first<{ period_key: string }>(
    "SELECT period_key FROM month_locks WHERE period_key = ?",
    [periodKey],
  );
  return lock !== null;
}

export async function assertDateNotLocked(db: SqlDatabase, workDate: string): Promise<void> {
  if (await isDateLocked(db, workDate)) {
    const cutoff = await salaryCutoffFromDb(db);
    const periodKey = periodKeyForDate(workDate, cutoff);
    throw new ApiError(423, "MONTH_LOCKED", `Period ${periodKey} (${cutoff.startDay}–${cutoff.endDay} cycle) is locked.`);
  }
}

export async function lockMonthPeriod(
  db: SqlDatabase,
  actor: SessionUser,
  periodKey: string,
  now = new Date(),
): Promise<{ periodKey: string; cycleStart: string; cycleEnd: string; lockedBy: string; lockedAt: string }> {
  if (!canLockMonth(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Only HR, Admin, Superuser, or HM can lock a month period.");
  }
  const cutoff = await salaryCutoffFromDb(db);
  const bounds = getCycleBounds(periodKey, cutoff);
  const lockedAt = now.toISOString();
  await db.run(
    `INSERT INTO month_locks (period_key, cycle_start, cycle_end, locked_by, locked_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(period_key) DO UPDATE SET locked_by = excluded.locked_by, locked_at = excluded.locked_at`,
    [bounds.periodKey, bounds.cycleStart, bounds.cycleEnd, actor.uid, lockedAt],
  );
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "month_lock.lock",
    entityType: "month_lock",
    entityId: bounds.periodKey,
    details: bounds,
    at: lockedAt,
  });
  return { ...bounds, lockedBy: actor.uid, lockedAt };
}

export async function unlockMonthPeriod(
  db: SqlDatabase,
  actor: SessionUser,
  periodKey: string,
  now = new Date(),
): Promise<void> {
  if (!isAdminLike(actor) && !hasRole(actor, "hr")) {
    throw new ApiError(403, "FORBIDDEN", "Only Admin, Superuser, or HR can unlock a period.");
  }
  await db.run("DELETE FROM month_locks WHERE period_key = ?", [periodKey]);
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "month_lock.unlock",
    entityType: "month_lock",
    entityId: periodKey,
    at: now.toISOString(),
  });
}

// ============================================================================
// Shifts
// ============================================================================

export interface ShiftUpsertInput {
  code: string;
  name: string;
  department: Department;
  startTime: string;
  endTime: string;
  breakMinutes?: number;
  overnight?: boolean;
  active?: boolean;
}

function assertCanManageShiftDepartment(actor: SessionUser, department: Department, existingDepartment?: Department): void {
  if (!canManageRoster(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Not permitted to manage shifts.");
  }
  if (hasRole(actor, "hod") && !seesAllDepartments(actor)) {
    if (!canAccessDepartment(actor, department) || (existingDepartment !== undefined && !canAccessDepartment(actor, existingDepartment))) {
      throw new ApiError(403, "FORBIDDEN_DEPT", "HOD can only create or edit shifts for their own department.");
    }
  }
}

/** Create a new shift, or update an existing one (same code). active is preserved on update unless explicitly supplied. */
export async function upsertShift(
  db: SqlDatabase,
  actor: SessionUser,
  input: ShiftUpsertInput,
  now = new Date(),
): Promise<ShiftRow> {
  if (!canManageRoster(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Not permitted to manage shifts.");
  }
  const code = String(input.code ?? "").trim().toUpperCase();
  if (!code) throw new ApiError(400, "INVALID_SHIFT_CODE", "Shift code is required.");
  if (code.length > 40) throw new ApiError(400, "INVALID_SHIFT_CODE", "Shift code must be 40 characters or fewer.");
  const existing = await db.first<ShiftRow>("SELECT * FROM shifts WHERE code = ?", [code]);
  const department = (input.department ?? existing?.department ?? "") as Department;
  if (!isValidDepartment(department)) {
    throw new ApiError(400, "INVALID_DEPARTMENT", "Invalid department.");
  }
  assertCanManageShiftDepartment(actor, department, existing?.department);
  const startTime = input.startTime ?? existing?.start_time;
  const endTime = input.endTime ?? existing?.end_time;
  if (!isValidHhMm(startTime) || !isValidHhMm(endTime)) {
    throw new ApiError(400, "INVALID_SHIFT_TIME", "Shift start and end times must be valid HH:MM (00:00–23:59).");
  }
  const breakMin = input.breakMinutes ?? existing?.break_minutes ?? 60;
  if (!Number.isInteger(breakMin) || breakMin < 0 || breakMin > 240) {
    throw new ApiError(400, "INVALID_BREAK_MINUTES", "Break minutes must be an integer between 0 and 240.");
  }
  const name = String(input.name ?? existing?.name ?? "").trim();
  if (!name) throw new ApiError(400, "INVALID_SHIFT_NAME", "Shift name is required.");
  const nowIso = now.toISOString();
  if (startTime === endTime) {
    throw new ApiError(400, "INVALID_SHIFT_TIME", "Shift start and end times cannot be identical.");
  }
  const overnight =
    input.overnight ??
    (existing && input.startTime === undefined && input.endTime === undefined ? existing.overnight === 1 : endTime < startTime);
  if (input.overnight === false && endTime < startTime) {
    throw new ApiError(400, "CONTRADICTORY_SHIFT", "Shift with endTime earlier than startTime must be marked overnight.");
  }
  const [sh, sm] = startTime.split(":").map(Number);
  const [eh, em] = endTime.split(":").map(Number);
  const durMin = overnight ? (24 * 60 - (sh * 60 + sm) + (eh * 60 + em)) : ((eh * 60 + em) - (sh * 60 + sm));
  if (durMin <= 0 || breakMin >= durMin) {
    throw new ApiError(400, "INVALID_BREAK_MINUTES", "Break minutes must be less than total shift duration.");
  }
  const active = input.active === undefined ? (existing ? existing.active === 1 : true) : Boolean(input.active);

  await db.run(
    `INSERT INTO shifts (code, name, department, start_time, end_time, break_minutes, overnight, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(code) DO UPDATE SET
       name = excluded.name,
       department = excluded.department,
       start_time = excluded.start_time,
       end_time = excluded.end_time,
       break_minutes = excluded.break_minutes,
       overnight = excluded.overnight,
       active = excluded.active,
       updated_at = excluded.updated_at`,
    [code, name, department, startTime, endTime, breakMin, overnight ? 1 : 0, active ? 1 : 0, existing?.created_at ?? nowIso, nowIso],
  );
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: existing ? "shift.update" : "shift.create",
    entityType: "shift",
    entityId: code,
    details: { department, startTime, endTime, breakMinutes: breakMin, overnight, active },
    at: nowIso,
  });
  const row = await db.first<ShiftRow>("SELECT * FROM shifts WHERE code = ?", [code]);
  if (!row) throw new Error("Failed to read shift");
  return row;
}

/** Soft-deactivate a shift (active = 0). The row is kept so historical roster rows keep their shift code and times. */
export async function deactivateShift(
  db: SqlDatabase,
  actor: SessionUser,
  rawCode: string,
  now = new Date(),
): Promise<ShiftRow> {
  if (!canManageRoster(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Not permitted to manage shifts.");
  }
  const code = String(rawCode ?? "").trim().toUpperCase();
  const existing = code ? await db.first<ShiftRow>("SELECT * FROM shifts WHERE code = ?", [code]) : null;
  if (!existing) throw new ApiError(404, "SHIFT_NOT_FOUND", "Shift not found: " + code);
  assertCanManageShiftDepartment(actor, existing.department, existing.department);
  const nowIso = now.toISOString();
  if (existing.active === 1) {
    await db.run("UPDATE shifts SET active = 0, updated_at = ? WHERE code = ?", [nowIso, code]);
    await appendAuditLog(db, {
      actorId: actor.uid,
      actorRole: actor.role,
      action: "shift.deactivate",
      entityType: "shift",
      entityId: code,
      details: { department: existing.department },
      at: nowIso,
    });
  }
  const row = await db.first<ShiftRow>("SELECT * FROM shifts WHERE code = ?", [code]);
  if (!row) throw new Error("Failed to read shift");
  return row;
}

export async function listShifts(db: SqlDatabase, includeInactive = false): Promise<ShiftRow[]> {
  if (includeInactive) return db.all<ShiftRow>("SELECT * FROM shifts ORDER BY active DESC, code ASC");
  return db.all<ShiftRow>("SELECT * FROM shifts WHERE active = 1 ORDER BY code ASC");
}

// ============================================================================
// Draft & Published Rosters (never leak unpublished drafts to operational hours)
// ============================================================================

export async function saveRosterDraft(
  db: SqlDatabase,
  actor: SessionUser,
  input: { uid: string; yearMonth: string; days: Record<string, RosterDayEntry> },
  now = new Date(),
): Promise<RosterRow> {
  if (!canManageRoster(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Not permitted to edit rosters.");
  }
  const user = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [input.uid]);
  if (!user) throw new ApiError(404, "USER_NOT_FOUND", "Staff member not found.");
  if (isNonStaff(user.role)) {
    throw new ApiError(400, "NON_STAFF_USER", "Admin and Superuser accounts cannot be rostered.");
  }
  if (!canAccessDepartment(actor, user.department)) {
    throw new ApiError(403, "FORBIDDEN_DEPT", "Cannot edit roster for another department.");
  }
  getCycleBounds(input.yearMonth);
  const validDayTypes = new Set(["W", "R", "PH"]);
  const entries = Object.entries(input.days ?? {});
  for (const [dateKey, entry] of entries) {
    if (!isValidIsoDate(dateKey)) {
      throw new ApiError(400, "INVALID_ROSTER_DATE", `Invalid roster date: ${dateKey}`);
    }
    if (!entry || !validDayTypes.has(entry.dayType)) {
      throw new ApiError(400, "INVALID_DAY_TYPE", `Invalid roster dayType for ${dateKey}`);
    }
    if (entry.shiftCode) {
      const shiftExists = await db.first<{ code: string }>("SELECT code FROM shifts WHERE code = ?", [entry.shiftCode]);
      if (!shiftExists) {
        throw new ApiError(400, "UNKNOWN_SHIFT_CODE", `Unknown shift code: ${entry.shiftCode}`);
      }
    }
    await assertDateNotLocked(db, dateKey);
  }
  if (entries.length === 0) {
    const lock = await db.first<{ period_key: string }>("SELECT period_key FROM month_locks WHERE period_key = ?", [input.yearMonth]);
    if (lock) throw new ApiError(423, "MONTH_LOCKED", `Period ${input.yearMonth} is locked.`);
  }

  const nowIso = now.toISOString();
  const existing = await db.first<RosterRow>(
    "SELECT * FROM rosters WHERE uid = ? AND year_month = ?",
    [input.uid, input.yearMonth],
  );
  const mergedDraft: Record<string, RosterDayEntry> = existing
    ? { ...(JSON.parse(existing.draft_days_json) as Record<string, RosterDayEntry>), ...input.days }
    : { ...input.days };

  if (existing) {
    await db.run(
      `UPDATE rosters
       SET status = 'draft', draft_days_json = ?, version = version + 1, updated_at = ?
       WHERE id = ?`,
      [JSON.stringify(mergedDraft), nowIso, existing.id],
    );
  } else {
    const id = `${input.uid}_${input.yearMonth}`;
    await db.run(
      `INSERT INTO rosters (id, uid, year_month, department, status, draft_days_json, published_days_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'draft', ?, '{}', ?, ?)`,
      [id, input.uid, input.yearMonth, user.department, JSON.stringify(mergedDraft), nowIso, nowIso],
    );
  }

  const updated = await db.first<RosterRow>(
    "SELECT * FROM rosters WHERE uid = ? AND year_month = ?",
    [input.uid, input.yearMonth],
  );
  if (!updated) throw new Error("Failed to read roster");
  return updated;
}

export async function publishRoster(
  db: SqlDatabase,
  actor: SessionUser,
  input: { uids: string[]; yearMonth: string },
  now = new Date(),
): Promise<{ publishedCount: number }> {
  if (!canManageRoster(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Not permitted to publish rosters.");
  }
  const nowIso = now.toISOString();
  let publishedCount = 0;

  for (const uid of input.uids) {
    const row = await db.first<RosterRow>(
      "SELECT * FROM rosters WHERE uid = ? AND year_month = ?",
      [uid, input.yearMonth],
    );
    if (!row) continue;
    if (!canAccessDepartment(actor, row.department)) {
      throw new ApiError(403, "FORBIDDEN_DEPT", "Cannot publish roster for another department.");
    }
    const draftDays = JSON.parse(row.draft_days_json || "{}") as Record<string, RosterDayEntry>;
    const dateKeys = Object.keys(draftDays);
    for (const d of dateKeys) {
      await assertDateNotLocked(db, d);
    }
    if (dateKeys.length === 0) {
      const lock = await db.first<{ period_key: string }>("SELECT period_key FROM month_locks WHERE period_key = ?", [input.yearMonth]);
      if (lock) throw new ApiError(423, "MONTH_LOCKED", `Period ${input.yearMonth} is locked.`);
    }
    await db.run(
      `UPDATE rosters
       SET status = 'published', published_days_json = draft_days_json, published_by = ?, published_at = ?,
           version = version + 1, updated_at = ?
       WHERE id = ?`,
      [actor.uid, nowIso, nowIso, row.id],
    );
    publishedCount += 1;
  }

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "roster.publish",
    entityType: "roster",
    entityId: input.yearMonth,
    details: { uids: input.uids, publishedCount },
    at: nowIso,
  });

  return { publishedCount };
}

export async function bulkAssignRoster(
  db: SqlDatabase,
  actor: SessionUser,
  input: { uids: string[]; yearMonth: string; dates: string[]; dayType: "W" | "R" | "PH"; shiftCode?: string },
  now = new Date(),
): Promise<{ updatedCount: number }> {
  let updatedCount = 0;
  for (const uid of input.uids) {
    const days: Record<string, RosterDayEntry> = {};
    for (const d of input.dates) {
      days[d] = { dayType: input.dayType, shiftCode: input.shiftCode };
    }
    await saveRosterDraft(db, actor, { uid, yearMonth: input.yearMonth, days }, now);
    updatedCount += 1;
  }
  return { updatedCount };
}

export async function copyLastWeekRoster(
  db: SqlDatabase,
  actor: SessionUser,
  input: { uids: string[]; targetWeekStart: string },
  now = new Date(),
): Promise<{ copiedStaff: number }> {
  if (!canManageRoster(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Not permitted to copy rosters.");
  }
  let copiedStaff = 0;
  for (const uid of input.uids) {
    const daysByMonth = new Map<string, Record<string, RosterDayEntry>>();
    for (let i = 0; i < 7; i += 1) {
      const targetDate = addDays(input.targetWeekStart, i);
      const sourceDate = addDays(targetDate, -7);
      const srcRoster = await db.first<RosterRow>(
        "SELECT * FROM rosters WHERE uid = ? AND year_month = ?",
        [uid, sourceDate.slice(0, 7)],
      );
      if (!srcRoster) continue;
      const srcDays = JSON.parse(srcRoster.draft_days_json) as Record<string, RosterDayEntry>;
      const entry = srcDays[sourceDate];
      if (!entry) continue;
      const ym = targetDate.slice(0, 7);
      const bucket = daysByMonth.get(ym) ?? {};
      bucket[targetDate] = entry;
      daysByMonth.set(ym, bucket);
    }
    for (const [yearMonth, days] of daysByMonth.entries()) {
      await saveRosterDraft(db, actor, { uid, yearMonth, days }, now);
    }
    copiedStaff += 1;
  }
  return { copiedStaff };
}

/**
 * Resolve a staff member's effective schedule for a date.
 * - Uses ONLY published_days_json when includeDraft=false (for operational hours, reports, and staff view).
 * - Respects attendance_starts_from (returns dayType="NS") and resign_date.
 * - Applies static Malaysia National Holidays automatically (no personal moved-holiday overrides).
 */
export interface EffectiveDay {
  dayType: "W" | "R" | "PH" | "NS";
  shiftCode: string;
  holidayName: string | null;
  resigned: boolean;
}

export async function resolveEffectiveDay(
  db: SqlDatabase,
  user: UserRecord,
  date: string,
  includeDraft = false,
  preloaded?: { holidays?: HolidayMap; roster?: RosterRow | null },
): Promise<EffectiveDay> {
  if (user.resign_date && date > user.resign_date) {
    return { dayType: "NS", shiftCode: "", holidayName: null, resigned: true };
  }
  if (user.attendance_starts_from && date < user.attendance_starts_from) {
    return { dayType: "NS", shiftCode: "", holidayName: null, resigned: false };
  }

  const holidays = preloaded?.holidays ?? (await loadHolidayMap(db));
  const holiday = holidays.get(date) ?? null;
  const roster = preloaded && "roster" in preloaded
    ? preloaded.roster ?? null
    : await db.first<RosterRow>(
        "SELECT * FROM rosters WHERE uid = ? AND year_month = ?",
        [user.uid, date.slice(0, 7)],
      );
  let entry: RosterDayEntry | undefined;
  if (roster) {
    const map = includeDraft
      ? (JSON.parse(roster.draft_days_json) as Record<string, RosterDayEntry>)
      : (JSON.parse(roster.published_days_json) as Record<string, RosterDayEntry>);
    entry = map[date];
  }

  if (holiday) {
    return {
      dayType: "PH",
      shiftCode: entry?.shiftCode || user.default_shift_code || "",
      holidayName: holiday.name,
      resigned: false,
    };
  }

  if (entry) {
    return {
      dayType: entry.dayType,
      shiftCode: entry.shiftCode || user.default_shift_code || "",
      holidayName: null,
      resigned: false,
    };
  }

  // Fallback to weekly pattern (Mon=0..Sun=6)
  const dow = (new Date(`${date}T00:00:00.000Z`).getUTCDay() + 6) % 7;
  const pat = user.pattern || "WWWWWRO";
  const ch = pat[dow] || "W";
  const dayType: "W" | "R" = ch === "R" || ch === "O" ? "R" : "W";
  return {
    dayType,
    shiftCode: dayType === "W" ? user.default_shift_code || "" : "",
    holidayName: null,
    resigned: false,
  };
}


/**
 * M009: Managers (HOD, HM, HR, Admin, Superuser) can see all departments' rosters including drafts.
 * Ordinary staff can ONLY see published rosters (and never raw draft_days_json).
 */
export async function listRosters(
  db: SqlDatabase,
  actor: SessionUser,
  options: { yearMonth?: string; uid?: string; department?: string } = {},
): Promise<RosterRow[]> {
  if (options.yearMonth) getCycleBounds(options.yearMonth);
  const rows = await db.all<RosterRow>("SELECT * FROM rosters ORDER BY year_month DESC, uid ASC");
  const isMgr = isManagerLike(actor);
  const isSup = hasRole(actor, "supervisor");
  return rows
    .filter((r) => {
      if (options.yearMonth && r.year_month !== options.yearMonth) return false;
      if (options.uid && r.uid !== options.uid) return false;
      if (options.department && r.department !== options.department) return false;
      if (isMgr) return true;
      if (isSup) return r.uid === actor.uid || canManageDepartment(actor, r.department);
      // Ordinary staff: published rosters only
      return r.status === "published";
    })
    .map((r) => (isMgr || isSup ? r : { ...r, draft_days_json: "{}" }));
}

export interface EffectiveRosterDay {
  date: string;
  dayType: "W" | "R" | "PH" | "NS";
  shiftCode: string;
  shiftStart: string | null;
  shiftEnd: string | null;
  holidayName: string | null;
  source: "override" | "pattern" | "holiday" | "ns";
  calendarCode: string;
  leaveType: string | null;
  locked: boolean;
}

interface DailyShiftSnapshotRow {
  uid: string;
  work_date: string;
  calendar_code: string;
  day_type: string;
  shift_code: string;
  leave_type: string | null;
  locked_at: string;
}

interface ApprovedLeaveSpan {
  uid: string;
  leave_type: string;
  start_date: string;
  end_date: string;
}

interface LedgerShiftRow {
  uid: string;
  work_date: string;
  day_type: string;
  shift_code: string | null;
}

function calendarCodeFromResolved(
  dayType: EffectiveDay["dayType"],
  shiftCode: string,
  leaveType: string | null,
  currentShiftCode: string,
  projectCurrent: boolean,
): string {
  if (leaveType) return leaveType;
  if (dayType === "PH") return "PH";
  if (dayType === "NS") return "NS";
  if (dayType === "R") return "Off";
  if (projectCurrent) return currentShiftCode || shiftCode || "";
  return shiftCode || currentShiftCode || "";
}

async function persistDailyShiftSnapshot(
  db: SqlDatabase,
  uid: string,
  workDate: string,
  calendarCode: string,
  dayType: string,
  shiftCode: string,
  leaveType: string | null,
  lockedAt: string,
): Promise<DailyShiftSnapshotRow> {
  const insert = await db.run(
    `INSERT OR IGNORE INTO daily_shift_snapshots
      (uid, work_date, calendar_code, day_type, shift_code, leave_type, locked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [uid, workDate, calendarCode, dayType, shiftCode, leaveType, lockedAt],
  );
  if (insert.changes < 0) {
    throw new ApiError(500, "SNAPSHOT_WRITE_FAILED", "Could not lock the daily shift snapshot.");
  }
  const stored = await db.first<DailyShiftSnapshotRow>(
    "SELECT * FROM daily_shift_snapshots WHERE uid = ? AND work_date = ?",
    [uid, workDate],
  );
  if (!stored) {
    throw new ApiError(500, "SNAPSHOT_READ_FAILED", "Daily shift snapshot was not stored.");
  }
  return stored;
}

export async function lockDailyShiftSnapshots(db: SqlDatabase, now = new Date()): Promise<{ locked: number }> {
  const today = klParts(now).date;
  const yesterday = addDays(today, -1);
  const users = await db.all<UserRecord>("SELECT * FROM users WHERE active = 1 AND pending = 0");
  const holidays = await loadHolidayMap(db);
  const leaves = await db.all<ApprovedLeaveSpan>(
    "SELECT uid, leave_type, start_date, end_date FROM leave_requests WHERE status = 'approved' AND start_date <= ? AND end_date >= ?",
    [yesterday, yesterday],
  );
  const ledgers = await db.all<LedgerShiftRow>(
    "SELECT uid, work_date, day_type, shift_code FROM attendance_daily_ledger WHERE work_date = ?",
    [yesterday],
  );
  const leaveByUid = new Map(leaves.map((l) => [l.uid, l]));
  const ledgerByUid = new Map(ledgers.map((l) => [l.uid, l]));
  let locked = 0;
  for (const user of users) {
    if (isNonStaff(user.role)) continue;
    const existing = await db.first<DailyShiftSnapshotRow>(
      "SELECT * FROM daily_shift_snapshots WHERE uid = ? AND work_date = ?",
      [user.uid, yesterday],
    );
    if (existing) continue;
    const leave = leaveByUid.get(user.uid);
    const leaveType = leave && leave.start_date <= yesterday && leave.end_date >= yesterday ? leave.leave_type : null;
    const roster = await db.first<RosterRow>(
      "SELECT * FROM rosters WHERE uid = ? AND year_month = ?",
      [user.uid, yesterday.slice(0, 7)],
    );
    const eff = await resolveEffectiveDay(db, user, yesterday, false, { holidays, roster });
    const ledger = ledgerByUid.get(user.uid);
    const workedShift = ledger?.shift_code?.trim() || "";
    const calendarCode = calendarCodeFromResolved(
      leaveType ? "W" : eff.dayType,
      workedShift || eff.shiftCode,
      leaveType,
      user.default_shift_code || "",
      false,
    );
    await persistDailyShiftSnapshot(
      db,
      user.uid,
      yesterday,
      calendarCode,
      leaveType ? "LV" : (ledger?.day_type || eff.dayType),
      workedShift || eff.shiftCode || "",
      leaveType,
      now.toISOString(),
    );
    locked += 1;
  }
  return { locked };
}

export interface EffectiveRosterStaff {
  uid: string;
  name: string;
  nickname?: string;
  staffCode: string | null;
  department: Department;
  role: string;
  pattern: string;
  defaultShiftCode: string;
  status: "draft" | "published" | null;
  published: boolean;
  days: EffectiveRosterDay[];
  draftDays?: EffectiveRosterDay[];
}

function calendarMonthDates(yearMonth: string): string[] {
  const m = /^(\d{4})-(\d{2})$/.exec(yearMonth);
  if (!m) throw new ApiError(400, "INVALID_PERIOD", "yearMonth must be YYYY-MM.");
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) throw new ApiError(400, "INVALID_PERIOD", "yearMonth month must be between 01 and 12.");
  const n = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${yearMonth}-${pad2(i + 1)}`);
}

/**
 * Effective roster for every calendar day of yearMonth, for every staff member the caller may see.
 * Staff see only themselves; HOD/Supervisor see their departments; HR/HM/Admin/Superuser see everyone.
 * Managers who can edit rosters also receive draftDays (draft overrides applied).
 */
export async function listEffectiveRoster(
  db: SqlDatabase,
  actor: SessionUser,
  yearMonth: string,
  now = new Date(),
): Promise<{ yearMonth: string; dates: string[]; canEdit: boolean; staff: EffectiveRosterStaff[] }> {
  const dates = calendarMonthDates(yearMonth);
  const holidays = await loadHolidayMap(db);
  const shifts = await db.all<ShiftRow>("SELECT * FROM shifts");
  const shiftByCode = new Map(shifts.map((s) => [s.code, s]));
  const users = await db.all<UserRecord>("SELECT * FROM users WHERE active = 1 ORDER BY name ASC");
  const rosterRows = await db.all<RosterRow>("SELECT * FROM rosters WHERE year_month = ?", [yearMonth]);
  const rosterByUid = new Map(rosterRows.map((r) => [r.uid, r]));
  const canEdit = canManageRoster(actor);
  const hotelToday = klParts(now).date;
  const monthStart = dates[0];
  const monthEnd = dates[dates.length - 1];
  const approvedLeaves = await db.all<ApprovedLeaveSpan>(
    "SELECT uid, leave_type, start_date, end_date FROM leave_requests WHERE status = 'approved' AND start_date <= ? AND end_date >= ?",
    [monthEnd, monthStart],
  );
  const snapshots = await db.all<DailyShiftSnapshotRow>(
    "SELECT * FROM daily_shift_snapshots WHERE work_date >= ? AND work_date <= ?",
    [monthStart, monthEnd],
  );
  const ledgers = await db.all<LedgerShiftRow>(
    "SELECT uid, work_date, day_type, shift_code FROM attendance_daily_ledger WHERE work_date >= ? AND work_date <= ?",
    [monthStart, monthEnd],
  );
  const snapshotKey = (uid: string, date: string) => uid + "|" + date;
  const snapshotByKey = new Map(snapshots.map((s) => [snapshotKey(s.uid, s.work_date), s]));
  const ledgerByKey = new Map(ledgers.map((l) => [snapshotKey(l.uid, l.work_date), l]));
  const leaveOn = (uid: string, date: string): string | null => {
    const hit = approvedLeaves.find((l) => l.uid === uid && l.start_date <= date && l.end_date >= date);
    return hit?.leave_type ?? null;
  };

  const visible = users.filter((u) => {
    if (isNonStaff(u.role)) return false;
    if (u.uid === actor.uid) return true;
    if (seesAllDepartments(actor)) return true;
    if (hasRole(actor, "hod") || hasRole(actor, "supervisor")) return canAccessDepartment(actor, u.department);
    return false;
  });

  const build = async (u: UserRecord, includeDraft: boolean): Promise<EffectiveRosterDay[]> => {
    const roster = rosterByUid.get(u.uid) ?? null;
    const out: EffectiveRosterDay[] = [];
    let overrides: Record<string, RosterDayEntry> = {};
    if (roster) {
      try {
        overrides = JSON.parse((includeDraft ? roster.draft_days_json : roster.published_days_json) || "{}") as Record<string, RosterDayEntry>;
      } catch {
        overrides = {};
      }
    }
    for (const date of dates) {
      const eff = await resolveEffectiveDay(db, u, date, includeDraft, { holidays, roster });
      const shift = eff.shiftCode ? shiftByCode.get(eff.shiftCode) : undefined;
      const source: EffectiveRosterDay["source"] =
        eff.dayType === "NS" ? "ns" : eff.dayType === "PH" ? "holiday" : overrides[date] ? "override" : "pattern";
      const leaveType = leaveOn(u.uid, date);
      let calendarCode = calendarCodeFromResolved(eff.dayType, eff.shiftCode, leaveType, u.default_shift_code || "", date >= hotelToday);
      let locked = false;
      if (date < hotelToday) {
        let snap = snapshotByKey.get(snapshotKey(u.uid, date)) ?? null;
        if (!snap) {
          const ledger = ledgerByKey.get(snapshotKey(u.uid, date));
          const workedShift = ledger?.shift_code?.trim() || "";
          const pastCode = calendarCodeFromResolved(
            leaveType ? "W" : eff.dayType,
            workedShift || eff.shiftCode,
            leaveType,
            u.default_shift_code || "",
            false,
          );
          snap = await persistDailyShiftSnapshot(
            db,
            u.uid,
            date,
            pastCode,
            leaveType ? "LV" : (ledger?.day_type || eff.dayType),
            workedShift || eff.shiftCode || "",
            leaveType,
            now.toISOString(),
          );
          snapshotByKey.set(snapshotKey(u.uid, date), snap);
        }
        calendarCode = snap.calendar_code;
        locked = true;
      }
      out.push({
        date,
        dayType: eff.dayType,
        shiftCode: eff.shiftCode,
        shiftStart: shift?.start_time ?? null,
        shiftEnd: shift?.end_time ?? null,
        holidayName: eff.holidayName,
        source,
        calendarCode,
        leaveType,
        locked,
      });
    }
    return out;
  };

  const staff: EffectiveRosterStaff[] = [];
  for (const u of visible) {
    const row = rosterByUid.get(u.uid);
    const item: EffectiveRosterStaff = {
      uid: u.uid,
      name: u.name,
      nickname: String(u.nickname ?? "").trim(),
      staffCode: u.staff_code,
      department: u.department,
      role: u.role,
      pattern: u.pattern || "WWWWWRO",
      defaultShiftCode: u.default_shift_code || "",
      status: row ? row.status : null,
      published: !!row && (row.status === "published" || !!row.published_at),
      days: await build(u, false),
    };
    if (canEdit && canAccessDepartment(actor, u.department)) item.draftDays = await build(u, true);
    staff.push(item);
  }
  return { yearMonth, dates, canEdit, staff };
}

// ============================================================================
// Shift deactivation guard: affected staff + mandatory reassignment
// ============================================================================

export interface AffectedShiftStaff {
  uid: string;
  staffCode: string | null;
  name: string;
  nickname?: string;
  department: string;
  isDefaultShift: boolean;
  upcomingRosterEntries: number;
}

interface RosterJsonRow {
  id: string;
  uid: string;
  draft_days_json: string;
  published_days_json: string;
}

function parseRosterDays(json: string | null | undefined): Record<string, RosterDayEntry> {
  try {
    const parsed = JSON.parse(json || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, RosterDayEntry>) : {};
  } catch {
    return {};
  }
}

function entryUsesShift(entry: RosterDayEntry | undefined, code: string): boolean {
  return Boolean(entry && typeof entry.shiftCode === "string" && entry.shiftCode.trim().toUpperCase() === code);
}

/**
 * Active staff affected by deactivating a shift:
 * - active (and not past resignation) staff whose default shift is this shift, and/or
 * - active staff with this shift on a roster day >= today (Asia/Kuala_Lumpur), in draft or published roster.
 */
export async function listShiftAffectedStaff(
  db: SqlDatabase,
  rawCode: string,
  now = new Date(),
  actor?: SessionUser,
): Promise<{ code: string; today: string; affectedStaff: AffectedShiftStaff[]; upcomingRosterEntries: number }> {
  const code = String(rawCode ?? "").trim().toUpperCase();
  const shift = code ? await db.first<ShiftRow>("SELECT * FROM shifts WHERE code = ?", [code]) : null;
  if (!shift) throw new ApiError(404, "SHIFT_NOT_FOUND", "Shift not found: " + code);
  const today = klParts(now).date;
  const users = await db.all<{ uid: string; staff_code: string | null; name: string; nickname?: string | null; department: string; default_shift_code: string }>(
    `SELECT uid, staff_code, name, nickname, department, default_shift_code FROM users
     WHERE active = 1 AND (resign_date IS NULL OR resign_date = '' OR resign_date >= ?)
     ORDER BY department, name`,
    [today],
  );
  const scopedUsers = actor && !seesAllDepartments(actor) ? users.filter((u) => canManageDepartment(actor, u.department)) : users;
  const activeByUid = new Map(scopedUsers.map((u) => [u.uid, u]));
  const upcoming = new Map<string, Set<string>>();
  const rosters = await db.all<RosterJsonRow>("SELECT id, uid, draft_days_json, published_days_json FROM rosters");
  for (const r of rosters) {
    if (!activeByUid.has(r.uid)) continue;
    for (const json of [r.draft_days_json, r.published_days_json]) {
      const days = parseRosterDays(json);
      for (const [date, entry] of Object.entries(days)) {
        if (date >= today && entryUsesShift(entry, code)) {
          const set = upcoming.get(r.uid) ?? new Set<string>();
          set.add(date);
          upcoming.set(r.uid, set);
        }
      }
    }
  }
  const affected: AffectedShiftStaff[] = [];
  for (const u of scopedUsers) {
    const isDefault = String(u.default_shift_code || "").trim().toUpperCase() === code;
    const count = upcoming.get(u.uid)?.size ?? 0;
    if (isDefault || count > 0) {
      affected.push({
        uid: u.uid,
        staffCode: u.staff_code,
        name: u.name,
        nickname: String(u.nickname ?? "").trim(),
        department: u.department,
        isDefaultShift: isDefault,
        upcomingRosterEntries: count,
      });
    }
  }
  const upcomingRosterEntries = affected.reduce((n, a) => n + a.upcomingRosterEntries, 0);
  return { code, today, affectedStaff: affected, upcomingRosterEntries };
}

/**
 * Deactivate a shift, reassigning affected staff first when required.
 * - If active staff use the shift (default shift or today/upcoming roster) and no valid active
 *   replacement shift is given, throws 409 SHIFT_REASSIGN_REQUIRED with the affected staff list.
 * - With a valid replacement: moves affected active staff default shifts and all today/upcoming roster
 *   entries (draft + published, any staff) to the replacement, then sets active = 0.
 */
export async function deactivateShiftWithReassignment(
  db: SqlDatabase,
  actor: SessionUser,
  rawCode: string,
  reassignTo: string | null | undefined,
  now = new Date(),
): Promise<{ shift: ShiftRow; reassignedStaff: number; reassignedRosterEntries: number; reassignedTo: string | null }> {
  const info = await listShiftAffectedStaff(db, rawCode, now, actor);
  const code = info.code;
  const existing = (await db.first<ShiftRow>("SELECT * FROM shifts WHERE code = ?", [code]))!;
  if (!canManageRoster(actor)) throw new ApiError(403, "FORBIDDEN", "Not permitted to manage shifts.");
  assertCanManageShiftDepartment(actor, existing.department, existing.department);

  const target = String(reassignTo ?? "").trim().toUpperCase();
  let targetRow: ShiftRow | null = null;
  if (target) {
    if (target === code) {
      throw new ApiError(400, "INVALID_REASSIGN_SHIFT", "Choose a different shift to reassign staff to.");
    }
    targetRow = await db.first<ShiftRow>("SELECT * FROM shifts WHERE code = ?", [target]);
    if (!targetRow || targetRow.active !== 1) {
      throw new ApiError(400, "INVALID_REASSIGN_SHIFT", "Replacement shift " + target + " does not exist or is inactive.");
    }
  }
  if (info.affectedStaff.length > 0 && !targetRow) {
    throw new ApiError(
      409,
      "SHIFT_REASSIGN_REQUIRED",
      info.affectedStaff.length + " active staff member(s) are assigned to shift " + code + ". Reassign them to another active shift before deactivating.",
      { affectedStaff: info.affectedStaff, upcomingRosterEntries: info.upcomingRosterEntries, shiftCode: code },
    );
  }

  const today = info.today;
  const nowIso = now.toISOString();
  let reassignedStaff = 0;
  let reassignedRosterEntries = 0;
  if (targetRow) {
    // Default shifts: affected active staff, plus any inactive staff still pointing at the old shift.
    // M037 + M247: Only update users within actor's authorized department scope and bump version
    const deptScopeSql = seesAllDepartments(actor) ? "" : " AND department = ?";
    const deptScopeParams = seesAllDepartments(actor) ? [] : [existing.department];
    const res = await db.run(
      `UPDATE users SET default_shift_code = ?, version = version + 1, updated_at = ?
       WHERE UPPER(TRIM(default_shift_code)) = ?${deptScopeSql}`,
      [targetRow.code, nowIso, code, ...deptScopeParams],
    );
    reassignedStaff = info.affectedStaff.filter((a) => a.isDefaultShift).length;
    void res;
    // Today/upcoming roster entries in both draft and published JSON.
    // M037: Respect department scope AND month locks when reassigning roster entries
    const lockedRows = await db.all<{ period_key: string }>("SELECT period_key FROM month_locks");
    const lockedPeriods = new Set(lockedRows.map((x) => x.period_key));
    const salaryCutoff = await salaryCutoffFromDb(db);
    const rosters = seesAllDepartments(actor)
      ? await db.all<RosterJsonRow>("SELECT id, uid, draft_days_json, published_days_json FROM rosters")
      : await db.all<RosterJsonRow>("SELECT id, uid, draft_days_json, published_days_json FROM rosters WHERE department = ?", [existing.department]);
    for (const r of rosters) {
      let changed = false;
      const rewrite = (json: string): string => {
        const days = parseRosterDays(json);
        let local = false;
        for (const [date, entry] of Object.entries(days)) {
          if (date >= today && entryUsesShift(entry, code)) {
            if (lockedPeriods.has(periodKeyForDate(date, salaryCutoff))) continue;
            days[date] = { ...entry, shiftCode: targetRow!.code };
            local = true;
            reassignedRosterEntries += 1;
          }
        }
        if (local) changed = true;
        return local ? JSON.stringify(days) : json;
      };
      const draft = rewrite(r.draft_days_json);
      const published = rewrite(r.published_days_json);
      if (changed) {
        await db.run("UPDATE rosters SET draft_days_json = ?, published_days_json = ?, version = version + 1, updated_at = ? WHERE id = ?", [draft, published, nowIso, r.id]);
      }
    }
  }
  const shift = await deactivateShift(db, actor, code, now);
  if (targetRow) {
    await appendAuditLog(db, {
      actorId: actor.uid,
      actorRole: actor.role,
      action: "shift.reassign_on_deactivate",
      entityType: "shift",
      entityId: code,
      details: { reassignedTo: targetRow.code, reassignedStaff, reassignedRosterEntries, affectedStaff: info.affectedStaff.map((a) => a.staffCode || a.uid) },
      at: nowIso,
    });
  }
  return { shift, reassignedStaff, reassignedRosterEntries, reassignedTo: targetRow ? targetRow.code : null };
}
