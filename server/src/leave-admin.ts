import { batchWithAudit } from "./audit-log.ts";
import { ApiError, klParts, type SqlDatabase, type SqlStatement } from "./db.ts";
import { isValidLeaveDays } from "./labor-law-leave.ts";
import { annualUsageInYear, assertRangeNotLocked, carriedForwardFor, exposedCarryForward, isPastApprovedLeave, type LeaveRequestRow } from "./leave.ts";
import { canGiveHmFinalApproval, hasRole, isAdminLike, isNonStaff, parseUserRoles } from "./rbac.ts";
import { defaultOpsScope, omitTenantId, sqlFromScope, type OpsTenantScope } from "./framework/ops-scope.ts";
import { preferredStaffName, type SessionUser, type UserRecord } from "./types.ts";

type ReviewStatus = "pending_hm" | "approved" | "rejected";
type Decision = "approve" | "reject";
export const SETTLEMENT_OPTIONS = ["work_extra_days", "salary_deduct", "deduct_next_year"] as const;
export type SettlementOption = (typeof SETTLEMENT_OPTIONS)[number];

interface ReviewColumns {
  id: string;
  uid: string;
  reason: string;
  status: ReviewStatus;
  requested_by: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}
interface CarryForwardRow extends ReviewColumns { from_year: number; to_year: number; requested_days: number }
interface DeletionRow extends ReviewColumns { leave_id: string }
interface SettlementRow {
  id: string;
  uid: string;
  closing_year: number;
  option: SettlementOption;
  days_settled: number;
  note: string;
  settled_by: string;
  settled_at: string;
}

export function canRequestLeaveAdmin(actor: SessionUser): boolean {
  return hasRole(actor, "hr") || isAdminLike(actor);
}

function assertRequester(actor: SessionUser): void {
  if (!canRequestLeaveAdmin(actor)) throw new ApiError(403, "HR_REQUIRED", "Only the HR Manager can submit this request.");
}

function assertReviewer(actor: SessionUser, uid: string, decision: Decision): void {
  if (!canGiveHmFinalApproval(actor)) throw new ApiError(403, "HM_APPROVAL_REQUIRED", "Only the Hotel Manager can approve or reject this request.");
  if (decision === "approve" && actor.uid === uid) throw new ApiError(403, "SELF_APPROVAL_FORBIDDEN", "You cannot approve a request for your own leave.");
}

function yearOf(now: Date): number {
  return Number(klParts(now).date.slice(0, 4));
}

function cleanText(value: unknown, max = 300): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function isStaff(u: UserRecord): boolean {
  return u.active === 1 && !isNonStaff({ role: u.role, roles: parseUserRoles(u) });
}

async function requireStaff(db: SqlDatabase, uid: unknown): Promise<UserRecord> {
  const user = typeof uid === "string" ? await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [uid]) : null;
  if (!user || !isStaff(user)) throw new ApiError(404, "USER_NOT_FOUND", "Active staff member not found.");
  return user;
}

async function insertPending(db: SqlDatabase, stmt: SqlStatement, audit: Parameters<typeof batchWithAudit>[2]): Promise<void> {
  try {
    await batchWithAudit(db, [stmt], audit);
  } catch (err) {
    if (/UNIQUE/i.test(String(err))) throw new ApiError(409, "REQUEST_ALREADY_PENDING", "A request for this record is already awaiting Hotel Manager approval.");
    throw err;
  }
}

async function review(db: SqlDatabase, table: "leave_carry_forward_requests" | "leave_deletion_requests", row: ReviewColumns, actor: SessionUser, decision: Decision, nowIso: string, scope: OpsTenantScope): Promise<void> {
  if (row.status !== "pending_hm") throw new ApiError(409, "INVALID_REQUEST_STATE", `This request is already ${row.status}.`);
  const res = await sqlFromScope(db, scope).execute(
    `UPDATE ${table} SET status = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'pending_hm'`,
    [decision === "approve" ? "approved" : "rejected", actor.uid, nowIso, nowIso, row.id, scope.tenantId],
  );
  if (res.changes !== 1) throw new ApiError(409, "CONCURRENT_MODIFICATION", "This request was modified by another user.");
}

