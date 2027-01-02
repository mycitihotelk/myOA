import { appendAuditLog } from "./audit-log.ts";
import { addDays, ApiError, isValidHhMm, isValidIsoDate, klDateTimeToUtc, klParts, type SqlDatabase } from "./db.ts";
import { getMaxDailyHours, otMultiplierForDayType, parseHhmmToMinutes, verifyLocationForPunch, type GeoPayload } from "./attendance-clock.ts";
import { canAccessDepartment, canClaimOwnOt, canCreateTeamOt, canGiveHmFinalApproval, hasRole, isAdminLike, isManagerLike, isNonStaff } from "./rbac.ts";
import { assertDateNotLocked, isDateLocked, resolveEffectiveDay, type ShiftRow } from "./rosters.ts";
import { defaultOpsScope, omitTenantId, sqlFromScope, type OpsTenantScope } from "./framework/ops-scope.ts";
import type { SessionUser, UserRecord } from "./types.ts";

export interface OtRequestRow {
  id: string;
  uid: string;
  department: string;
  work_date: string;
  day_type: "W" | "R" | "PH";
  start_time: string;
  end_time: string;
  requested_minutes: number;
  approved_minutes: number;
  verified_minutes: number;
  multiplier: number;
  source: "staff" | "hod" | "hm" | "emergency";
  is_emergency: number;
  replaces_uid: string | null;
  status: "pending_hod" | "pending_hm" | "approved" | "auto_approved" | "rejected" | "cancelled";
  created_by: string;
  hod_by: string | null;
  hod_at: string | null;
  hm_by: string | null;
  hm_at: string | null;
  auto_approve_due_at: string | null;
  auto_approved_at: string | null;
  hm_reviewed_at: string | null;
  hm_review_decision: "confirmed" | "rejected" | null;
  hm_review_reason: string | null;
  ot_clock_in_at: string | null;
  ot_clock_in_time: string | null;
  ot_clock_out_at: string | null;
  ot_clock_out_time: string | null;
  ot_flags_json: string;
  needs_post_midnight_end_time: number;
  emergency_end_time_reason: string | null;
  auto_closed: number;
  cancel_reason: string | null;
  reason: string;
  version: number;
  eot_last_reminder_at?: string | null;
  created_at: string;
  updated_at: string;
}

export const OT_CLOCK_OPEN_MINUTES = 15;

export async function listOtRequests(
  db: SqlDatabase,
  actor: SessionUser,
  options: { status?: string; department?: string; uid?: string; from?: string; to?: string } = {},
  scope: OpsTenantScope = defaultOpsScope(),
) {
  const sql = sqlFromScope(db, scope);
  const where: string[] = ["o.tenant_id = ?"];
  const params: unknown[] = [scope.tenantId];
  if (options.status) { where.push("o.status = ?"); params.push(options.status); }
  if (options.department) { where.push("o.department = ?"); params.push(options.department); }
  if (options.uid) { where.push("o.uid = ?"); params.push(options.uid); }
  if (options.from) { where.push("o.work_date >= ?"); params.push(options.from); }
  if (options.to) { where.push("o.work_date <= ?"); params.push(options.to); }
  if (!isManagerLike(actor) && actor.role === "staff") { where.push("o.uid = ?"); params.push(actor.uid); }
  const limitSql = options.from || options.to || options.uid ? "" : " LIMIT 200";
  const rows = await sql.query<Record<string, unknown>>(
    `SELECT o.*, u.name AS staff_name, u.nickname AS staff_nickname, u.staff_code
     FROM ot_requests o
     LEFT JOIN users u ON u.uid = o.uid
     WHERE ${where.join(" AND ")}
     ORDER BY o.created_at DESC${limitSql}`,
    params,
  );
  return rows.filter((r) => {
    const dept = String(r.department || "");
    if (isManagerLike(actor)) return true;
    return r.uid === actor.uid || canAccessDepartment(actor, dept);
  }).map((r) => omitTenantId(r));
}

function durationMinutes(startTime: string, endTime: string): number {
  const s = parseHhmmToMinutes(startTime);
  const e = parseHhmmToMinutes(endTime);
  if (s === e) return 0;
  return e > s ? e - s : 24 * 60 - s + e;
}

export function windowBoundsUtc(workDate: string, startTime: string, endTime: string): { startMs: number; endMs: number } {
  const startMs = klDateTimeToUtc(workDate, startTime).getTime();
  const endDate = endTime < startTime ? addDays(workDate, 1) : workDate;
  const endMs = klDateTimeToUtc(endDate, endTime).getTime();
  return { startMs, endMs };
}

interface ShiftWindow { date: string; start: string; end: string; startMs: number; endMs: number }

async function regularShiftOn(db: SqlDatabase, user: UserRecord, date: string, scope: OpsTenantScope = defaultOpsScope()): Promise<ShiftWindow | null> {
  const eff = await resolveEffectiveDay(db, user, date, false, undefined, scope);
  if (eff.dayType !== "W" || !eff.shiftCode) return null;
  const shift = await sqlFromScope(db, scope).queryOne<ShiftRow>("SELECT * FROM shifts WHERE tenant_id = ? AND code = ?", [scope.tenantId, eff.shiftCode]);
  if (!shift || !isValidHhMm(shift.start_time) || !isValidHhMm(shift.end_time) || shift.start_time === shift.end_time) return null;
  return { date, start: shift.start_time, end: shift.end_time, ...windowBoundsUtc(date, shift.start_time, shift.end_time) };
}

/** Regular shift windows around a KL date, used by the unified Clock card. */
export async function nearbyRegularShifts(db: SqlDatabase, uid: string, date: string, scope: OpsTenantScope = defaultOpsScope()): Promise<{ date: string; start: string; end: string }[]> {
  const user = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [uid]);
  if (!user) return [];
  const shifts = await Promise.all([-1, 0, 1].map((d) => regularShiftOn(db, user, addDays(date, d), scope)));
  return shifts.flatMap((s) => (s ? [{ date: s.date, start: s.start, end: s.end }] : []));
}

/** Returns why an OT/EOT window conflicts with the staff member's regular shifts, or null when it is clear. */
export async function findOtShiftConflict(db: SqlDatabase, user: UserRecord, workDate: string, startTime: string, endTime: string, scope: OpsTenantScope = defaultOpsScope()): Promise<string | null> {
  const ot = windowBoundsUtc(workDate, startTime, endTime);
  const [prev, same, next] = await Promise.all([
    regularShiftOn(db, user, addDays(workDate, -1), scope),
    regularShiftOn(db, user, workDate, scope),
    regularShiftOn(db, user, addDays(workDate, 1), scope),
  ]);
  for (const s of [prev, same, next]) {
    if (s && ot.startMs < s.endMs && s.startMs < ot.endMs) {
      return `OT/EOT (${startTime}–${endTime}) overlaps the regular shift on ${s.date} (${s.start}–${s.end}).`;
    }
  }
  const followsOvernight = !!prev && prev.end < prev.start && ot.startMs >= prev.endMs;
  if (same && ot.startMs < same.endMs && !followsOvernight) {
    return `OT/EOT can only start after the regular shift ends at ${same.end} on ${workDate}.`;
  }
  return null;
}

async function assertNoShiftConflict(db: SqlDatabase, user: UserRecord, workDate: string, startTime: string, endTime: string, scope: OpsTenantScope = defaultOpsScope()) {
  const conflict = await findOtShiftConflict(db, user, workDate, startTime, endTime, scope);
  if (conflict) throw new ApiError(409, "OT_SHIFT_OVERLAP", conflict);
}

function approvedWindowOverlapMinutes(
  workDate: string,
  startTime: string,
  endTime: string,
  clockInUtc: Date,
  clockOutUtc: Date,
): number {
  const { startMs, endMs } = windowBoundsUtc(workDate, startTime, endTime);
  const overlapMs = Math.max(0, Math.min(clockOutUtc.getTime(), endMs) - Math.max(clockInUtc.getTime(), startMs));
  return Math.round(overlapMs / 60_000);
}

/** EOT runs from the later of its scheduled start and clock-in until the staff member actually clocks out. */
function emergencyWorkedMinutes(row: Pick<OtRequestRow, "work_date" | "start_time" | "end_time" | "ot_clock_in_at">, clockOutUtc: Date): number {
  if (!row.ot_clock_in_at) return 0;
  const { startMs } = windowBoundsUtc(row.work_date, row.start_time, row.end_time);
  const from = Math.max(Date.parse(row.ot_clock_in_at), startMs);
  return Math.max(0, Math.round((clockOutUtc.getTime() - from) / 60_000));
}

