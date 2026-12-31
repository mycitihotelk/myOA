import { appendAuditLog, batchWithAudit } from "./audit-log.ts";
import { addDays, ApiError, isValidIsoDate, klParts, type SqlDatabase, type SqlStatement } from "./db.ts";
import { getLaborLawEntitlements, isLaborLawLeaveType, LABOR_LAW_LEAVE_LABELS, type LaborLawLeaveType } from "./labor-law-leave.ts";
import { canGiveHmFinalApproval, canManageDepartment, canViewStatutoryLeaveEntitlements, hasRole, isAdminLike, hasRoleInDepartment, isManagerLike, isNonStaff, parseUserRoles } from "./rbac.ts";
import { periodKeyForDate, salaryCutoffFromDb } from "./rosters.ts";
import { defaultOpsScope, omitTenantId, sqlFromScope, type OpsTenantScope } from "./framework/ops-scope.ts";
import { preferredStaffName, type SessionUser, type UserRecord } from "./types.ts";
import { countLeaveDays, inclusiveCalendarDays, leaveDaysInYear, loadHolidayDateSet } from "./leave-days.ts";

export type LeaveType = "AL" | "MC" | "HOSP" | "EL" | "UL" | "ML" | "PL" | "CL" | "MRL" | "PH_LIEU";
const VALID_LEAVE_TYPES = new Set<string>(["AL", "MC", "HOSP", "EL", "UL", "ML", "PL", "CL", "MRL", "PH_LIEU"]);
const ALLOWED_MC_MIMES = new Set<string>(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "application/pdf"]);
const MAX_LEAVE_RANGE_DAYS = 180;

export interface LeaveRequestRow {
  id: string;
  uid: string;
  department: string;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  half_day: "AM" | "PM" | null;
  days: number;
  status: "pending_hod" | "pending_hm" | "pending_hr" | "approved" | "rejected" | "cancelled";
  hod_by: string | null;
  hod_at: string | null;
  hm_by: string | null;
  hm_at: string | null;
  hr_by: string | null;
  hr_at: string | null;
  mc_r2_key: string | null;
  reason: string;
  version: number;
  created_at: string;
  updated_at: string;
  is_backdated?: number;
  approver_name?: string;
  approver_role?: "HOD" | "HM" | "HR";
  waiting_since?: string;
  statutory_check?: StatutoryCheck;
}

export interface StatutoryCheck {
  leaveType: LaborLawLeaveType | "MRL";
  label: string;
  used: number;
  applied: number;
  entitled: number;
}

export interface LeaveBalanceSummary {
  uid: string;
  year: number;
  al: { entitlement: number; currentYear: number; carryForward: number; used: number; pendingHoldback: number; available: number };
  mc: { entitlement: number; used: number; pendingHoldback: number; available: number };
  hosp: { entitlement: number; used: number; pendingHoldback: number; available: number };
  ml: { entitlement: number; used: number; pendingHoldback: number; available: number };
  pl: { entitlement: number; used: number; pendingHoldback: number; available: number };
  cl: { entitlement: number; used: number; pendingHoldback: number; available: number };
  mrl: { entitlement: number; used: number; pendingHoldback: number; available: number };
  el: { used: number; pendingHoldback: number };
}

export function isUnconfirmedCarryForward(user: UserRecord, year: number): boolean {
  return year === 2027 && (user.al_carry_forward_confirmed ?? 0) !== 1;
}

export function exposedCarryForward(user: UserRecord): number | null {
  if ((user.al_carry_forward_confirmed ?? 0) !== 1 && user.al_carry_forward_year === 2027) return null;
  return user.al_carry_forward ?? 0;
}

function daysInYear(startDate: string, endDate: string, halfDay: string | null, year: number, leaveType: string, holidays: ReadonlySet<string>): number {
  return leaveDaysInYear(startDate, endDate, halfDay, year, leaveType, holidays);
}

function storedDaysInYear(
  row: { start_date: string; end_date: string; half_day: string | null; days: number; leave_type: string },
  year: number,
  holidays: ReadonlySet<string>,
): number {
  const startYear = Number(row.start_date.slice(0, 4));
  const endYear = Number(row.end_date.slice(0, 4));
  if (endYear < year || startYear > year) return 0;
  if (startYear === year && endYear === year) return Number(row.days) || 0;
  const total = countLeaveDays(row.start_date, row.end_date, row.half_day, row.leave_type, holidays);
  const inYear = daysInYear(row.start_date, row.end_date, row.half_day, year, row.leave_type, holidays);
  if (total <= 0) return inYear;
  return Math.round(((Number(row.days) || 0) * inYear / total) * 10) / 10;
}