async function negativeBalances(db: SqlDatabase, closingYear: number, currentYear: number, scope: OpsTenantScope) {
  const sql = sqlFromScope(db, scope);
  const users = (await sql.query<UserRecord>("SELECT * FROM users WHERE active = 1 ORDER BY name ASC")).filter(isStaff);
  const rows = await sql.query<LeaveRequestRow>(
    "SELECT * FROM leave_requests WHERE tenant_id = ? AND status = 'approved' AND leave_type IN ('AL','EL') AND start_date <= ? AND end_date >= ?",
    [scope.tenantId, `${closingYear}-12-31`, `${closingYear}-01-01`],
  );
  const deductions = await sql.query<SettlementRow>(
    "SELECT * FROM leave_year_end_settlements WHERE tenant_id = ? AND closing_year = ? AND option = 'deduct_next_year'",
    [scope.tenantId, closingYear - 1],
  );
  const out: { uid: string; balance: number }[] = [];
  for (const u of users) {
    const cf = carriedForwardFor(u, closingYear, currentYear, deductions.find((d) => d.uid === u.uid)?.days_settled);
    const balance = u.al_entitlement + cf - annualUsageInYear(rows.filter((r) => r.uid === u.uid), closingYear);
    if (balance < 0) out.push({ uid: u.uid, balance });
  }
  return out;
}

function closingYearOf(raw: unknown, now: Date): number {
  const current = yearOf(now);
  if (raw === undefined || raw === null || raw === "") return current;
  const year = Number(raw);
  if (!Number.isInteger(year) || year < current - 1 || year > current) {
    throw new ApiError(400, "INVALID_YEAR", `Closing year must be ${current - 1} or ${current}.`);
  }
  return year;
}