/** M026 + M255: Idempotently recompute verified_ot_hours from authoritative ot_requests rows (no double-credit or drift) and update review_required flag. */
async function syncLedgerOtHours(
  db: SqlDatabase,
  uid: string,
  workDate: string,
  _deltaHours: number,
  dayType: "W" | "R" | "PH",
  multiplier: number,
  nowIso: string,
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<void> {
  const sql = sqlFromScope(db, scope);
  const sumRow = await sql.queryOne<{ total_min: number | null }>(
    `SELECT COALESCE(SUM(verified_minutes), 0) AS total_min
     FROM ot_requests
     WHERE tenant_id = ? AND uid = ? AND work_date = ? AND status IN ('approved', 'auto_approved')
       AND ot_flags_json NOT LIKE '%"register_void"%'`,
    [scope.tenantId, uid, workDate],
  );
  const recomputedHours = Math.max(0, Math.round(((sumRow?.total_min ?? 0) / 60) * 100) / 100);
  const maxDailyHours = await getMaxDailyHours(db);
  const existing = await sql.queryOne<{ id: string; normal_shift_hours: number; review_required: number }>(
    "SELECT id, normal_shift_hours, review_required FROM attendance_daily_ledger WHERE tenant_id = ? AND uid = ? AND work_date = ?",
    [scope.tenantId, uid, workDate],
  );
  if (existing) {
    const exceedsMax = (existing.normal_shift_hours + recomputedHours) > maxDailyHours;
    const nextReview = exceedsMax ? 1 : existing.review_required;
    await sql.execute(
      "UPDATE attendance_daily_ledger SET verified_ot_hours = ?, review_required = ?, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ?",
      [recomputedHours, nextReview, nowIso, existing.id, scope.tenantId],
    );
  } else if (recomputedHours > 0) {
    const reviewFlag = recomputedHours > maxDailyHours ? 1 : 0;
    await sql.execute(
      `INSERT INTO attendance_daily_ledger
        (id, tenant_id, uid, work_date, day_type, normal_shift_hours, verified_ot_hours, ot_multiplier, review_required, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), scope.tenantId, uid, workDate, dayType, recomputedHours, multiplier, reviewFlag, nowIso, nowIso],
    );
  }
}

/**
 * Staff apply OT (status='pending_hod'), OR HOD/HM create team OT / emergency OT.
 * - Supervisors CANNOT create team OT (403).
 * - Emergency OT requires replacesUid.
 * - Q5=B: Only HM, Superuser, or Admin+HM (canActAsHm) auto-approves immediately on create.
 * - Q10=A: Off day treated same as Rest day (code R).
 */
export async function createOtRequest(
  db: SqlDatabase,
  actor: SessionUser,
  input: {
    targetUid?: string;
    workDate: string;
    startTime: string;
    endTime: string;
    isEmergency?: boolean;
    replacesUid?: string | null;
    reason?: string;
    overnight?: boolean;
  },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<OtRequestRow> {
  const sql = sqlFromScope(db, scope);
  if (!isValidIsoDate(input.workDate)) {
    throw new ApiError(400, "INVALID_DATE", "workDate must be a valid YYYY-MM-DD.");
  }
  if (!isValidHhMm(input.startTime) || !isValidHhMm(input.endTime)) {
    throw new ApiError(400, "INVALID_TIME", "startTime and endTime must be valid HH:MM (00:00–23:59).");
  }
  if (input.startTime === input.endTime) {
    throw new ApiError(400, "INVALID_OT_DURATION", "OT startTime and endTime cannot be equal.");
  }
  if (input.overnight !== undefined) {
    const crossesMidnight = input.endTime < input.startTime;
    if (input.overnight === true && !crossesMidnight) {
      throw new ApiError(400, "INVALID_OVERNIGHT_OT", "Overnight OT must end after midnight, so the end time must be earlier than the start time.");
    }
    if (input.overnight === false && crossesMidnight) {
      throw new ApiError(400, "OVERNIGHT_REQUIRED", "End time is before start time. Tick Overnight if this OT crosses midnight.");
    }
  }

  const targetUid = input.targetUid ?? actor.uid;
  const isTeamCreate = targetUid !== actor.uid;

  if (isTeamCreate && !canCreateTeamOt(actor)) {
    throw new ApiError(403, "SUPERVISOR_CANNOT_CREATE_TEAM_OT", "Only HOD, HM, Admin, or Superuser can create team OT.");
  }

  const target = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [targetUid]);
  if (!target || target.active !== 1) {
    throw new ApiError(404, "USER_NOT_FOUND", "Target staff member not found or inactive.");
  }
  if (isNonStaff(target.role)) {
    throw new ApiError(400, "NON_STAFF_USER", "Admin and Superuser accounts cannot have OT.");
  }
  if (!isTeamCreate && !canClaimOwnOt(actor)) {
    throw new ApiError(403, "OT_CLAIM_DISABLED", "Personal overtime claims are disabled for this account.");
  }
  if (isTeamCreate && !canAccessDepartment(actor, target.department)) {
    throw new ApiError(403, "FORBIDDEN_DEPT", "Cannot create OT for another department.");
  }

  await assertDateNotLocked(db, input.workDate, scope);

  const isEmergency = input.isEmergency === true;
  if (isEmergency && !input.replacesUid) {
    throw new ApiError(400, "REPLACES_UID_REQUIRED", "Emergency OT must specify who is being replaced (replacesUid).");
  }

  // Reject overlapping/duplicate active OT requests for the same staff on the same date
  const candidateBounds = windowBoundsUtc(input.workDate, input.startTime, input.endTime);
  const existingRows = await sql.query<OtRequestRow>(
    `SELECT * FROM ot_requests
     WHERE tenant_id = ? AND uid = ? AND work_date BETWEEN ? AND ? AND status NOT IN ('rejected', 'cancelled')`,
    [scope.tenantId, targetUid, addDays(input.workDate, -1), addDays(input.workDate, 1)],
  );
  for (const ex of existingRows) {
    const exBounds = windowBoundsUtc(ex.work_date, ex.start_time, ex.end_time);
    if (candidateBounds.startMs < exBounds.endMs && exBounds.startMs < candidateBounds.endMs) {
      throw new ApiError(409, "OVERLAPPING_OT", `Overlapping OT request already exists (${ex.start_time}–${ex.end_time}).`);
    }
  }

  await assertNoShiftConflict(db, target, input.workDate, input.startTime, input.endTime, scope);

  const resolved = await resolveEffectiveDay(db, target, input.workDate, false, undefined, scope);
  // Q10=A: Off day treated as Rest day (code R)
  const dayType: "W" | "R" | "PH" = resolved.dayType === "NS" ? "W" : resolved.dayType;
  const multiplier = otMultiplierForDayType(dayType);
  const requestedMinutes = durationMinutes(input.startTime, input.endTime);
  if (requestedMinutes <= 0) {
    throw new ApiError(400, "INVALID_OT_DURATION", "OT duration must be positive.");
  }

  const nowIso = now.toISOString();
  let status: OtRequestRow["status"] = "pending_hod";
  let source: OtRequestRow["source"] = isEmergency ? "emergency" : "staff";
  let hodBy: string | null = null;
  let hodAt: string | null = null;
  let hmBy: string | null = null;
  let hmAt: string | null = null;
  let autoApproveDueAt: string | null = null;
  let autoApprovedAt: string | null = null;
  let approvedMinutes = 0;

  // Q5=B: Only HM, Superuser, or Admin+HM (canActAsHm) auto-approves immediately on team create
  if (canGiveHmFinalApproval(actor) && (isTeamCreate || actor.role !== "hod")) {
    // Prevent self-approval if HM creates for self? HM creating for team is immediate approval.
    if (isTeamCreate) {
      source = isEmergency ? "emergency" : "hm";
      status = "approved";
      hmBy = actor.uid;
      hmAt = nowIso;
      approvedMinutes = requestedMinutes;
    }
  } else if ((actor.role === "hod" || actor.role === "admin") && isTeamCreate) {
    source = isEmergency ? "emergency" : "hod";
    hodBy = actor.uid;
    hodAt = nowIso;
    const otStartUtc = klDateTimeToUtc(input.workDate, input.startTime);
    const hoursUntilStart = (otStartUtc.getTime() - now.getTime()) / 3600_000;
    if (hoursUntilStart > 4) {
      status = "pending_hm";
      autoApproveDueAt = new Date(now.getTime() + 4 * 3600_000).toISOString();
    } else {
      status = "auto_approved";
      autoApprovedAt = nowIso;
      approvedMinutes = requestedMinutes;
    }
  }

  const id = crypto.randomUUID();
  const inserted = await sql.execute(
    `INSERT INTO ot_requests
      (id, tenant_id, uid, department, work_date, day_type, start_time, end_time, requested_minutes, approved_minutes,
       multiplier, source, is_emergency, replaces_uid, status, created_by, hod_by, hod_at, hm_by, hm_at,
       auto_approve_due_at, auto_approved_at, reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      scope.tenantId,
      targetUid,
      target.department,
      input.workDate,
      dayType,
      input.startTime,
      input.endTime,
      requestedMinutes,
      approvedMinutes,
      multiplier,
      source,
      isEmergency ? 1 : 0,
      input.replacesUid ?? null,
      status,
      actor.uid,
      hodBy,
      hodAt,
      hmBy,
      hmAt,
      autoApproveDueAt,
      autoApprovedAt,
      input.reason?.trim() ?? "",
      nowIso,
      nowIso,
    ],
  );

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "ot.create",
    entityType: "ot_request",
    entityId: id,
    details: { targetUid, workDate: input.workDate, status, isEmergency, autoApproveDueAt },
    at: nowIso,
  });

  if (inserted.changes !== 1) throw new Error("Failed to insert OT request");
  const saved = await sql.queryOne<OtRequestRow>("SELECT * FROM ot_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!saved) throw new Error("Failed to read OT request");
  return omitTenantId(saved as unknown as Record<string, unknown>) as unknown as OtRequestRow;
}

export async function decideOtRequest(
  db: SqlDatabase,
  actor: SessionUser,
  otId: string,
  decision: "approve" | "reject",
  reason = "",
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<OtRequestRow> {
  const sql = sqlFromScope(db, scope);
  const row = await sql.queryOne<OtRequestRow>("SELECT * FROM ot_requests WHERE id = ? AND tenant_id = ?", [otId, scope.tenantId]);
  if (!row) throw new ApiError(404, "OT_NOT_FOUND", "OT request not found.");
  await assertDateNotLocked(db, row.work_date, scope);

  // Block self-approval
  if (row.uid === actor.uid && decision === "approve") {
    throw new ApiError(403, "SELF_APPROVAL_FORBIDDEN", "You cannot approve your own OT request.");
  }

  if (decision === "approve" && ["pending_hod", "pending_hm", "auto_approved"].includes(row.status) && ((row.status === "pending_hod" && hasRole(actor, "hod")) || canGiveHmFinalApproval(actor))) {
    const staffUser = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [row.uid]);
    if (staffUser) await assertNoShiftConflict(db, staffUser, row.work_date, row.start_time, row.end_time, scope);
  }

  const nowIso = now.toISOString();
  let newlyApproved = false;
  let revokedVerifiedMinutes = 0;

  if (row.status === "pending_hod") {
    if (!hasRole(actor, "hod") && !canGiveHmFinalApproval(actor)) {
      throw new ApiError(403, "FORBIDDEN", "Only HOD, HM, Superuser, or Admin + HM can decide pending_hod OT.");
    }
    const coveringAwayHod = hasRole(actor, "hod") && !canGiveHmFinalApproval(actor) && !canAccessDepartment(actor, row.department);
    if (coveringAwayHod) {
      const away = await departmentHodIsAway(db, row.department);
      if (!away) {
        throw new ApiError(403, "FORBIDDEN_DEPT", "Cannot decide OT for another department.");
      }
      if (!reason.trim()) {
        throw new ApiError(400, "COVER_COMMENT_REQUIRED", "A mandatory cover comment is required when the department HOD is away.");
      }
    } else if (hasRole(actor, "hod") && !canGiveHmFinalApproval(actor) && !canAccessDepartment(actor, row.department)) {
      throw new ApiError(403, "FORBIDDEN_DEPT", "Cannot decide OT for another department.");
    }
    if (decision === "reject") {
      await sql.execute(
        "UPDATE ot_requests SET status = 'rejected', hod_by = ?, hod_at = ?, reason = ?, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ?",
        [actor.uid, nowIso, reason || row.reason, nowIso, otId, scope.tenantId],
      );
    } else if (canGiveHmFinalApproval(actor)) {
      await sql.execute(
        "UPDATE ot_requests SET status = 'approved', hm_by = ?, hm_at = ?, approved_minutes = requested_minutes, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ?",
        [actor.uid, nowIso, nowIso, otId, scope.tenantId],
      );
      newlyApproved = true;
    } else {
      // HOD approves -> check 4h HM window
      const otStartUtc = klDateTimeToUtc(row.work_date, row.start_time);
      const hoursUntilStart = (otStartUtc.getTime() - now.getTime()) / 3600_000;
      if (hoursUntilStart > 4) {
        const due = new Date(now.getTime() + 4 * 3600_000).toISOString();
        await sql.execute(
          "UPDATE ot_requests SET status = 'pending_hm', hod_by = ?, hod_at = ?, auto_approve_due_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ?",
          [actor.uid, nowIso, due, nowIso, otId, scope.tenantId],
        );
      } else {
        await sql.execute(
          "UPDATE ot_requests SET status = 'auto_approved', hod_by = ?, hod_at = ?, auto_approved_at = ?, approved_minutes = requested_minutes, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ?",
          [actor.uid, nowIso, nowIso, nowIso, otId, scope.tenantId],
        );
        newlyApproved = true;
      }
    }
  } else if (row.status === "pending_hm") {
    // Q5=B: Only HM, Superuser, or Admin+HM can give HM final approval
    if (!canGiveHmFinalApproval(actor)) {
      throw new ApiError(403, "HM_APPROVAL_REQUIRED", "Only Hotel Manager, Superuser, or Admin + HM can give final OT approval.");
    }
    if (decision === "reject") {
      await sql.execute(
        "UPDATE ot_requests SET status = 'rejected', hm_by = ?, hm_at = ?, reason = ?, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ?",
        [actor.uid, nowIso, reason || row.reason, nowIso, otId, scope.tenantId],
      );
    } else {
      await sql.execute(
        "UPDATE ot_requests SET status = 'approved', hm_by = ?, hm_at = ?, approved_minutes = requested_minutes, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ?",
        [actor.uid, nowIso, nowIso, otId, scope.tenantId],
      );
      newlyApproved = true;
    }
  } else if (row.status === "auto_approved") {
    // Q11=A: HM can still review and confirm or reject auto-approved OT afterwards
    if (!canGiveHmFinalApproval(actor)) {
      throw new ApiError(403, "HM_APPROVAL_REQUIRED", "Only Hotel Manager, Superuser, or Admin + HM can review auto-approved OT.");
    }
    if (decision === "reject") {
      revokedVerifiedMinutes = row.verified_minutes || 0;
      await sql.execute(
        `UPDATE ot_requests
         SET status = 'rejected', hm_by = ?, hm_at = ?, hm_reviewed_at = ?, hm_review_decision = 'rejected',
             hm_review_reason = ?, approved_minutes = 0, verified_minutes = 0,
             reason = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND tenant_id = ?`,
        [actor.uid, nowIso, nowIso, reason, reason || row.reason, nowIso, otId, scope.tenantId],
      );
    } else {
      await sql.execute(
        `UPDATE ot_requests
         SET status = 'approved', hm_by = ?, hm_at = ?, hm_reviewed_at = ?, hm_review_decision = 'confirmed',
             hm_review_reason = ?, version = version + 1, updated_at = ?
         WHERE id = ? AND tenant_id = ?`,
        [actor.uid, nowIso, nowIso, reason, nowIso, otId, scope.tenantId],
      );
    }
  } else {
    throw new ApiError(409, "INVALID_OT_STATE", `Cannot decide OT in status '${row.status}'.`);
  }

  // If emergency OT was already clocked out while pending and just became approved, compute & post verified overlap now
  if (newlyApproved && row.ot_clock_in_at && row.ot_clock_out_at && row.verified_minutes === 0) {
    const overlapMin = approvedWindowOverlapMinutes(
      row.work_date,
      row.start_time,
      row.end_time,
      new Date(row.ot_clock_in_at),
      new Date(row.ot_clock_out_at),
    );
    const verifiedMinutes = row.is_emergency === 1
      ? emergencyWorkedMinutes(row, new Date(row.ot_clock_out_at))
      : Math.min(overlapMin, row.requested_minutes);
    await sql.execute(
      "UPDATE ot_requests SET verified_minutes = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
      [verifiedMinutes, nowIso, otId, scope.tenantId],
    );
    if (verifiedMinutes > 0) {
      const verifiedHours = Math.round((verifiedMinutes / 60) * 100) / 100;
      await syncLedgerOtHours(db, row.uid, row.work_date, verifiedHours, row.day_type, row.multiplier, nowIso, scope);
    }
  }

  // If auto-approved OT was rejected by HM afterwards, reverse any verified hours already credited to ledger
  if (revokedVerifiedMinutes > 0) {
    const deltaHours = -Math.round((revokedVerifiedMinutes / 60) * 100) / 100;
    await syncLedgerOtHours(db, row.uid, row.work_date, deltaHours, row.day_type, row.multiplier, nowIso, scope);
  }

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: `ot.${decision}`,
    entityType: "ot_request",
    entityId: otId,
    details: { previousStatus: row.status, reason, revokedVerifiedMinutes, coverComment: reason },
    at: nowIso,
  });

  const updated = await sql.queryOne<OtRequestRow>("SELECT * FROM ot_requests WHERE id = ? AND tenant_id = ?", [otId, scope.tenantId]);
  if (!updated) throw new Error("Failed to read updated OT");
  return omitTenantId(updated as unknown as Record<string, unknown>) as unknown as OtRequestRow;
}