/** M124: Single-query month-lock check across a date range instead of 1 query per day. */
export async function assertRangeNotLocked(db: SqlDatabase, startDate: string, endDate: string, scope: OpsTenantScope = defaultOpsScope()): Promise<void> {
  const lockedRows = await sqlFromScope(db, scope).query<{ period_key: string }>("SELECT period_key FROM month_locks WHERE tenant_id = ?", [scope.tenantId]);
  if (lockedRows.length === 0) return;
  const lockedSet = new Set(lockedRows.map((r) => r.period_key));
  const checked = new Set<string>();
  const cutoff = await salaryCutoffFromDb(db);
  let cursor = startDate;
  while (cursor <= endDate) {
    const periodKey = periodKeyForDate(cursor, cutoff);
    if (!checked.has(periodKey)) {
      checked.add(periodKey);
      if (lockedSet.has(periodKey)) {
        throw new ApiError(423, "MONTH_LOCKED", `Period ${periodKey} is locked. Unlock it first to modify records.`);
      }
    }
    cursor = addDays(cursor, 1);
  }
}

// M023: Serialize concurrent leave applications per (db, uid) to prevent balance/overlap races
const leaveUserQueues = new WeakMap<SqlDatabase, Map<string, Promise<unknown>>>();
async function withLeaveUserLock<T>(db: SqlDatabase, uid: string, fn: () => Promise<T>): Promise<T> {
  let map = leaveUserQueues.get(db);
  if (!map) {
    map = new Map();
    leaveUserQueues.set(db, map);
  }
  const prev = map.get(uid) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => { release = resolve; });
  map.set(uid, prev.then(() => next, () => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

/** Available leave is never clamped: overdrawn balances stay negative for year-end deduction or carry-over. */
export function carriedForwardFor(user: UserRecord, year: number, currentYear: number, nextYearDeduction: number | undefined): number {
  if (isUnconfirmedCarryForward(user, year)) return nextYearDeduction ? -nextYearDeduction : 0;
  const storedYear = user.al_carry_forward_year ?? currentYear;
  if (storedYear === year) return user.al_carry_forward ?? 0;
  return nextYearDeduction ? -nextYearDeduction : 0;
}

export function annualUsageInYear(rows: ReadonlyArray<Pick<LeaveRequestRow, "leave_type" | "status" | "start_date" | "end_date" | "half_day" | "days">>, year: number, holidays: ReadonlySet<string> = new Set()): number {
  let used = 0;
  for (const r of rows) {
    if ((r.leave_type === "AL" || r.leave_type === "EL") && r.status === "approved") used += storedDaysInYear(r, year, holidays);
  }
  return used;
}

export async function getLeaveBalances(db: SqlDatabase, uid: string, year?: number, now = new Date(), scope: OpsTenantScope = defaultOpsScope()): Promise<LeaveBalanceSummary> {
  const sql = sqlFromScope(db, scope);
  const user = await sql.queryOne<UserRecord>("SELECT * FROM users WHERE uid = ?", [uid]);
  if (!user) throw new ApiError(404, "USER_NOT_FOUND", "User not found.");

  const currentYear = Number(klParts(now).date.slice(0, 4));
  const targetYear = year ?? currentYear;
  const deduction = await sql.queryOne<{ days_settled: number }>(
    "SELECT days_settled FROM leave_year_end_settlements WHERE tenant_id = ? AND uid = ? AND closing_year = ? AND option = 'deduct_next_year'",
    [scope.tenantId, uid, targetYear - 1],
  );
  const carryForward = carriedForwardFor(user, targetYear, currentYear, deduction?.days_settled);
  const consolidated = user.al_entitlement + carryForward;
  const laborLaw = await getLaborLawEntitlements(db);
  const holidays = await loadHolidayDateSet(db);
  const yearStart = `${targetYear}-01-01`;
  const yearEnd = `${targetYear}-12-31`;

  // M114: Fetch any leave overlapping the target year, then apportion exact days in targetYear
  const rows = await sql.query<{ leave_type: LeaveType; status: string; start_date: string; end_date: string; half_day: string | null; days: number }>(
    `SELECT leave_type, status, start_date, end_date, half_day, days FROM leave_requests
     WHERE tenant_id = ? AND uid = ? AND status NOT IN ('rejected','cancelled')
       AND start_date <= ? AND end_date >= ?`,
    [scope.tenantId, uid, yearEnd, yearStart],
  );

  const tally = (type: LeaveType) => {
    let used = 0;
    let pendingHoldback = 0;
    for (const r of rows) {
      if (r.leave_type !== type) continue;
      const d = storedDaysInYear(r, targetYear, holidays);
      if (r.status === "approved") used += d;
      else pendingHoldback += d;
    }
    return { used, pendingHoldback };
  };

  const el = tally("EL");
  const alOnly = tally("AL");
  const al = { used: alOnly.used + el.used, pendingHoldback: alOnly.pendingHoldback + el.pendingHoldback };
  const mc = tally("MC");
  const hosp = tally("HOSP");
  const ml = tally("ML");
  const pl = tally("PL");
  const cl = tally("CL");
  const mrl = tally("MRL");
  const mlEnt = user.maternity_entitlement ?? laborLaw.ML;
  const plEnt = user.paternity_entitlement ?? laborLaw.PL;
  const clEnt = user.compassionate_entitlement ?? laborLaw.CL;
  const mrlEnt = user.marriage_entitlement ?? 3;

  return {
    uid,
    year: targetYear,
    al: {
      entitlement: consolidated,
      currentYear: user.al_entitlement,
      carryForward,
      used: al.used,
      pendingHoldback: al.pendingHoldback,
      available: consolidated - al.used - al.pendingHoldback,
    },
    mc: {
      entitlement: laborLaw.MC,
      used: mc.used,
      pendingHoldback: mc.pendingHoldback,
      available: laborLaw.MC - mc.used - mc.pendingHoldback,
    },
    hosp: {
      entitlement: laborLaw.HOSP,
      used: hosp.used,
      pendingHoldback: hosp.pendingHoldback,
      available: laborLaw.HOSP - hosp.used - hosp.pendingHoldback,
    },
    ml: {
      entitlement: mlEnt,
      used: ml.used,
      pendingHoldback: ml.pendingHoldback,
      available: mlEnt - ml.used - ml.pendingHoldback,
    },
    pl: {
      entitlement: plEnt,
      used: pl.used,
      pendingHoldback: pl.pendingHoldback,
      available: plEnt - pl.used - pl.pendingHoldback,
    },
    cl: {
      entitlement: clEnt,
      used: cl.used,
      pendingHoldback: cl.pendingHoldback,
      available: clEnt - cl.used - cl.pendingHoldback,
    },
    mrl: {
      entitlement: mrlEnt,
      used: mrl.used,
      pendingHoldback: mrl.pendingHoldback,
      available: mrlEnt - mrl.used - mrl.pendingHoldback,
    },
    el,
  };
}

/**
 * M008 + M156:
 * - Managers (HOD, HM, HR, Admin, Superuser) can see all departments (per owner rule).
 * - Supervisors see own + managed department.
 * - Ordinary staff see ONLY their own leave applications (uid = actor.uid).
 * - Filtering is applied in SQL BEFORE LIMIT.
 */
export const LEAVE_LIST_DEFAULT_LIMIT = 1000;
export const LEAVE_LIST_MAX_LIMIT = 2000;

export async function listLeaveRequests(
  db: SqlDatabase,
  actor: SessionUser,
  options: { status?: string; department?: string; uid?: string; pendingOnly?: boolean; month?: string; leaveType?: string; limit?: number } = {},
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<LeaveRequestRow[]> {
  const where: string[] = ["tenant_id = ?"];
  const params: unknown[] = [scope.tenantId];
  const limit = options.limit ?? LEAVE_LIST_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > LEAVE_LIST_MAX_LIMIT) {
    throw new ApiError(400, "INVALID_LIMIT", `limit must be an integer from 1 to ${LEAVE_LIST_MAX_LIMIT}.`);
  }
  if (options.month) {
    if (!/^\d{4}-\d{2}$/.test(options.month) || !isValidIsoDate(options.month + "-01")) {
      throw new ApiError(400, "INVALID_MONTH", "month must be YYYY-MM.");
    }
    where.push("start_date <= ? AND end_date >= ?");
    params.push(options.month + "-31", options.month + "-01");
  }
  if (options.leaveType) {
    if (!VALID_LEAVE_TYPES.has(options.leaveType)) {
      throw new ApiError(400, "INVALID_LEAVE_TYPE", `Invalid leave type: ${options.leaveType}`);
    }
    where.push("leave_type = ?");
    params.push(options.leaveType);
  }

  if (options.pendingOnly) {
    where.push("status IN ('pending_hod','pending_hm','pending_hr')");
  }
  if (options.status) {
    where.push("status = ?");
    params.push(options.status);
  }
  if (options.department) {
    where.push("department = ?");
    params.push(options.department);
  }
  if (options.uid) {
    where.push("uid = ?");
    params.push(options.uid);
  }

  if (!isManagerLike(actor)) {
    if (hasRole(actor, "supervisor")) {
      where.push("(uid = ? OR department = ?)");
      params.push(actor.uid, actor.department);
    } else {
      // M008: Ordinary staff can ONLY read their own leave applications
      where.push("uid = ?");
      params.push(actor.uid);
    }
  }

  const query = `SELECT * FROM leave_requests ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC LIMIT ?`;
  const all = await sqlFromScope(db, scope).query<LeaveRequestRow>(query, [...params, limit]);
  const rows = isManagerLike(actor)
    ? all
    : hasRole(actor, "supervisor")
    ? all.filter((r) => r.uid === actor.uid || canManageDepartment(actor, r.department))
    : all.filter((r) => r.uid === actor.uid);
  const withApprovers = await withCurrentApprover(db, rows);
  const checked = canViewStatutoryLeaveEntitlements(actor) ? await withStatutoryChecks(db, withApprovers, scope) : withApprovers;
  return checked.map((row) => omitTenantId(row as unknown as Record<string, unknown>) as unknown as LeaveRequestRow);
}

async function withStatutoryChecks(db: SqlDatabase, rows: LeaveRequestRow[], scope: OpsTenantScope = defaultOpsScope()): Promise<LeaveRequestRow[]> {
  const targets = rows.filter((r) => r.status.startsWith("pending_") && (isLaborLawLeaveType(r.leave_type) || r.leave_type === "MRL"));
  if (targets.length === 0) return rows;
  const entitled = await getLaborLawEntitlements(db);
  const approved = await sqlFromScope(db, scope).query<LeaveRequestRow>(
    "SELECT * FROM leave_requests WHERE tenant_id = ? AND status = 'approved' AND leave_type IN ('MC','HOSP','ML','PL','CL','MRL')",
    [scope.tenantId],
  );
  const applicants = await db.all<UserRecord>("SELECT * FROM users");
  const byUid = new Map(applicants.map((u) => [u.uid, u]));
  const holidays = await loadHolidayDateSet(db);
  return rows.map((r) => {
    const type = r.leave_type;
    if (!r.status.startsWith("pending_") || (!isLaborLawLeaveType(type) && type !== "MRL")) return r;
    const year = Number(r.start_date.slice(0, 4));
    let used = 0;
    for (const a of approved) {
      if (a.uid === r.uid && a.leave_type === type) used += storedDaysInYear(a, year, holidays);
    }
    const applicant = byUid.get(r.uid);
    const quota = type === "MRL"
      ? (applicant?.marriage_entitlement ?? 3)
      : type === "ML"
        ? (applicant?.maternity_entitlement ?? entitled.ML)
        : type === "PL"
          ? (applicant?.paternity_entitlement ?? entitled.PL)
          : type === "CL"
            ? (applicant?.compassionate_entitlement ?? entitled.CL)
            : entitled[type];
    const label = type === "MRL" ? "MRL" : LABOR_LAW_LEAVE_LABELS[type];
    return { ...r, statutory_check: { leaveType: type, label, used, applied: r.days, entitled: quota } };
  });
}

async function withCurrentApprover(db: SqlDatabase, rows: LeaveRequestRow[]): Promise<LeaveRequestRow[]> {
  if (!rows.some((r) => r.status.startsWith("pending_"))) return rows;
  const staff = (await db.all<UserRecord>("SELECT * FROM users WHERE active = 1 ORDER BY name ASC"))
    .map((u) => ({ rec: u, subj: { role: u.role, department: u.department, roles: parseUserRoles(u) } }));
  const pick = (r: LeaveRequestRow, role: "hod" | "hm" | "hr") => {
    const matches = staff.filter(({ rec, subj }) => rec.uid !== r.uid && (
      role === "hod" ? hasRoleInDepartment(subj, "hod", r.department)
      : role === "hm" ? hasRole(subj, "hm") || (hasRole(subj, "admin") && rec.can_act_as_hm === 1)
      : hasRole(subj, "hr")));
    return (matches.find(({ rec }) => rec.role === role) ?? matches[0])?.rec;
  };
  return rows.map((r) => {
    const role = r.status === "pending_hod" ? "hod" : r.status === "pending_hm" ? "hm" : r.status === "pending_hr" ? "hr" : null;
    if (!role) return r;
    const approver = pick(r, role);
    return {
      ...r,
      approver_name: preferredStaffName(approver),
      approver_role: role.toUpperCase() as "HOD" | "HM" | "HR",
      waiting_since: role === "hod" ? r.created_at : r.hod_at ?? r.created_at,
    };
  });
}

export async function applyLeave(
  db: SqlDatabase,
  actor: SessionUser,
  input: {
    targetUid?: string;
    leaveType: LeaveType;
    startDate: string;
    endDate: string;
    halfDay?: "AM" | "PM" | null;
    days?: number;
    mcR2Key?: string | null;
    reason?: string;
  },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<LeaveRequestRow> {
  const sql = sqlFromScope(db, scope);
  const targetUid = input.targetUid?.trim() && input.targetUid.trim() !== actor.uid ? input.targetUid.trim() : actor.uid;


  if (targetUid !== actor.uid) {
    if (!isManagerLike(actor)) {
      throw new ApiError(403, "FORBIDDEN", "Only managers may submit leave on behalf of another employee.");
    }
  } else if (isNonStaff(actor)) {
    throw new ApiError(403, "NON_STAFF_USER", "Admin and Superuser accounts do not apply for staff leave.");
  }

  const applicant = targetUid === actor.uid
    ? await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [actor.uid])
    : await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [targetUid]);
  if (!applicant) throw new ApiError(404, "USER_NOT_FOUND", "Applicant not found.");
  if (targetUid !== actor.uid && input.leaveType === "EL" && !canManageDepartment(actor, applicant.department)) {
    throw new ApiError(403, "FORBIDDEN_DEPT", "Cannot submit Emergency Leave for another department.");
  }

  if (!VALID_LEAVE_TYPES.has(input.leaveType)) {
    throw new ApiError(400, "INVALID_LEAVE_TYPE", `Invalid leave type: ${String(input.leaveType)}`);
  }
  if (!isValidIsoDate(input.startDate) || !isValidIsoDate(input.endDate)) {
    throw new ApiError(400, "INVALID_DATE", "startDate and endDate must be valid YYYY-MM-DD dates.");
  }
  if (input.endDate < input.startDate) {
    throw new ApiError(400, "INVALID_DATE_RANGE", "endDate cannot be earlier than startDate.");
  }
  const hotelToday = klParts(now).date;
  const isBackdated = input.startDate < hotelToday || input.endDate < hotelToday;
  if (isBackdated && !hasRole(actor, "hr")) {
    throw new ApiError(400, "PAST_LEAVE_DATE", "Leave cannot be applied for dates before today.");
  }
  const calendarDays = inclusiveCalendarDays(input.startDate, input.endDate);
  if (calendarDays > MAX_LEAVE_RANGE_DAYS) {
    throw new ApiError(400, "LEAVE_RANGE_TOO_LONG", `Leave range cannot exceed ${MAX_LEAVE_RANGE_DAYS} days.`);
  }
  if (input.halfDay && input.halfDay !== "AM" && input.halfDay !== "PM") {
    throw new ApiError(400, "INVALID_HALF_DAY", "halfDay must be 'AM', 'PM', or null.");
  }
  if (input.halfDay && input.startDate !== input.endDate) {
    throw new ApiError(400, "INVALID_HALF_DAY", "Half-day leave must have matching startDate and endDate.");
  }

  await assertRangeNotLocked(db, input.startDate, input.endDate, scope);

  const holidays = await loadHolidayDateSet(db);
  const serverDays = countLeaveDays(input.startDate, input.endDate, input.halfDay ?? null, input.leaveType, holidays);
  if (serverDays <= 0) {
    throw new ApiError(400, "LEAVE_NO_WORKING_DAYS", "Leave range has no working days after excluding Sundays and public holidays.");
  }
  if (input.days !== undefined) {
    if (!Number.isFinite(input.days) || input.days <= 0) {
      throw new ApiError(400, "INVALID_DAYS", "Leave days must be greater than zero.");
    }
    if (input.days < serverDays) {
      throw new ApiError(400, "UNDERDECLARED_DAYS", `Declared days (${input.days}) is less than date range (${serverDays} days).`);
    }
  }

  // M022: Strict MC/HOSP proof validation (ownership, non-empty content, allowed MIME)
  let verifiedMcKey: string | null = null;
  if (input.leaveType === "MC" || input.leaveType === "HOSP") {
    const key = input.mcR2Key?.trim() ?? "";
    if (!key) {
      throw new ApiError(400, "MC_PROOF_REQUIRED", "Medical Certificate attachment is mandatory for MC and Hospitalization leave.");
    }
    const att = await db.first<{ key: string; uid: string; content_type: string; size_bytes: number; data_base64: string }>(
      "SELECT key, uid, content_type, size_bytes, data_base64 FROM attachments WHERE key = ?",
      [key],
    );
    if (!att) {
      throw new ApiError(400, "INVALID_MC_PROOF", "Referenced Medical Certificate attachment does not exist. Please upload it first.");
    }
    if (att.uid !== targetUid && !isManagerLike(actor)) {
      throw new ApiError(403, "INVALID_MC_PROOF_OWNER", "Medical Certificate attachment must belong to the applicant.");
    }
    if (!att.data_base64 || att.data_base64.trim().length === 0 || Number(att.size_bytes ?? 0) <= 0) {
      throw new ApiError(400, "EMPTY_MC_PROOF", "Medical Certificate attachment cannot be empty.");
    }
    const mime = String(att.content_type || "").toLowerCase().split(";")[0].trim();
    if (!ALLOWED_MC_MIMES.has(mime)) {
      throw new ApiError(400, "INVALID_MC_PROOF_TYPE", `Unsupported MC proof file type '${mime}'. Allowed: JPEG, PNG, WebP, HEIC, PDF.`);
    }
    verifiedMcKey = att.key;
  }

  // M023: Serialize overlap + balance checks + insert per applicant
  return withLeaveUserLock(db, targetUid, async () => {
    const overlaps = await sql.query<LeaveRequestRow>(
      `SELECT * FROM leave_requests
       WHERE tenant_id = ? AND uid = ? AND status NOT IN ('rejected', 'cancelled')
         AND start_date <= ? AND end_date >= ?`,
      [scope.tenantId, targetUid, input.endDate, input.startDate],
    );
    for (const ov of overlaps) {
      if (!input.halfDay || !ov.half_day || ov.half_day === input.halfDay) {
        throw new ApiError(409, "OVERLAPPING_LEAVE", `Overlaps with existing ${ov.leave_type} request (${ov.start_date} to ${ov.end_date}).`);
      }
    }

    // M114: Check entitlement per calendar year for cross-year ranges
    const startYear = Number(input.startDate.slice(0, 4));
    const endYear = Number(input.endDate.slice(0, 4));
    for (let yr = startYear; yr <= endYear; yr++) {
      const yrDays = daysInYear(input.startDate, input.endDate, input.halfDay ?? null, yr, input.leaveType, holidays);
      if (yrDays <= 0) continue;
      const checkDays = startYear === endYear ? Math.max(yrDays, input.days ?? yrDays) : yrDays;
      const balances = await getLeaveBalances(db, targetUid, yr, now, scope);
      if (input.leaveType === "AL" && checkDays > balances.al.available) {
        throw new ApiError(409, "INSUFFICIENT_AL_BALANCE", `Insufficient Annual Leave balance for ${yr} (available: ${balances.al.available} days).`);
      }
      if (input.leaveType === "MC" && checkDays > balances.mc.available) {
        throw new ApiError(409, "INSUFFICIENT_MC_BALANCE", `Insufficient MC balance for ${yr} (available: ${balances.mc.available} days).`);
      }
      if (input.leaveType === "HOSP" && checkDays > balances.hosp.available) {
        throw new ApiError(409, "INSUFFICIENT_HOSP_BALANCE", `Insufficient Hospitalization balance for ${yr} (available: ${balances.hosp.available} days).`);
      }
      if (input.leaveType === "ML" && checkDays > balances.ml.available) {
        throw new ApiError(409, "INSUFFICIENT_ML_BALANCE", `Insufficient Maternity Leave balance for ${yr} (available: ${balances.ml.available} days).`);
      }
      if (input.leaveType === "PL" && checkDays > balances.pl.available) {
        throw new ApiError(409, "INSUFFICIENT_PL_BALANCE", `Insufficient Paternity Leave balance for ${yr} (available: ${balances.pl.available} days).`);
      }
      if (input.leaveType === "CL" && checkDays > balances.cl.available) {
        throw new ApiError(409, "INSUFFICIENT_CL_BALANCE", `Insufficient Compassionate Leave balance for ${yr} (available: ${balances.cl.available} days).`);
      }
      if (input.leaveType === "MRL" && checkDays > balances.mrl.available) {
        throw new ApiError(409, "INSUFFICIENT_MRL_BALANCE", `Insufficient Marriage Leave balance for ${yr} (available: ${balances.mrl.available} days).`);
      }
    }

    const id = crypto.randomUUID();
    const nowIso = now.toISOString();
    const initialStatus = isBackdated || applicant.role === "hod" ? "pending_hm" : "pending_hod";

    await batchWithAudit(
      db,
      [
        {
          sql: `INSERT INTO leave_requests
            (id, tenant_id, uid, department, leave_type, start_date, end_date, half_day, days, status, mc_r2_key, reason, created_at, updated_at, is_backdated)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          params: [
            id,
            scope.tenantId,
            targetUid,
            applicant.department,
            input.leaveType,
            input.startDate,
            input.endDate,
            input.halfDay ?? null,
            serverDays,
            initialStatus,
            verifiedMcKey,
            input.reason?.trim() ?? "",
            nowIso,
            nowIso,
            isBackdated ? 1 : 0,
          ],
        },
      ],
      {
        actorId: actor.uid,
        actorRole: actor.role,
        action: "leave.apply",
        entityType: "leave_request",
        entityId: id,
        details: { uid: targetUid, leaveType: input.leaveType, startDate: input.startDate, endDate: input.endDate, days: serverDays, isBackdated },
        at: nowIso,
      },
    );

    const saved = await sql.queryOne<LeaveRequestRow>("SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
    if (!saved) throw new Error("Failed to read leave request");
    return omitTenantId((await withCurrentApprover(db, [saved]))[0] as unknown as Record<string, unknown>) as unknown as LeaveRequestRow;
  });
}

/**
 * Approval chain: HOD -> HM/HR.
 * - M024: Optimistic version + status concurrency guard.
 * - M115: Atomic leave approval + unstarted OT cancellation in one DB batch.
 * - M256: HR approvals recorded in hr_by/hr_at (never hm_by/hm_at).
 */
export async function decideLeave(
  db: SqlDatabase,
  actor: SessionUser,
  leaveId: string,
  decision: "approve" | "reject",
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<{ leave: LeaveRequestRow; cancelledOtIds: string[] }> {
  const sql = sqlFromScope(db, scope);
  const row = await sql.queryOne<LeaveRequestRow>("SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?", [leaveId, scope.tenantId]);
  if (!row) throw new ApiError(404, "LEAVE_NOT_FOUND", "Leave request not found.");

  if (actor.role === "supervisor" && !hasRole(actor, "hod") && !hasRole(actor, "hr") && !canGiveHmFinalApproval(actor)) {
    throw new ApiError(403, "SUPERVISOR_CANNOT_APPROVE_LEAVE", "Supervisors are not permitted to approve or reject leave (including Emergency Leave).");
  }
  if (row.leave_type === "EL" && hasRole(actor, "supervisor") && !isManagerLike(actor)) {
    throw new ApiError(403, "SUPERVISOR_CANNOT_APPROVE_LEAVE", "Supervisors are not permitted to approve or reject Emergency Leave.");
  }
  if (row.uid === actor.uid && decision === "approve") {
    throw new ApiError(403, "SELF_APPROVAL_FORBIDDEN", "You cannot approve your own leave request.");
  }
  if ((row.is_backdated ?? 0) === 1 && !canGiveHmFinalApproval(actor)) {
    throw new ApiError(403, "HM_APPROVAL_REQUIRED", "Only the Hotel Manager can approve or reject backdated leave.");
  }

  await assertRangeNotLocked(db, row.start_date, row.end_date, scope);

  const nowIso = now.toISOString();
  let cancelledOtIds: string[] = [];

  const prepareOtCancellation = async (): Promise<{ stmts: SqlStatement[]; ids: string[] }> => {
    const ots = await sql.query<{ id: string; work_date: string }>(
      `SELECT id, work_date FROM ot_requests
       WHERE tenant_id = ? AND uid = ? AND work_date >= ? AND work_date <= ?
         AND status IN ('pending_hod', 'pending_hm', 'approved', 'auto_approved')
         AND ot_clock_in_at IS NULL`,
      [scope.tenantId, row.uid, row.start_date, row.end_date],
    );
    const stmts: SqlStatement[] = [];
    const ids: string[] = [];
    for (const ot of ots) {
      stmts.push({
        sql: "UPDATE ot_requests SET status = 'cancelled', version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND ot_clock_in_at IS NULL",
        params: [nowIso, ot.id, scope.tenantId],
      });
      stmts.push({
        sql: `INSERT INTO notifications (id, uid, kind, title, body, ref_type, ref_id, created_at)
              VALUES (?, ?, 'ot_cancelled_by_leave', 'OT Cancelled (Leave Approved)', ?, 'ot_request', ?, ?)`,
        params: [
          crypto.randomUUID(),
          row.uid,
          `Your unstarted OT on ${ot.work_date} was automatically cancelled due to approved ${row.leave_type}.`,
          ot.id,
          nowIso,
        ],
      });
      ids.push(ot.id);
    }
    return { stmts, ids };
  };

  if (decision === "reject") {
    if (!["pending_hod", "pending_hm", "pending_hr"].includes(row.status)) {
      throw new ApiError(409, "INVALID_LEAVE_STATE", `Cannot reject leave in status '${row.status}'.`);
    }
    if (hasRole(actor, "hr") || canGiveHmFinalApproval(actor)) {
      // allowed across departments
    } else if (hasRole(actor, "hod")) {
      if (!canManageDepartment(actor, row.department)) {
        throw new ApiError(403, "FORBIDDEN_DEPT", "Cannot reject leave for another department.");
      }
    } else {
      throw new ApiError(403, "FORBIDDEN", "Not permitted to reject leave.");
    }
    const res = await sql.execute(
      "UPDATE leave_requests SET status = 'rejected', version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = ? AND version = ?",
      [nowIso, leaveId, scope.tenantId, row.status, row.version],
    );
    if (res.changes !== 1) {
      throw new ApiError(409, "CONCURRENT_MODIFICATION", "Leave request was modified by another request. Please refresh.");
    }
  } else if (row.status === "pending_hod") {
    if (hasRole(actor, "hr") || canGiveHmFinalApproval(actor)) {
      // M256: Record HR approval in hr_by/hr_at when actor is HR without HM final approval
      const useHrCols = hasRole(actor, "hr") && !canGiveHmFinalApproval(actor);
      const fieldBy = useHrCols ? "hr_by" : "hm_by";
      const fieldAt = useHrCols ? "hr_at" : "hm_at";
      const otCancel = await prepareOtCancellation();
      // M024 + M115: Optimistic lock check + atomic batch
      const preCheck = await sql.execute(
        `UPDATE leave_requests SET status = 'approved', ${fieldBy} = ?, ${fieldAt} = ?, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'pending_hod' AND version = ?`,
        [actor.uid, nowIso, nowIso, leaveId, scope.tenantId, row.version],
      );
      if (preCheck.changes !== 1) {
        throw new ApiError(409, "CONCURRENT_MODIFICATION", "Leave request was modified by another request.");
      }
      if (otCancel.stmts.length > 0) {
        await db.batch(otCancel.stmts);
      }
      cancelledOtIds = otCancel.ids;
    } else if (hasRole(actor, "hod")) {
      if (!canManageDepartment(actor, row.department)) {
        throw new ApiError(403, "FORBIDDEN_DEPT", "Cannot approve leave for another department.");
      }
      const res = await sql.execute(
        "UPDATE leave_requests SET status = 'pending_hm', hod_by = ?, hod_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'pending_hod' AND version = ?",
        [actor.uid, nowIso, nowIso, leaveId, scope.tenantId, row.version],
      );
      if (res.changes !== 1) {
        throw new ApiError(409, "CONCURRENT_MODIFICATION", "Leave request was modified by another request.");
      }
    } else {
      throw new ApiError(403, "HM_APPROVAL_REQUIRED", "Only HOD (own dept), HR, Hotel Manager, Superuser, or Admin + HM can approve leave.");
    }
  } else if (row.status === "pending_hm" || row.status === "pending_hr") {
    if (!hasRole(actor, "hr") && !canGiveHmFinalApproval(actor)) {
      throw new ApiError(403, "HM_APPROVAL_REQUIRED", "Only Hotel Manager, HR, Superuser, or Admin + HM can grant final leave approval.");
    }
    const useHrCols = hasRole(actor, "hr") && !canGiveHmFinalApproval(actor);
    const fieldBy = useHrCols ? "hr_by" : "hm_by";
    const fieldAt = useHrCols ? "hr_at" : "hm_at";
    const otCancel = await prepareOtCancellation();
    const res = await sql.execute(
      `UPDATE leave_requests SET status = 'approved', ${fieldBy} = ?, ${fieldAt} = ?, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = ? AND version = ?`,
      [actor.uid, nowIso, nowIso, leaveId, scope.tenantId, row.status, row.version],
    );
    if (res.changes !== 1) {
      throw new ApiError(409, "CONCURRENT_MODIFICATION", "Leave request was modified by another request.");
    }
    if (otCancel.stmts.length > 0) {
      await db.batch(otCancel.stmts);
    }
    cancelledOtIds = otCancel.ids;
  } else {
    throw new ApiError(409, "INVALID_LEAVE_STATE", `Cannot decide leave in status '${row.status}'.`);
  }

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: `leave.${decision}`,
    entityType: "leave_request",
    entityId: leaveId,
    details: { leaveType: row.leave_type, cancelledOtIds },
    at: nowIso,
  });

  const updated = await sql.queryOne<LeaveRequestRow>("SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?", [leaveId, scope.tenantId]);
  if (!updated) throw new Error("Failed to read updated leave");
  return { leave: omitTenantId(updated as unknown as Record<string, unknown>) as unknown as LeaveRequestRow, cancelledOtIds };
}

export function isPastApprovedLeave(row: Pick<LeaveRequestRow, "status" | "start_date">, now: Date): boolean {
  return row.status === "approved" && row.start_date <= klParts(now).date;
}

export async function cancelLeave(db: SqlDatabase, actor: SessionUser, leaveId: string, now = new Date(), scope: OpsTenantScope = defaultOpsScope()): Promise<LeaveRequestRow> {
  const sql = sqlFromScope(db, scope);
  const row = await sql.queryOne<LeaveRequestRow>("SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?", [leaveId, scope.tenantId]);
  if (!row) throw new ApiError(404, "LEAVE_NOT_FOUND", "Leave request not found.");
  const hm = canGiveHmFinalApproval(actor);
  const allowed = row.uid === actor.uid || hm || hasRole(actor, "hr") || isAdminLike(actor) || hasRoleInDepartment(actor, "hod", row.department);
  if (!allowed) throw new ApiError(403, "FORBIDDEN", "Not permitted to cancel this leave.");
  if (row.status === "rejected" || row.status === "cancelled") {
    throw new ApiError(409, "INVALID_LEAVE_STATE", `Cannot cancel leave in status '${row.status}'.`);
  }
  if (isPastApprovedLeave(row, now) && (!hm || row.uid === actor.uid)) {
    throw new ApiError(403, "PAST_LEAVE_LOCKED", "Past approved leave cannot be cancelled. The HR Manager must request deletion for Hotel Manager approval.");
  }
  await assertRangeNotLocked(db, row.start_date, row.end_date, scope);
  const nowIso = now.toISOString();
  const res = await sql.execute(
    "UPDATE leave_requests SET status = 'cancelled', version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = ? AND version = ?",
    [nowIso, leaveId, scope.tenantId, row.status, row.version],
  );
  if (res.changes !== 1) throw new ApiError(409, "CONCURRENT_MODIFICATION", "Leave request was modified by another request.");
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "leave.cancel",
    entityType: "leave_request",
    entityId: leaveId,
    details: { uid: row.uid, leaveType: row.leave_type, days: row.days, previousStatus: row.status },
    at: nowIso,
  });
  const updated = await sql.queryOne<LeaveRequestRow>("SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?", [leaveId, scope.tenantId]);
  if (!updated) throw new Error("Failed to read cancelled leave");
  return omitTenantId(updated as unknown as Record<string, unknown>) as unknown as LeaveRequestRow;
}