export async function getLeaveAdminOverview(db: SqlDatabase, actor: SessionUser, now = new Date(), closingYearRaw?: unknown, scope: OpsTenantScope = defaultOpsScope()) {
  const sql = sqlFromScope(db, scope);
  if (!canRequestLeaveAdmin(actor) && !canGiveHmFinalApproval(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Only HR, Hotel Manager or Admin can view leave administration.");
  }
  const year = yearOf(now);
  const closingYear = closingYearOf(closingYearRaw, now);
  const users = await db.all<UserRecord>("SELECT * FROM users ORDER BY name ASC");
  const names = new Map(users.map((u) => [u.uid, preferredStaffName(u)]));
  const withNames = <T extends ReviewColumns>(r: T) => ({ ...r, staff_name: names.get(r.uid) ?? "", requested_by_name: names.get(r.requested_by) ?? "" });
  const carryForward = await sql.query<CarryForwardRow>("SELECT * FROM leave_carry_forward_requests WHERE tenant_id = ? ORDER BY (status = 'pending_hm') DESC, created_at DESC LIMIT 90", [scope.tenantId]);
  const deletions = await sql.query<DeletionRow>("SELECT * FROM leave_deletion_requests WHERE tenant_id = ? ORDER BY (status = 'pending_hm') DESC, created_at DESC LIMIT 90", [scope.tenantId]);
  const settlements = await sql.query<SettlementRow>("SELECT * FROM leave_year_end_settlements WHERE tenant_id = ? AND closing_year = ?", [scope.tenantId, closingYear]);
  const deductions = await sql.query<SettlementRow>("SELECT * FROM leave_year_end_settlements WHERE tenant_id = ? AND closing_year = ? AND option = 'deduct_next_year'", [scope.tenantId, year - 1]);
  const negatives = await negativeBalances(db, closingYear, year, scope);
  const deletionLeaves = deletions.length
    ? await sql.query<LeaveRequestRow>(
        `SELECT * FROM leave_requests WHERE tenant_id = ? AND id IN (${deletions.map(() => "?").join(",")})`,
        [scope.tenantId, ...deletions.map((d) => d.leave_id)],
      )
    : [];
  return {
    year,
    closingYear,
    canRequest: canRequestLeaveAdmin(actor),
    canApprove: canGiveHmFinalApproval(actor),
    staff: users.filter(isStaff).map((u) => ({
      uid: u.uid,
      name: names.get(u.uid) ?? "",
      department: u.department,
      alEntitlement: u.al_entitlement,
      carryForward: exposedCarryForward(u) ?? carriedForwardFor(u, year, year, deductions.find((d) => d.uid === u.uid)?.days_settled),
    })),
    carryForward: carryForward.map(withNames),
    deletions: deletions.map((d) => ({ ...withNames(d), leave: deletionLeaves.find((l) => l.id === d.leave_id) ?? null })),
    rollover: negatives.map((n) => {
      const s = settlements.find((x) => x.uid === n.uid);
      return { ...n, staff_name: names.get(n.uid) ?? "", settlement: s ? { ...s, settled_by_name: names.get(s.settled_by) ?? "" } : null };
    }),
  };
}

export async function requestCarryForward(db: SqlDatabase, actor: SessionUser, input: { uid?: unknown; days?: unknown; reason?: unknown }, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  assertRequester(actor);
  const user = await requireStaff(db, input.uid);
  if (!isValidLeaveDays(input.days, -366) || input.days === 0) {
    throw new ApiError(400, "INVALID_DAYS", "Carried Forward days must be a non-zero number in half-day steps.");
  }
  const toYear = yearOf(now);
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  const reason = cleanText(input.reason);
  await insertPending(db, {
    sql: "INSERT INTO leave_carry_forward_requests (id, tenant_id, uid, from_year, to_year, requested_days, reason, requested_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    params: [id, scope.tenantId, user.uid, toYear - 1, toYear, input.days, reason, actor.uid, nowIso, nowIso],
  }, {
    actorId: actor.uid, actorRole: actor.role, action: "leave.carry_forward.request", entityType: "leave_carry_forward", entityId: id,
    details: { uid: user.uid, toYear, days: input.days, reason }, at: nowIso,
  });
  const saved = await sqlFromScope(db, scope).queryOne<CarryForwardRow>("SELECT * FROM leave_carry_forward_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  return saved ? omitTenantId(saved as unknown as Record<string, unknown>) : saved;
}

export async function decideCarryForward(db: SqlDatabase, actor: SessionUser, id: string, decision: Decision, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  const sql = sqlFromScope(db, scope);
  const row = await sql.queryOne<CarryForwardRow>("SELECT * FROM leave_carry_forward_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!row) {
    assertReviewer(actor, "", decision);
    throw new ApiError(404, "REQUEST_NOT_FOUND", "Carry-forward request not found.");
  }
  assertReviewer(actor, row.uid, decision);
  if (decision === "approve" && row.to_year !== yearOf(now)) {
    throw new ApiError(409, "STALE_CARRY_FORWARD", `This request is for ${row.to_year}. Reject it and submit a new one.`);
  }
  const nowIso = now.toISOString();
  const before = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [row.uid]);
  if (!before) throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
  await review(db, "leave_carry_forward_requests", row, actor, decision, nowIso, scope);
  const stmts: SqlStatement[] = decision === "approve"
    ? [{ sql: "UPDATE users SET al_carry_forward = ?, al_carry_forward_year = ?, al_carry_forward_confirmed = 1, version = version + 1, updated_at = ? WHERE uid = ? AND version = ?", params: [row.requested_days, row.to_year, nowIso, row.uid, before.version] }]
    : [];
  await batchWithAudit(db, stmts, {
    actorId: actor.uid, actorRole: actor.role, action: `leave.carry_forward.${decision}`, entityType: "leave_carry_forward", entityId: id,
    details: { uid: row.uid, toYear: row.to_year, from: before.al_carry_forward ?? 0, to: row.requested_days, requestedBy: row.requested_by }, at: nowIso,
  });
  if (decision === "approve") {
    const after = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [row.uid]);
    if (!after || (after.al_carry_forward_confirmed ?? 0) !== 1 || after.al_carry_forward !== row.requested_days) {
      throw new ApiError(409, "CONCURRENT_MODIFICATION", "This staff member's leave record was modified by another user.");
    }
  }
  const saved = await sql.queryOne<CarryForwardRow>("SELECT * FROM leave_carry_forward_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  return saved ? omitTenantId(saved as unknown as Record<string, unknown>) : saved;
}

export function canConfirmCarryForward(actor: SessionUser): boolean {
  return hasRole(actor, "hr") || isAdminLike(actor);
}

export async function confirmCarryForward(db: SqlDatabase, actor: SessionUser, input: { uid?: unknown; days?: unknown; reason?: unknown }, now = new Date()) {
  if (!canConfirmCarryForward(actor)) throw new ApiError(403, "HR_REQUIRED", "Only the HR Manager, Admin, or Superuser can confirm carry-forward.");
  const user = await requireStaff(db, input.uid);
  if (!isValidLeaveDays(input.days, -366)) {
    throw new ApiError(400, "INVALID_DAYS", "Carried Forward days must be a number in half-day steps.");
  }
  const toYear = yearOf(now);
  const nowIso = now.toISOString();
  const reason = cleanText(input.reason);
  await batchWithAudit(db, [{
    sql: "UPDATE users SET al_carry_forward = ?, al_carry_forward_year = ?, al_carry_forward_confirmed = 1, version = version + 1, updated_at = ? WHERE uid = ? AND version = ?",
    params: [input.days, toYear, nowIso, user.uid, user.version],
  }], {
    actorId: actor.uid, actorRole: actor.role, action: "leave.carry_forward.confirm", entityType: "user", entityId: user.uid,
    details: { uid: user.uid, toYear, from: user.al_carry_forward ?? 0, to: input.days, confirmed: 1, reason }, at: nowIso,
  });
  const verified = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [user.uid]);
  if (!verified || (verified.al_carry_forward_confirmed ?? 0) !== 1 || verified.al_carry_forward !== input.days) {
    throw new ApiError(409, "CONCURRENT_MODIFICATION", "This staff member's leave record was modified by another user.");
  }
  const updated = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [user.uid]);
  if (!updated) throw new ApiError(404, "USER_NOT_FOUND", "User not found.");
  return { uid: updated.uid, alCarryForward: updated.al_carry_forward ?? 0, alCarryForwardYear: updated.al_carry_forward_year ?? toYear, alCarryForwardConfirmed: true };
}