function verifiedOtMinutes(row: OtRequestRow, outUtc: Date): number {
  if (!row.ot_clock_in_at || row.approved_minutes <= 0) return 0;
  if (row.status !== "approved" && row.status !== "auto_approved") return 0;
  if (row.is_emergency === 1) return emergencyWorkedMinutes(row, outUtc);
  const overlap = approvedWindowOverlapMinutes(row.work_date, row.start_time, row.end_time, new Date(row.ot_clock_in_at), outUtc);
  return Math.min(overlap, row.approved_minutes);
}

async function assertOtClockInAllowed(db: SqlDatabase, user: UserRecord, row: OtRequestRow, bounds: { startMs: number; endMs: number }, now: Date, scope: OpsTenantScope = defaultOpsScope()) {
  const sql = sqlFromScope(db, scope);
  const openShift = await sql.queryOne<{ work_date: string }>(
    "SELECT work_date FROM attendance_daily_ledger WHERE tenant_id = ? AND uid = ? AND clock_in_at IS NOT NULL AND clock_out_at IS NULL LIMIT 1",
    [scope.tenantId, user.uid],
  );
  if (openShift) throw new ApiError(409, "SHIFT_STILL_OPEN", "Clock out of your regular shift before clocking in for OT/EOT.");
  const openOt = await sql.queryOne<{ id: string }>(
    "SELECT id FROM ot_requests WHERE tenant_id = ? AND uid = ? AND id <> ? AND ot_clock_in_at IS NOT NULL AND ot_clock_out_at IS NULL AND status NOT IN ('rejected','cancelled') LIMIT 1",
    [scope.tenantId, user.uid, row.id],
  );
  if (openOt) throw new ApiError(409, "OT_ALREADY_OPEN", "Clock out of your open OT/EOT before starting another.");

  await assertNoShiftConflict(db, user, row.work_date, row.start_time, row.end_time, scope);
  for (const date of [addDays(row.work_date, -1), row.work_date]) {
    const shift = await regularShiftOn(db, user, date, scope);
    if (shift && shift.startMs < bounds.startMs && now.getTime() < shift.endMs) {
      throw new ApiError(409, "SHIFT_NOT_FINISHED", `OT/EOT can only start after your regular shift ends at ${shift.end}.`);
    }
  }
  if (now.getTime() < bounds.startMs - OT_CLOCK_OPEN_MINUTES * 60_000) {
    throw new ApiError(409, "OT_CLOCK_NOT_OPEN", `OT clock-in opens ${OT_CLOCK_OPEN_MINUTES} minutes before ${row.start_time}.`);
  }
  if (row.is_emergency !== 1 && now.getTime() >= bounds.endMs) {
    throw new ApiError(409, "OT_WINDOW_ENDED", `This OT window already ended at ${row.end_time}.`);
  }
}

