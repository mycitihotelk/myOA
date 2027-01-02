import { ApiError, isValidIsoDate, type SqlDatabase } from "./db.ts";
import { canAccessDepartment, hasRole, isNonStaff, seesAllDepartments } from "./rbac.ts";
import { getCycleBounds, salaryCutoffFromDb } from "./rosters.ts";
import { getSettings } from "./notifications.ts";
import { defaultOpsScope, omitTenantIdRows, sqlFromScope, type OpsTenantScope } from "./framework/ops-scope.ts";
import { preferredStaffName, type SessionUser, type UserRecord } from "./types.ts";

export interface OperationalHoursRow {
  uid: string;
  staffCode: string;
  name: string;
  department: string;
  role: string;
  daysWorked: number;
  normalShiftHours: number;
  ot15Hours: number;
  ot20Hours: number;
  ot30Hours: number;
  totalOtHours: number;
  lateCount: number;
  totalLateMinutes: number;
  flags: string[];
}

/**
 * Operational Hours report across any date range (excluding non-staff admin/superuser).
 * Operational hours only — zero payroll calculations or labels.
 * Includes OT-only days and Q9 configurable daily/monthly OT limit flags.
 */
export async function getOperationalHoursReport(
  db: SqlDatabase,
  actor: SessionUser,
  input: { fromDate: string; toDate: string; department?: string },
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<{
  fromDate: string;
  toDate: string;
  rows: OperationalHoursRow[];
  filename: string;
}> {
  if (!isValidIsoDate(input.fromDate) || !isValidIsoDate(input.toDate) || input.fromDate > input.toDate) {
    throw new ApiError(400, "INVALID_DATE_RANGE", "fromDate and toDate must be valid YYYY-MM-DD dates with fromDate <= toDate.");
  }

  const settings = await getSettings(db);
  const maxDailyHours = Number(settings.max_daily_hours ?? 12);
  const maxMonthlyOtHours = Number(settings.max_monthly_ot_hours ?? 104);

  const isSelfOnly = !seesAllDepartments(actor) && !hasRole(actor, "hod") && !hasRole(actor, "supervisor");
  // M158: Scope SQL query to actor.uid for ordinary employees instead of loading hotel-wide data
  const users = isSelfOnly
    ? await db.all<UserRecord>("SELECT * FROM users WHERE uid = ?", [actor.uid])
    : await db.all<UserRecord>("SELECT * FROM users ORDER BY department ASC, name ASC");
  const eligibleUsers = users.filter((u) => {
    if (isNonStaff(u.role)) return false;
    if (input.department && u.department !== input.department) return false;
    if (isSelfOnly) return u.uid === actor.uid;
    return canAccessDepartment(actor, u.department);
  });

  const ledgerRows = await sqlFromScope(db, scope).query<{
    uid: string;
    work_date: string;
    normal_shift_hours: number;
    verified_ot_hours: number;
    ot_multiplier: number;
    late_minutes: number;
    clock_in_at: string | null;
    gps_flagged: number;
  }>(
    `SELECT uid, work_date, normal_shift_hours, verified_ot_hours, ot_multiplier, late_minutes, clock_in_at, gps_flagged
     FROM attendance_daily_ledger
     WHERE tenant_id = ? AND work_date >= ? AND work_date <= ?${isSelfOnly ? " AND uid = ?" : ""}`,
    isSelfOnly ? [scope.tenantId, input.fromDate, input.toDate, actor.uid] : [scope.tenantId, input.fromDate, input.toDate],
  );

  const byUid = new Map<string, typeof ledgerRows>();
  for (const r of ledgerRows) {
    const arr = byUid.get(r.uid) ?? [];
    arr.push(r);
    byUid.set(r.uid, arr);
  }

  const rows: OperationalHoursRow[] = eligibleUsers.map((u) => {
    const list = byUid.get(u.uid) ?? [];
    let daysWorked = 0;
    let normalShiftHours = 0;
    let ot15Hours = 0;
    let ot20Hours = 0;
    let ot30Hours = 0;
    let lateCount = 0;
    let totalLateMinutes = 0;
    const flags = new Set<string>();

    const otByMonth = new Map<string, number>();
    for (const r of list) {
      // M128: Count OT-only days in daysWorked as well
      if (r.clock_in_at || r.normal_shift_hours > 0 || r.verified_ot_hours > 0) daysWorked += 1;
      const ym = r.work_date.slice(0, 7);
      otByMonth.set(ym, (otByMonth.get(ym) ?? 0) + r.verified_ot_hours);
      normalShiftHours += r.normal_shift_hours;
      if (r.ot_multiplier >= 3.0) ot30Hours += r.verified_ot_hours;
      else if (r.ot_multiplier >= 2.0) ot20Hours += r.verified_ot_hours;
      else ot15Hours += r.verified_ot_hours;
      if (r.late_minutes > 0) {
        lateCount += 1;
        totalLateMinutes += r.late_minutes;
      }
      if (r.normal_shift_hours + r.verified_ot_hours > maxDailyHours) {
        flags.add("exceeds_max_daily_hours");
      }
      if (r.gps_flagged === 1) {
        flags.add("gps_review_required");
      }
    }

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const totalOtHours = round2(ot15Hours + ot20Hours + ot30Hours);
    // M129: Check monthly OT limit per calendar month rather than across an arbitrary multi-month range
    for (const monthOt of otByMonth.values()) {
      if (round2(monthOt) > maxMonthlyOtHours) {
        flags.add("exceeds_max_monthly_ot");
        break;
      }
    }

    return {
      uid: u.uid,
      staffCode: u.staff_code ?? u.uid,
      name: preferredStaffName(u),
      nickname: String(u.nickname ?? "").trim(),
      department: u.department,
      role: u.role,
      daysWorked,
      normalShiftHours: round2(normalShiftHours),
      ot15Hours: round2(ot15Hours),
      ot20Hours: round2(ot20Hours),
      ot30Hours: round2(ot30Hours),
      totalOtHours,
      lateCount,
      totalLateMinutes,
      flags: Array.from(flags),
    };
  });

  return {
    fromDate: input.fromDate,
    toDate: input.toDate,
    rows,
    filename: `myoa-operational-hours-${input.fromDate}-to-${input.toDate}.csv`,
  };
}

function neutralizeCsvFormula(s: string): string {
  if (/^[=+\-@\t\r]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

export function formatOperationalHoursCsv(rows: OperationalHoursRow[]): string {
  const header = [
    "StaffCode",
    "Name",
    "Department",
    "Role",
    "DaysWorked",
    "NormalShiftHours",
    "OT_1.5x_Hours",
    "OT_2.0x_Hours",
    "OT_3.0x_Hours",
    "TotalOTHours",
    "LateCount",
    "TotalLateMinutes",
    "Flags",
  ].join(",");

  const esc = (v: unknown) => {
    const raw = String(v ?? "");
    const safe = neutralizeCsvFormula(raw);
    return safe.includes(",") || safe.includes('"') || safe.includes("\n")
      ? `"${safe.replace(/"/g, '""')}"`
      : safe;
  };

  const lines = rows.map((r) =>
    [
      r.staffCode,
      r.name,
      r.department,
      r.role,
      r.daysWorked,
      r.normalShiftHours,
      r.ot15Hours,
      r.ot20Hours,
      r.ot30Hours,
      r.totalOtHours,
      r.lateCount,
      r.totalLateMinutes,
      r.flags.join(";"),
    ]
      .map(esc)
      .join(","),
  );
  return [header, ...lines].join("\n") + "\n";
}

export function periodKeyFromSearch(searchParams: URLSearchParams): string {
  return String(searchParams.get("period") || searchParams.get("yearMonth") || "").trim();
}

export async function resolveRegisterDateRange(
  db: SqlDatabase,
  searchParams: URLSearchParams,
): Promise<{ fromDate: string; toDate: string; periodKey: string }> {
  const fromDate = String(searchParams.get("from") || "").trim();
  const toDate = String(searchParams.get("to") || "").trim();
  const periodKey = periodKeyFromSearch(searchParams);
  if (fromDate && toDate) return { fromDate, toDate, periodKey };
  if (!periodKey) {
    throw new ApiError(400, "INVALID_DATE_RANGE", "from/to or period (or yearMonth) is required.");
  }
  const cutoff = await salaryCutoffFromDb(db);
  const bounds = getCycleBounds(periodKey, cutoff);
  return { fromDate: bounds.cycleStart, toDate: bounds.cycleEnd, periodKey };
}

async function listPeriodLedgers(
  db: SqlDatabase,
  actor: SessionUser,
  fromDate: string,
  toDate: string,
  department: string | undefined,
  scope: OpsTenantScope,
) {
  const isSelfOnly = !seesAllDepartments(actor) && !hasRole(actor, "hod") && !hasRole(actor, "supervisor");
  const rows = omitTenantIdRows(await sqlFromScope(db, scope).query<Record<string, unknown>>(
    `SELECT l.*, u.department AS department, u.role AS role
     FROM attendance_daily_ledger l
     JOIN users u ON u.uid = l.uid
     WHERE l.tenant_id = ? AND l.work_date >= ? AND l.work_date <= ?${isSelfOnly ? " AND l.uid = ?" : ""}
     ORDER BY l.work_date ASC, l.uid ASC`,
    isSelfOnly ? [scope.tenantId, fromDate, toDate, actor.uid] : [scope.tenantId, fromDate, toDate],
  ));
  return rows.filter((r) => {
    const dept = String(r.department || "");
    if (department && dept !== department) return false;
    if (isSelfOnly) return r.uid === actor.uid;
    return canAccessDepartment(actor, dept);
  });
}

export async function getMonthlyOperationalHours(
  db: SqlDatabase,
  actor: SessionUser,
  periodKey: string,
  department?: string,
  scope: OpsTenantScope = defaultOpsScope(),
) {
  const cutoff = await salaryCutoffFromDb(db);
  const bounds = getCycleBounds(periodKey, cutoff);
  const report = await getOperationalHoursReport(db, actor, {
    fromDate: bounds.cycleStart,
    toDate: bounds.cycleEnd,
    department,
  }, scope);
  const ledgers = await listPeriodLedgers(db, actor, bounds.cycleStart, bounds.cycleEnd, department, scope);
  return {
    ...report,
    periodKey,
    yearMonth: periodKey,
    fromDate: bounds.cycleStart,
    toDate: bounds.cycleEnd,
    ledgers,
    filename: `myoa-operational-hours-${periodKey}.csv`,
  };
}

export async function getPersonAttendanceRegister(
  db: SqlDatabase,
  actor: SessionUser,
  targetUid: string,
  fromDate: string,
  toDate: string,
  scope: OpsTenantScope = defaultOpsScope(),
) {
  if (!isValidIsoDate(fromDate) || !isValidIsoDate(toDate) || fromDate > toDate) {
    throw new ApiError(400, "INVALID_DATE_RANGE", "fromDate and toDate must be valid YYYY-MM-DD dates.");
  }
  const target = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [targetUid]);
  if (!target) throw new ApiError(404, "USER_NOT_FOUND", "Staff member not found.");
  if (isNonStaff(target.role)) {
    throw new ApiError(400, "NON_STAFF_USER", "Admin and Superuser accounts have no attendance register.");
  }
  // Ordinary staff can ONLY read their own register (never same-dept peers!)
  if (!seesAllDepartments(actor) && !hasRole(actor, "hod") && !hasRole(actor, "supervisor") && actor.uid !== targetUid) {
    throw new ApiError(403, "FORBIDDEN", "Staff can only view their own attendance register.");
  }
  if (actor.uid !== targetUid && !canAccessDepartment(actor, target.department)) {
    throw new ApiError(403, "FORBIDDEN", "Not permitted to view this attendance register.");
  }

  const entries = omitTenantIdRows(await sqlFromScope(db, scope).query<Record<string, unknown>>(
    `SELECT * FROM attendance_daily_ledger
     WHERE tenant_id = ? AND uid = ? AND work_date >= ? AND work_date <= ?
     ORDER BY work_date ASC`,
    [scope.tenantId, targetUid, fromDate, toDate],
  ));
  return {
    uid: target.uid,
    name: preferredStaffName(target),
    nickname: String(target.nickname ?? "").trim(),
    department: target.department,
    fromDate,
    toDate,
    entries,
    ledgers: entries,
  };
}

export async function getOtHoursReport(
  db: SqlDatabase,
  actor: SessionUser,
  fromDate: string,
  toDate: string,
  department?: string,
  scope: OpsTenantScope = defaultOpsScope(),
) {
  if (!isValidIsoDate(fromDate) || !isValidIsoDate(toDate) || fromDate > toDate) {
    throw new ApiError(400, "INVALID_DATE_RANGE", "fromDate and toDate must be valid YYYY-MM-DD dates.");
  }
  const rows = omitTenantIdRows(await sqlFromScope(db, scope).query<Record<string, unknown>>(
    `SELECT o.*, u.name AS staff_name, u.nickname AS staff_nickname, u.staff_code
     FROM ot_requests o
     JOIN users u ON u.uid = o.uid
     WHERE o.tenant_id = ? AND o.work_date >= ? AND o.work_date <= ? AND u.role NOT IN ('admin','superuser')
     ORDER BY o.work_date ASC, o.created_at ASC`,
    [scope.tenantId, fromDate, toDate],
  ));
  return rows.filter((r) => {
    const dept = String(r.department || "");
    if (department && dept !== department) return false;
    if (!seesAllDepartments(actor) && !hasRole(actor, "hod") && !hasRole(actor, "supervisor")) return r.uid === actor.uid;
    return canAccessDepartment(actor, dept);
  });
}