export async function requestLeaveDeletion(db: SqlDatabase, actor: SessionUser, leaveId: string, reasonRaw: unknown, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  assertRequester(actor);
  const reason = cleanText(reasonRaw);
  if (!reason) throw new ApiError(400, "REASON_REQUIRED", "A reason is required to request deletion of past leave.");
  const leave = await sqlFromScope(db, scope).queryOne<LeaveRequestRow>("SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?", [leaveId, scope.tenantId]);
  if (!leave) throw new ApiError(404, "LEAVE_NOT_FOUND", "Leave request not found.");
  if (!isPastApprovedLeave(leave, now)) throw new ApiError(409, "INVALID_LEAVE_STATE", "Only past approved leave can be sent for deletion.");
  await assertRangeNotLocked(db, leave.start_date, leave.end_date, scope);
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  await insertPending(db, {
    sql: "INSERT INTO leave_deletion_requests (id, tenant_id, leave_id, uid, reason, requested_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    params: [id, scope.tenantId, leaveId, leave.uid, reason, actor.uid, nowIso, nowIso],
  }, {
    actorId: actor.uid, actorRole: actor.role, action: "leave.deletion.request", entityType: "leave_deletion", entityId: id,
    details: { leaveId, uid: leave.uid, reason }, at: nowIso,
  });
  const saved = await sqlFromScope(db, scope).queryOne<DeletionRow>("SELECT * FROM leave_deletion_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  return saved ? omitTenantId(saved as unknown as Record<string, unknown>) : saved;
}

export async function decideLeaveDeletion(db: SqlDatabase, actor: SessionUser, id: string, decision: Decision, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  const sql = sqlFromScope(db, scope);
  const row = await sql.queryOne<DeletionRow>("SELECT * FROM leave_deletion_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!row) {
    assertReviewer(actor, "", decision);
    throw new ApiError(404, "REQUEST_NOT_FOUND", "Deletion request not found.");
  }
  assertReviewer(actor, row.uid, decision);
  const leave = await sql.queryOne<LeaveRequestRow>("SELECT * FROM leave_requests WHERE id = ? AND tenant_id = ?", [row.leave_id, scope.tenantId]);
  if (decision === "approve") {
    if (!leave || leave.status !== "approved") throw new ApiError(409, "INVALID_LEAVE_STATE", "This leave is no longer approved.");
    await assertRangeNotLocked(db, leave.start_date, leave.end_date, scope);
  }
  const nowIso = now.toISOString();
  await review(db, "leave_deletion_requests", row, actor, decision, nowIso, scope);
  const stmts: SqlStatement[] = decision === "approve"
    ? [{ sql: "UPDATE leave_requests SET status = 'cancelled', version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'approved'", params: [nowIso, row.leave_id, scope.tenantId] }]
    : [];
  await batchWithAudit(db, stmts, {
    actorId: actor.uid, actorRole: actor.role, action: `leave.deletion.${decision}`, entityType: "leave_deletion", entityId: id,
    details: {
      leaveId: row.leave_id, uid: row.uid, reason: row.reason, requestedBy: row.requested_by,
      ...(decision === "approve" && leave ? { refundedDays: leave.days, leaveType: leave.leave_type, startDate: leave.start_date, endDate: leave.end_date } : {}),
    }, at: nowIso,
  });
  const saved = await sql.queryOne<DeletionRow>("SELECT * FROM leave_deletion_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  return saved ? omitTenantId(saved as unknown as Record<string, unknown>) : saved;
}

export async function settleNegativeLeave(db: SqlDatabase, actor: SessionUser, input: { uid?: unknown; closingYear?: unknown; option?: unknown; note?: unknown }, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  assertRequester(actor);
  const option = input.option as SettlementOption;
  if (!SETTLEMENT_OPTIONS.includes(option)) throw new ApiError(400, "INVALID_OPTION", "Choose how to settle the overdrawn leave.");
  const user = await requireStaff(db, input.uid);
  const closingYear = closingYearOf(input.closingYear, now);
  const entry = (await negativeBalances(db, closingYear, yearOf(now), scope)).find((n) => n.uid === user.uid);
  if (!entry) throw new ApiError(409, "NO_NEGATIVE_BALANCE", `No overdrawn Annual Leave for ${closingYear}.`);
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  const days = -entry.balance;
  const note = cleanText(input.note);
  try {
    await batchWithAudit(db, [{
      sql: "INSERT INTO leave_year_end_settlements (id, tenant_id, uid, closing_year, option, days_settled, note, settled_by, settled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      params: [id, scope.tenantId, user.uid, closingYear, option, days, note, actor.uid, nowIso],
    }], {
      actorId: actor.uid, actorRole: actor.role, action: "leave.year_end.settle", entityType: "leave_year_end_settlement", entityId: id,
      details: { uid: user.uid, closingYear, option, daysSettled: days, note }, at: nowIso,
    });
  } catch (err) {
    if (/UNIQUE/i.test(String(err))) throw new ApiError(409, "ALREADY_SETTLED", `Overdrawn leave for ${closingYear} is already settled.`);
    throw err;
  }
  const saved = await sqlFromScope(db, scope).queryOne<SettlementRow>("SELECT * FROM leave_year_end_settlements WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  return saved ? omitTenantId(saved as unknown as Record<string, unknown>) : saved;
}