/**
 * Clock in/out for an OT request.
 * - Q8=C: Normal OT clock-in is BLOCKED (403) until approved; ONLY Emergency OT may be clocked before approval.
 * - Verified OT minutes are computed strictly as overlap with the approved time window.
 * - Pending OT contributes 0 verified minutes to the ledger.
 * - OT-only days create/update a ledger row so they appear in operational hours reports.
 */
export async function clockOtPunch(
  db: SqlDatabase,
  actor: SessionUser,
  otId: string,
  action: "ot_in" | "ot_out",
  geo: GeoPayload,
  now = new Date(),
  requestIp: string | null = null,
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<OtRequestRow> {
  const sql = sqlFromScope(db, scope);
  if (action !== "ot_in" && action !== "ot_out") {
    throw new ApiError(400, "INVALID_ACTION", "OT clock action must be 'ot_in' or 'ot_out'.");
  }
  if (isNonStaff(actor.role)) {
    throw new ApiError(403, "NON_STAFF_CANNOT_CLOCK", "Non-staff cannot clock OT.");
  }
  const row = await sql.queryOne<OtRequestRow>("SELECT * FROM ot_requests WHERE id = ? AND tenant_id = ?", [otId, scope.tenantId]);
  if (!row) throw new ApiError(404, "OT_NOT_FOUND", "OT request not found.");
  if (row.uid !== actor.uid) throw new ApiError(403, "FORBIDDEN", "You can only clock your own OT.");
  if (row.status === "rejected" || row.status === "cancelled") {
    throw new ApiError(409, "OT_NOT_ACTIVE", `Cannot clock OT in status '${row.status}'.`);
  }

  // Month lock check (Q7)
  await assertDateNotLocked(db, row.work_date, scope);

  const kl = klParts(now);
  const bounds = windowBoundsUtc(row.work_date, row.start_time, row.end_time);
  const opensAt = bounds.startMs - OT_CLOCK_OPEN_MINUTES * 60_000;
  if (row.work_date > kl.date && now.getTime() < opensAt) {
    throw new ApiError(409, "FUTURE_OT_DATE", `Cannot clock OT for future date ${row.work_date} today (${kl.date}).`);
  }

  // M252: Validate punch state & approval BEFORE running GPS verification so failed attempts don't log bogus GPS failures
  if (action === "ot_in") {
    if (row.ot_clock_in_at) throw new ApiError(409, "OT_ALREADY_CLOCKED_IN", "OT already clocked in.");
    if (row.status === "pending_hod" || row.status === "pending_hm") {
      if (row.is_emergency !== 1) {
        throw new ApiError(
          403,
          "OT_NOT_APPROVED",
          "Normal OT cannot be clocked in before approval. Only Emergency OT may be clocked before approval.",
        );
      }
    }
  } else {
    if (!row.ot_clock_in_at) throw new ApiError(409, "OT_NOT_CLOCKED_IN", "OT has not been clocked in.");
    if (row.ot_clock_out_at) throw new ApiError(409, "OT_ALREADY_CLOCKED_OUT", "OT already clocked out.");
  }

  const user = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [actor.uid]);
  if (!user) throw new ApiError(404, "USER_NOT_FOUND", "User not found.");

  if (action === "ot_in") await assertOtClockInAllowed(db, user, row, bounds, now, scope);

  const geoCheck = await verifyLocationForPunch(db, user, action, geo, now, requestIp, scope);
  if (!geoCheck.allowed) {
    console.info("ot.clock_in blocked: location verification failed", { uid: actor.uid, otId, code: geoCheck.failureCode || "LOCATION_VERIFICATION_FAILED" });
    throw new ApiError(403, geoCheck.failureCode || "LOCATION_VERIFICATION_FAILED", geoCheck.failureMessage || "Clock-in failed — location verification failed.");
  }
  const flags: string[] = JSON.parse(row.ot_flags_json || "[]");
  for (const f of geoCheck.flags) {
    if (!flags.includes(f)) flags.push(f);
  }

  if (action === "ot_in") {
    if ((row.status === "pending_hod" || row.status === "pending_hm") && !flags.includes("unapproved_ot")) {
      flags.push("unapproved_ot");
    }
    await sql.execute(
      `UPDATE ot_requests
       SET ot_clock_in_at = ?, ot_clock_in_time = ?, ot_flags_json = ?, version = version + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [kl.iso, kl.time, JSON.stringify(flags), kl.iso, otId, scope.tenantId],
    );
  } else {
    if (!row.ot_clock_in_at) throw new ApiError(409, "OT_NOT_CLOCKED_IN", "OT has not been clocked in.");
    if (row.ot_clock_out_at) throw new ApiError(409, "OT_ALREADY_CLOCKED_OUT", "OT already clocked out.");

    const capped = row.is_emergency !== 1 && now.getTime() > bounds.endMs && Date.parse(row.ot_clock_in_at) < bounds.endMs;
    const outUtc = capped ? new Date(bounds.endMs) : now;
    const out = klParts(outUtc);
    const verifiedMinutes = verifiedOtMinutes(row, outUtc);

    const outRes = await sql.execute(
      `UPDATE ot_requests
       SET ot_clock_out_at = ?, ot_clock_out_time = ?, verified_minutes = ?, ot_flags_json = ?,
           needs_post_midnight_end_time = 0, version = version + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ? AND ot_clock_out_at IS NULL AND version = ?`,
      [out.iso, out.time, verifiedMinutes, JSON.stringify(flags), kl.iso, otId, scope.tenantId, row.version],
    );
    if (outRes.changes !== 1) {
      throw new ApiError(409, "OT_ALREADY_CLOCKED_OUT", "OT already clocked out concurrently.");
    }

    if (verifiedMinutes > 0) {
      const verifiedHours = Math.round((verifiedMinutes / 60) * 100) / 100;
      await syncLedgerOtHours(db, row.uid, row.work_date, verifiedHours, row.day_type, row.multiplier, kl.iso, scope);
    }
  }

  if (geoCheck.flags.includes("not_on_hotel_wifi") && geoCheck.flagged) {
    await sql.execute(
      `INSERT INTO attendance_daily_ledger
        (id, tenant_id, uid, work_date, day_type, normal_shift_hours, verified_ot_hours, ot_multiplier, gps_flagged, review_required, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?, 1, 1, ?, ?)
       ON CONFLICT(tenant_id, uid, work_date) DO UPDATE SET gps_flagged = 1, review_required = 1, version = version + 1, updated_at = excluded.updated_at`,
      [crypto.randomUUID(), scope.tenantId, row.uid, row.work_date, row.day_type, row.multiplier, kl.iso, kl.iso],
    );
  }

  const updated = await sql.queryOne<OtRequestRow>("SELECT * FROM ot_requests WHERE id = ? AND tenant_id = ?", [otId, scope.tenantId]);
  if (!updated) throw new Error("Failed to read updated OT");
  return omitTenantId(updated as unknown as Record<string, unknown>) as unknown as OtRequestRow;
}

/**
 * Post-midnight end-time entry for Emergency OT left open past midnight.
 * - Restricted to staff themselves, same-department HOD, or HM/Admin/Superuser
 * - Cannot overwrite an already-closed OT (409)
 * - Enforces month lock (423)
 */
export async function submitEmergencyOtPostMidnightEndTime(
  db: SqlDatabase,
  actor: SessionUser,
  otId: string,
  input: { endTime: string; reason: string },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<OtRequestRow> {
  const sql = sqlFromScope(db, scope);
  if (!isValidHhMm(input.endTime)) {
    throw new ApiError(400, "INVALID_TIME", "endTime must be valid HH:MM.");
  }
  const row = await sql.queryOne<OtRequestRow>("SELECT * FROM ot_requests WHERE id = ? AND tenant_id = ?", [otId, scope.tenantId]);
  if (!row) throw new ApiError(404, "OT_NOT_FOUND", "OT request not found.");
  if (row.uid !== actor.uid) {
    if (!canCreateTeamOt(actor)) {
      throw new ApiError(403, "FORBIDDEN", "Not permitted to enter emergency OT end time.");
    }
    if (!canAccessDepartment(actor, row.department)) {
      throw new ApiError(403, "FORBIDDEN_DEPT", "Cannot enter emergency OT end time for another department.");
    }
  }
  if (row.is_emergency !== 1) {
    throw new ApiError(400, "NOT_EMERGENCY_OT", "Post-midnight end-time entry is only for Emergency OT.");
  }
  await assertDateNotLocked(db, row.work_date, scope);

  const reason = input.reason?.trim() ?? "";
  if (!reason) {
    throw new ApiError(400, "REASON_REQUIRED", "A mandatory reason is required for post-midnight emergency OT end time.");
  }
  if (!row.ot_clock_in_at) {
    throw new ApiError(409, "OT_NOT_STARTED", "Emergency OT has no clock-in timestamp.");
  }
  if (row.ot_clock_out_at) {
    throw new ApiError(409, "OT_ALREADY_CLOSED", "Emergency OT already has a recorded clock-out time.");
  }

  const nextDate = addDays(row.work_date, 1);
  const endUtc = klDateTimeToUtc(nextDate, input.endTime);
  const workedMin = Math.max(0, Math.round((endUtc.getTime() - new Date(row.ot_clock_in_at).getTime()) / 60_000));
  const isApproved = row.status === "approved" || row.status === "auto_approved";
  const verifiedMinutes = isApproved ? workedMin : 0;
  const nowIso = now.toISOString();

  await sql.execute(
    `UPDATE ot_requests
     SET ot_clock_out_at = ?, ot_clock_out_time = ?, end_time = ?, verified_minutes = ?,
         needs_post_midnight_end_time = 0, emergency_end_time_reason = ?, version = version + 1, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [endUtc.toISOString(), input.endTime, input.endTime, verifiedMinutes, reason, nowIso, otId, scope.tenantId],
  );

  if (verifiedMinutes > 0) {
    const verifiedHours = Math.round((verifiedMinutes / 60) * 100) / 100;
    await syncLedgerOtHours(db, row.uid, row.work_date, verifiedHours, row.day_type, row.multiplier, nowIso, scope);
  }

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "ot.emergency_post_midnight_end_time",
    entityType: "ot_request",
    entityId: otId,
    details: { endTime: input.endTime, workedMin, verifiedMinutes, reason },
    at: nowIso,
  });

  const updated = await sql.queryOne<OtRequestRow>("SELECT * FROM ot_requests WHERE id = ? AND tenant_id = ?", [otId, scope.tenantId]);
  if (!updated) throw new Error("Failed to read updated OT");
  return omitTenantId(updated as unknown as Record<string, unknown>) as unknown as OtRequestRow;
}

/**
 * Automatically cancel all unstarted OT requests for a user across a date range
 * when Leave or Emergency Leave is approved.
 */
export async function cancelUnstartedOtForLeave(
  db: SqlDatabase,
  uid: string,
  startDate: string,
  endDate: string,
  leaveId: string,
  leaveType: string,
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<{ cancelledCount: number; cancelledIds: string[] }> {
  const sql = sqlFromScope(db, scope);
  const candidates = await sql.query<OtRequestRow>(
    `SELECT * FROM ot_requests
     WHERE tenant_id = ? AND uid = ?
       AND work_date >= ? AND work_date <= ?
       AND ot_clock_in_at IS NULL
       AND status IN ('pending_hod', 'pending_hm', 'approved', 'auto_approved')`,
    [scope.tenantId, uid, startDate, endDate],
  );
  const nowIso = now.toISOString();
  const cancelledIds: string[] = [];

  for (const ot of candidates) {
    await sql.execute(
      `UPDATE ot_requests
       SET status = 'cancelled', cancel_reason = ?, version = version + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [`Auto-cancelled due to approved ${leaveType} leave (${leaveId})`, nowIso, ot.id, scope.tenantId],
    );
    await appendAuditLog(db, {
      actorId: "system",
      actorRole: "system",
      action: "ot.auto_cancel_on_leave",
      entityType: "ot_request",
      entityId: ot.id,
      details: { uid, workDate: ot.work_date, leaveId, leaveType },
      at: nowIso,
    });
    cancelledIds.push(ot.id);
  }
  return { cancelledCount: cancelledIds.length, cancelledIds };
}

/**
 * Cron helper: auto-approve pending_hm OT whose 4-hour HM window has expired.
 * Respects month lock (never auto-approves OT in a locked period).
 */
export async function processExpiredHmOtWindows(db: SqlDatabase, now = new Date(), scope: OpsTenantScope = defaultOpsScope()): Promise<{ approved: number }> {
  const sql = sqlFromScope(db, scope);
  const nowIso = now.toISOString();
  const dueRows = await sql.query<OtRequestRow>(
    `SELECT * FROM ot_requests
     WHERE tenant_id = ? AND status = 'pending_hm' AND auto_approve_due_at IS NOT NULL AND auto_approve_due_at <= ?`,
    [scope.tenantId, nowIso],
  );
  let approved = 0;
  for (const row of dueRows) {
    if (await isDateLocked(db, row.work_date, scope)) continue;
    const staffUser = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [row.uid]);
    if (staffUser && await findOtShiftConflict(db, staffUser, row.work_date, row.start_time, row.end_time, scope)) continue;
    await sql.execute(
      `UPDATE ot_requests
       SET status = 'auto_approved', auto_approved_at = ?, approved_minutes = requested_minutes,
           version = version + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [nowIso, nowIso, row.id, scope.tenantId],
    );
    await appendAuditLog(db, {
      actorId: "system-cron",
      actorRole: "system",
      action: "ot.hm_window_auto_approve",
      entityType: "ot_request",
      entityId: row.id,
      details: { uid: row.uid, workDate: row.work_date, dueAt: row.auto_approve_due_at },
      at: nowIso,
    });
    approved += 1;
  }
  return { approved };
}

function parseOtFlags(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch (err) {
    console.error("ot.flags_parse_failed", err instanceof Error ? err.message : String(err));
    return [];
  }
}

export async function autoClockOutForgottenOtAfterMidnight(
  db: SqlDatabase,
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<{ closedOt: number }> {
  const sql = sqlFromScope(db, scope);
  const kl = klParts(now);
  const openRows = await sql.query<OtRequestRow>(
    `SELECT * FROM ot_requests
     WHERE tenant_id = ? AND ot_clock_in_at IS NOT NULL AND ot_clock_out_at IS NULL
       AND work_date < ? AND status NOT IN ('rejected','cancelled')`,
    [scope.tenantId, kl.date],
  );
  if (openRows.length === 0) {
    console.info("auto_ot_clock_out skipped: no previous-day open OT punches", { todayKl: kl.date });
    return { closedOt: 0 };
  }

  const nowIso = now.toISOString();
  let closedOt = 0;
  for (const row of openRows) {
    if (!row.ot_clock_in_at) {
      console.info("auto_ot_clock_out skipped: OT missing ot_clock_in_at", { otId: row.id, uid: row.uid });
      continue;
    }
    if (row.is_emergency === 1) {
      if (row.needs_post_midnight_end_time !== 1) {
        const marked = await sql.execute(
          "UPDATE ot_requests SET needs_post_midnight_end_time = 1, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND ot_clock_out_at IS NULL",
          [nowIso, row.id, scope.tenantId],
        );
        if (marked.changes !== 1) {
          console.info("auto_ot_clock_out skipped: emergency OT post-midnight flag was not updated", { otId: row.id, uid: row.uid });
        }
      } else {
        console.info("auto_ot_clock_out skipped: emergency OT already flagged for post-midnight end time", { otId: row.id, uid: row.uid });
      }
      console.info("auto_ot_clock_out skipped: emergency OT stays open until staff clock-out or post-midnight end time", {
        otId: row.id,
        uid: row.uid,
        workDate: row.work_date,
      });
      continue;
    }
    if (await isDateLocked(db, row.work_date, scope)) {
      console.info("auto_ot_clock_out skipped: month locked", { otId: row.id, uid: row.uid, workDate: row.work_date });
      continue;
    }

    const overnight = row.end_time < row.start_time;
    const { endMs } = windowBoundsUtc(row.work_date, row.start_time, row.end_time);
    if (overnight && now.getTime() < endMs) {
      console.info("auto_ot_clock_out skipped: overnight OT still within scheduled window", {
        otId: row.id,
        uid: row.uid,
        workDate: row.work_date,
        endTime: row.end_time,
      });
      continue;
    }
    if (now.getTime() < endMs) {
      console.info("auto_ot_clock_out skipped: scheduled OT end has not passed", {
        otId: row.id,
        uid: row.uid,
        workDate: row.work_date,
        endTime: row.end_time,
      });
      continue;
    }
    if (endMs <= Date.parse(row.ot_clock_in_at)) {
      console.info("auto_ot_clock_out skipped: scheduled OT end is not after OT clock-in", {
        otId: row.id,
        uid: row.uid,
        clockInAt: row.ot_clock_in_at,
        scheduledEndAt: new Date(endMs).toISOString(),
      });
      continue;
    }

    const existingAudit = await db.first<{ id: string }>(
      "SELECT id FROM audit_log WHERE action = ? AND entity_id = ? LIMIT 1",
      ["auto_ot_clock_out", row.id],
    );

    const closeUtc = new Date(endMs);
    const verifiedMinutes = verifiedOtMinutes(row, closeUtc);
    const comment = `Auto OT clock-out after midnight: forgotten OT ${row.start_time}–${row.end_time} on ${row.work_date}; closed at scheduled end ${row.end_time} Asia/Kuala_Lumpur.`;
    const flags = parseOtFlags(row.ot_flags_json);
    if (!flags.includes("auto_ot_clock_out")) flags.push("auto_ot_clock_out");
    if (!flags.includes(comment)) flags.push(comment);
    const nextReason = row.reason?.includes(comment) ? row.reason : `${row.reason ? `${row.reason} | ` : ""}${comment}`;

    const res = await sql.execute(
      `UPDATE ot_requests
       SET ot_clock_out_at = ?, ot_clock_out_time = ?, auto_closed = 1, verified_minutes = ?,
           ot_flags_json = ?, reason = ?, version = version + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ? AND ot_clock_out_at IS NULL AND version = ?`,
      [new Date(endMs).toISOString(), row.end_time, verifiedMinutes, JSON.stringify(flags), nextReason, nowIso, row.id, scope.tenantId, row.version],
    );
    if (res.changes !== 1) {
      console.info("auto_ot_clock_out skipped: concurrent OT clock-out already closed record", { otId: row.id, uid: row.uid });
      continue;
    }
    if (verifiedMinutes > 0) {
      await syncLedgerOtHours(db, row.uid, row.work_date, verifiedMinutes / 60, row.day_type, row.multiplier, nowIso, scope);
    }
    if (existingAudit) {
      console.info("auto_ot_clock_out closed OT without duplicating existing audit_log", { otId: row.id, uid: row.uid });
      closedOt += 1;
      continue;
    }
    await appendAuditLog(db, {
      actorId: "system-cron",
      actorRole: "system",
      action: "auto_ot_clock_out",
      entityType: "ot_request",
      entityId: row.id,
      details: {
        uid: row.uid,
        workDate: row.work_date,
        scheduledEnd: row.end_time,
        scheduledEndAt: new Date(endMs).toISOString(),
        overnight,
        verifiedMinutes,
        reason: "forgotten_ot_after_midnight",
        comment,
      },
      at: nowIso,
    });
    closedOt += 1;
  }
  return { closedOt };
}

async function scheduledShiftOnDateForOt(
  db: SqlDatabase,
  user: UserRecord,
  date: string,
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<ShiftWindow | null> {
  return regularShiftOn(db, user, date, scope);
}

async function shiftStartsAfterOtClockIn(
  db: SqlDatabase,
  user: UserRecord,
  otClockInAt: string,
  now: Date,
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<ShiftWindow | null> {
  const today = klParts(now).date;
  const yesterday = addDays(today, -1);
  const clockInMs = Date.parse(otClockInAt);
  const candidates = [
    await scheduledShiftOnDateForOt(db, user, yesterday, scope),
    await scheduledShiftOnDateForOt(db, user, today, scope),
  ].filter((s): s is ShiftWindow => Boolean(s && clockInMs < s.startMs && now.getTime() >= s.startMs));
  candidates.sort((a, b) => a.startMs - b.startMs);
  return candidates[0] ?? null;
}

async function ensureShiftStartOtNotification(
  db: SqlDatabase,
  row: OtRequestRow,
  shiftStart: string,
  nowIso: string,
): Promise<void> {
  const kindLabel = row.is_emergency === 1 ? "Emergency OT" : "OT";
  const existing = await db.first<{ id: string }>(
    "SELECT id FROM notifications WHERE uid = ? AND kind = ? AND ref_id = ? LIMIT 1",
    [row.uid, "ot_auto_clock_out_shift_start", row.id],
  );
  if (existing) {
    console.info("auto_ot_clock_out_shift_start skipped notification: already sent", { otId: row.id, uid: row.uid });
    return;
  }
  await db.run(
    `INSERT INTO notifications (id, uid, kind, title, body, ref_type, ref_id, created_at)
     VALUES (?, ?, 'ot_auto_clock_out_shift_start', 'Shift started · OT clocked out', ?, 'ot_request', ?, ?)`,
    [
      "shift-start-ot-" + row.id,
      row.uid,
      `Your ${kindLabel} was automatically clocked out at ${shiftStart} because your shift has started. Please clock in for your shift now.`,
      row.id,
      nowIso,
    ],
  );
}

export async function autoClockOutOpenOtAtShiftStart(
  db: SqlDatabase,
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<{ closedOt: number }> {
  const sql = sqlFromScope(db, scope);
  const openRows = await sql.query<OtRequestRow>(
    `SELECT * FROM ot_requests
     WHERE tenant_id = ? AND ot_clock_in_at IS NOT NULL AND ot_clock_out_at IS NULL
       AND status NOT IN ('rejected','cancelled')`,
    [scope.tenantId],
  );
  const nowIso = now.toISOString();
  let closedOt = 0;
  if (openRows.length === 0) {
    console.info("auto_ot_clock_out_shift_start skipped: no open OT/EOT punches", { todayKl: klParts(now).date });
  }
  for (const row of openRows) {
    if (!row.ot_clock_in_at) {
      console.info("auto_ot_clock_out_shift_start skipped: OT missing ot_clock_in_at", { otId: row.id, uid: row.uid });
      continue;
    }
    if (await isDateLocked(db, row.work_date, scope)) {
      console.info("auto_ot_clock_out_shift_start skipped: month locked", { otId: row.id, uid: row.uid, workDate: row.work_date });
      continue;
    }
    const user = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [row.uid]);
    if (!user) {
      console.info("auto_ot_clock_out_shift_start skipped: staff record missing", { otId: row.id, uid: row.uid });
      continue;
    }
    const shift = await shiftStartsAfterOtClockIn(db, user, row.ot_clock_in_at, now, scope);
    if (!shift) {
      console.info("auto_ot_clock_out_shift_start skipped: no started shift after this OT clock-in", {
        otId: row.id,
        uid: row.uid,
        clockInAt: row.ot_clock_in_at,
        todayKl: klParts(now).date,
      });
      continue;
    }
    const closeUtc = new Date(shift.startMs);
    if (closeUtc.getTime() <= Date.parse(row.ot_clock_in_at)) {
      console.info("auto_ot_clock_out_shift_start skipped: shift start is not after OT clock-in", {
        otId: row.id,
        uid: row.uid,
        clockInAt: row.ot_clock_in_at,
        shiftStartAt: closeUtc.toISOString(),
      });
      continue;
    }
    const existingAudit = await db.first<{ id: string }>(
      "SELECT id FROM audit_log WHERE action = ? AND entity_id = ? LIMIT 1",
      ["auto_ot_clock_out_shift_start", row.id],
    );
    const verifiedMinutes = verifiedOtMinutes(row, closeUtc);
    const comment = `Auto OT clock-out at scheduled shift start: open ${row.is_emergency === 1 ? "EOT" : "OT"} ${row.start_time}–${row.end_time} on ${row.work_date}; closed at shift start ${shift.start} Asia/Kuala_Lumpur.`;
    const flags = parseOtFlags(row.ot_flags_json);
    if (!flags.includes("auto_ot_clock_out_shift_start")) flags.push("auto_ot_clock_out_shift_start");
    if (!flags.includes(comment)) flags.push(comment);
    const nextReason = row.reason?.includes(comment) ? row.reason : `${row.reason ? `${row.reason} | ` : ""}${comment}`;
    const res = await sql.execute(
      `UPDATE ot_requests
       SET ot_clock_out_at = ?, ot_clock_out_time = ?, auto_closed = 1, verified_minutes = ?,
           ot_flags_json = ?, reason = ?, version = version + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ? AND ot_clock_out_at IS NULL AND version = ?`,
      [closeUtc.toISOString(), shift.start, verifiedMinutes, JSON.stringify(flags), nextReason, nowIso, row.id, scope.tenantId, row.version],
    );
    if (res.changes !== 1) {
      console.info("auto_ot_clock_out_shift_start skipped: concurrent OT clock-out already closed record", { otId: row.id, uid: row.uid });
      continue;
    }
    if (verifiedMinutes > 0) {
      await syncLedgerOtHours(db, row.uid, row.work_date, verifiedMinutes / 60, row.day_type, row.multiplier, nowIso, scope);
    }
    if (existingAudit) {
      console.info("auto_ot_clock_out_shift_start closed OT without duplicating existing audit_log", { otId: row.id, uid: row.uid });
    } else {
      await appendAuditLog(db, {
        actorId: "system-cron",
        actorRole: "system",
        action: "auto_ot_clock_out_shift_start",
        entityType: "ot_request",
        entityId: row.id,
        details: {
          uid: row.uid,
          workDate: row.work_date,
          scheduledShiftStart: shift.start,
          scheduledShiftStartAt: closeUtc.toISOString(),
          shiftDate: shift.date,
          verifiedMinutes,
          emergency: row.is_emergency === 1,
          reason: "ot_open_at_shift_start",
          comment,
        },
        at: nowIso,
      });
    }
    await ensureShiftStartOtNotification(db, row, shift.start, nowIso);
    closedOt += 1;
  }

  const closedAtStart = await sql.query<OtRequestRow>(
    `SELECT * FROM ot_requests
     WHERE tenant_id = ? AND ot_clock_out_at IS NOT NULL AND ot_flags_json LIKE '%auto_ot_clock_out_shift_start%'`,
    [scope.tenantId],
  );
  for (const row of closedAtStart) {
    const shiftStart = row.ot_clock_out_time || "";
    if (!shiftStart) {
      console.info("auto_ot_clock_out_shift_start skipped notification retry: missing clock-out time", { otId: row.id, uid: row.uid });
      continue;
    }
    await ensureShiftStartOtNotification(db, row, shiftStart, nowIso);
  }
  return { closedOt };
}

/**
 * Cron helper: regular approved OT ends automatically at its approved finish time.
 * Emergency OT is never auto-closed. Respects month lock.
 */
export async function autoCloseOpenOt(db: SqlDatabase, now = new Date(), scope: OpsTenantScope = defaultOpsScope()): Promise<{ closedOt: number }> {
  const sql = sqlFromScope(db, scope);
  const openRows = await sql.query<OtRequestRow>(
    "SELECT * FROM ot_requests WHERE tenant_id = ? AND ot_clock_in_at IS NOT NULL AND ot_clock_out_at IS NULL AND is_emergency = 0",
    [scope.tenantId],
  );
  const nowIso = now.toISOString();
  let closedOt = 0;
  for (const row of openRows) {
    if (!row.ot_clock_in_at) continue;
    const { endMs } = windowBoundsUtc(row.work_date, row.start_time, row.end_time);
    if (now.getTime() < endMs) continue;
    if (await isDateLocked(db, row.work_date, scope)) continue;

    const closeUtc = new Date(Math.max(endMs, Date.parse(row.ot_clock_in_at)));
    const close = klParts(closeUtc);
    const verifiedMinutes = verifiedOtMinutes(row, closeUtc);
    const flags: string[] = JSON.parse(row.ot_flags_json || "[]");
    if (!flags.includes("ot_auto_closed")) flags.push("ot_auto_closed");
    const res = await sql.execute(
      `UPDATE ot_requests
       SET ot_clock_out_at = ?, ot_clock_out_time = ?, auto_closed = 1, verified_minutes = ?,
           ot_flags_json = ?, version = version + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ? AND ot_clock_out_at IS NULL AND version = ?`,
      [close.iso, close.time, verifiedMinutes, JSON.stringify(flags), nowIso, row.id, scope.tenantId, row.version],
    );
    if (res.changes !== 1) continue;
    if (verifiedMinutes > 0) {
      await syncLedgerOtHours(db, row.uid, row.work_date, verifiedMinutes / 60, row.day_type, row.multiplier, nowIso, scope);
    }
    await appendAuditLog(db, {
      actorId: "system-cron",
      actorRole: "system",
      action: "ot.auto_close",
      entityType: "ot_request",
      entityId: row.id,
      details: { uid: row.uid, workDate: row.work_date, closedTime: close.time, verifiedMinutes },
      at: nowIso,
    });
    closedOt += 1;
  }
  return { closedOt };
}

export async function loadHodAwayUids(db: SqlDatabase): Promise<string[]> {
  const row = await db.first<{ value_json: string }>("SELECT value_json FROM settings WHERE key = 'hod_away_uids'");
  if (!row) return [];
  try {
    const parsed = JSON.parse(row.value_json);
    if (!Array.isArray(parsed)) {
      console.error("hod_away_uids.parse_not_array", row.value_json);
      return [];
    }
    return parsed.map(String).filter(Boolean);
  } catch (err) {
    console.error("hod_away_uids.parse_failed", err instanceof Error ? err.message : String(err));
    return [];
  }
}

export async function departmentHodIsAway(db: SqlDatabase, department: string): Promise<boolean> {
  const away = new Set(await loadHodAwayUids(db));
  if (away.size === 0) return false;
  const hods = await db.all<{ uid: string }>(
    "SELECT uid FROM users WHERE role = 'hod' AND department = ? AND active = 1",
    [department],
  );
  if (hods.length === 0) {
    console.info("hod_away.no_active_hod", department);
    return false;
  }
  return hods.some((h) => away.has(h.uid));
}

function canEditOtRegister(actor: SessionUser, department: string): boolean {
  if (isAdminLike(actor.role) || hasRole(actor, "hm") || hasRole(actor, "hr")) return true;
  return hasRole(actor, "hod") && canAccessDepartment(actor, department);
}

function otIsVoided(row: OtRequestRow): boolean {
  return parseOtFlags(row.ot_flags_json).includes("register_void");
}

export async function editOtRegisterRow(
  db: SqlDatabase,
  actor: SessionUser,
  otId: string,
  input: { startTime?: string; endTime?: string; reason?: string; status?: string; correctionReason: string },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<OtRequestRow> {
  const sql = sqlFromScope(db, scope);
  const correctionReason = String(input.correctionReason || "").trim();
  if (!correctionReason) throw new ApiError(400, "REASON_REQUIRED", "A mandatory reason is required to edit an OT Register row.");
  const row = await sql.queryOne<OtRequestRow>("SELECT * FROM ot_requests WHERE id = ? AND tenant_id = ?", [otId, scope.tenantId]);
  if (!row) throw new ApiError(404, "OT_NOT_FOUND", "OT request not found.");
  if (!canEditOtRegister(actor, row.department)) throw new ApiError(403, "FORBIDDEN", "Not permitted to edit this OT Register row.");
  if (otIsVoided(row)) throw new ApiError(409, "OT_VOIDED", "Cannot edit a voided OT Register row.");
  await assertDateNotLocked(db, row.work_date, scope);
  const startTime = input.startTime ?? row.start_time;
  const endTime = input.endTime ?? row.end_time;
  if (!isValidHhMm(startTime) || !isValidHhMm(endTime)) throw new ApiError(400, "INVALID_TIME", "startTime and endTime must be valid HH:MM.");
  const nextStatus = input.status ? String(input.status) : row.status;
  const allowedStatus = ["pending_hod", "pending_hm", "approved", "auto_approved", "rejected", "cancelled"];
  if (!allowedStatus.includes(nextStatus)) throw new ApiError(400, "INVALID_STATUS", "Unsupported OT status.");
  const requestedMinutes = durationMinutes(startTime, endTime);
  if (requestedMinutes <= 0) throw new ApiError(400, "INVALID_WINDOW", "OT start and end must span a positive duration.");
  const nowIso = now.toISOString();
  const nextReason = input.reason !== undefined ? String(input.reason) : row.reason;
  let verifiedMinutes = row.verified_minutes;
  if (row.ot_clock_in_at && row.ot_clock_out_at && (nextStatus === "approved" || nextStatus === "auto_approved")) {
    verifiedMinutes = verifiedOtMinutes({ ...row, start_time: startTime, end_time: endTime, approved_minutes: requestedMinutes, status: nextStatus as OtRequestRow["status"] }, new Date(row.ot_clock_out_at));
  } else if (nextStatus !== "approved" && nextStatus !== "auto_approved") {
    verifiedMinutes = 0;
  }
  const approvedMinutes = nextStatus === "approved" || nextStatus === "auto_approved" ? requestedMinutes : 0;
  const updated = await sql.execute(
    `UPDATE ot_requests
     SET start_time = ?, end_time = ?, requested_minutes = ?, approved_minutes = ?, verified_minutes = ?,
         reason = ?, status = ?, version = version + 1, updated_at = ?
     WHERE id = ? AND tenant_id = ? AND version = ?`,
    [startTime, endTime, requestedMinutes, approvedMinutes, verifiedMinutes, nextReason, nextStatus, nowIso, otId, scope.tenantId, row.version],
  );
  if (updated.changes !== 1) throw new ApiError(409, "OT_CONFLICT", "OT row changed concurrently. Reload and try again.");
  await syncLedgerOtHours(db, row.uid, row.work_date, verifiedMinutes / 60, row.day_type, row.multiplier, nowIso, scope);
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "ot.register_edit",
    entityType: "ot_request",
    entityId: otId,
    details: { before: { start: row.start_time, end: row.end_time, status: row.status, reason: row.reason }, after: { startTime, endTime, status: nextStatus, reason: nextReason }, correctionReason },
    at: nowIso,
  });
  const next = await sql.queryOne<OtRequestRow>("SELECT * FROM ot_requests WHERE id = ? AND tenant_id = ?", [otId, scope.tenantId]);
  if (!next) throw new Error("Failed to read updated OT");
  return omitTenantId(next as unknown as Record<string, unknown>) as unknown as OtRequestRow;
}

export async function voidOtRegisterRow(
  db: SqlDatabase,
  actor: SessionUser,
  otId: string,
  reason: string,
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<OtRequestRow> {
  const sql = sqlFromScope(db, scope);
  const voidReason = String(reason || "").trim();
  if (!voidReason) throw new ApiError(400, "REASON_REQUIRED", "A mandatory reason is required to void an OT Register row.");
  const row = await sql.queryOne<OtRequestRow>("SELECT * FROM ot_requests WHERE id = ? AND tenant_id = ?", [otId, scope.tenantId]);
  if (!row) throw new ApiError(404, "OT_NOT_FOUND", "OT request not found.");
  if (!canEditOtRegister(actor, row.department)) throw new ApiError(403, "FORBIDDEN", "Not permitted to void this OT Register row.");
  if (otIsVoided(row)) throw new ApiError(409, "OT_ALREADY_VOIDED", "OT Register row is already voided.");
  await assertDateNotLocked(db, row.work_date, scope);
  const flags = parseOtFlags(row.ot_flags_json);
  flags.push("register_void");
  const nowIso = now.toISOString();
  const updated = await sql.execute(
    `UPDATE ot_requests
     SET verified_minutes = 0, cancel_reason = ?, ot_flags_json = ?, version = version + 1, updated_at = ?
     WHERE id = ? AND tenant_id = ? AND version = ?`,
    [voidReason, JSON.stringify(flags), nowIso, otId, scope.tenantId, row.version],
  );
  if (updated.changes !== 1) throw new ApiError(409, "OT_CONFLICT", "OT row changed concurrently. Reload and try again.");
  await syncLedgerOtHours(db, row.uid, row.work_date, 0, row.day_type, row.multiplier, nowIso, scope);
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "ot.register_void",
    entityType: "ot_request",
    entityId: otId,
    details: { reason: voidReason, previousVerifiedMinutes: row.verified_minutes },
    at: nowIso,
  });
  const next = await sql.queryOne<OtRequestRow>("SELECT * FROM ot_requests WHERE id = ? AND tenant_id = ?", [otId, scope.tenantId]);
  if (!next) throw new Error("Failed to read voided OT");
  return omitTenantId(next as unknown as Record<string, unknown>) as unknown as OtRequestRow;
}

export async function deleteOtRegisterRow(
  db: SqlDatabase,
  actor: SessionUser,
  otId: string,
  reason: string,
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<{ deleted: true; id: string }> {
  if (!isAdminLike(actor.role)) throw new ApiError(403, "FORBIDDEN", "Only Admin or Superuser can delete an OT Register row.");
  const sql = sqlFromScope(db, scope);
  const deleteReason = String(reason || "").trim();
  if (!deleteReason) throw new ApiError(400, "REASON_REQUIRED", "A mandatory reason is required to delete an OT Register row.");
  const row = await sql.queryOne<OtRequestRow>("SELECT * FROM ot_requests WHERE id = ? AND tenant_id = ?", [otId, scope.tenantId]);
  if (!row) throw new ApiError(404, "OT_NOT_FOUND", "OT request not found.");
  await assertDateNotLocked(db, row.work_date, scope);
  const nowIso = now.toISOString();
  const deleted = await sql.execute("DELETE FROM ot_requests WHERE id = ? AND tenant_id = ? AND version = ?", [otId, scope.tenantId, row.version]);
  if (deleted.changes !== 1) throw new ApiError(409, "OT_CONFLICT", "OT row changed concurrently. Reload and try again.");
  await syncLedgerOtHours(db, row.uid, row.work_date, 0, row.day_type, row.multiplier, nowIso, scope);
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "ot.register_delete",
    entityType: "ot_request",
    entityId: otId,
    details: { reason: deleteReason, uid: row.uid, workDate: row.work_date },
    at: nowIso,
  });
  return { deleted: true, id: otId };
}
