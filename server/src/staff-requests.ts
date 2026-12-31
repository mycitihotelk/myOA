import { appendAuditLog } from "./audit-log.ts";
import { ApiError, klParts, type SqlDatabase } from "./db.ts";
import type { RequestContext } from "./framework/context.ts";
import type { SqlAdapter } from "./framework/db.ts";
import type { OpsEvent, OpsEventBus } from "./framework/event-bus.ts";
import { createNotification } from "./notifications.ts";
import { hasRole, hasRoleInDepartment, isAdminLike, parseUserRoles } from "./rbac.ts";
import { DEPARTMENTS, preferredStaffName, type SessionUser, type UserRecord } from "./types.ts";

export type StaffRequestStatus = "pending" | "approved" | "rejected";

export interface StaffRequestRow {
  id: string;
  tenant_id: string;
  requester_id: string;
  department_id: string | null;
  room_or_area: string;
  details: string;
  urgent: number;
  status: StaffRequestStatus;
  decided_by: string | null;
  decision_comment: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

export interface StaffRequestView {
  id: string;
  requesterId: string;
  requesterName: string;
  departmentId: string | null;
  departmentName: string;
  roomOrArea: string;
  details: string;
  urgent: boolean;
  status: StaffRequestStatus;
  decidedBy: string | null;
  decidedByName: string;
  decisionComment: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  canDecide: boolean;
}

export interface StaffRequestCreatedPayload {
  requestId: string;
  requesterId: string;
  requesterName: string;
  departmentId: string | null;
  departmentName: string;
  roomOrArea: string;
  details: string;
  urgent: boolean;
  actorRole: string;
}

export interface StaffRequestDecidedPayload {
  requestId: string;
  requesterId: string;
  requesterName: string;
  departmentId: string | null;
  departmentName: string;
  roomOrArea: string;
  details: string;
  decision: "approved" | "rejected";
  comment: string;
  decidedBy: string;
  decidedByName: string;
  actorRole: string;
}

function isActiveAccount(user: UserRecord, today: string): boolean {
  if (Number(user.active) !== 1) return false;
  if (Number(user.pending) === 1) return false;
  if (user.resign_date && today > user.resign_date) return false;
  return true;
}

function userSubject(user: UserRecord) {
  return { role: user.role, department: user.department, roles: parseUserRoles(user) };
}

function canSeeAllStaffRequests(actor: SessionUser): boolean {
  return isAdminLike(actor) || hasRole(actor, "hm") || hasRole(actor, "hr");
}

function canHotelWideDecide(actor: SessionUser): boolean {
  return isAdminLike(actor) || hasRole(actor, "hm") || hasRole(actor, "superuser");
}

function managedHodDepartments(actor: SessionUser): string[] {
  return DEPARTMENTS.filter((dept) => hasRoleInDepartment(actor, "hod", dept));
}

function isDepartmentManagerOf(actor: SessionUser, departmentName: string): boolean {
  if (!departmentName) return false;
  return hasRoleInDepartment(actor, "hod", departmentName);
}

async function resolveDepartment(
  sql: SqlAdapter,
  departmentName: string,
): Promise<{ departmentId: string | null; departmentName: string }> {
  const name = departmentName.trim();
  if (!name) {
    console.error("staff_requests.department_unresolved", "requester has empty department");
    return { departmentId: null, departmentName: "" };
  }
  const row = await sql.queryOne<{ id: string; name: string }>(
    "SELECT id, name FROM departments WHERE id = ? OR name = ? LIMIT 1",
    [name, name],
  );
  if (!row) {
    console.error("staff_requests.department_row_missing", name);
    return { departmentId: name, departmentName: name };
  }
  return { departmentId: row.id, departmentName: row.name };
}

async function departmentNameForStoredId(sql: SqlAdapter, departmentId: string | null): Promise<string> {
  if (!departmentId) return "";
  const row = await sql.queryOne<{ name: string }>(
    "SELECT name FROM departments WHERE id = ? OR name = ? LIMIT 1",
    [departmentId, departmentId],
  );
  if (!row) {
    console.error("staff_requests.department_name_missing", departmentId);
    return departmentId;
  }
  return row.name;
}

async function notifyUsers(
  db: SqlDatabase,
  uids: string[],
  input: { kind: string; title: string; body: string; refId: string },
  now: Date,
): Promise<void> {
  const seen = new Set<string>();
  for (const uid of uids) {
    if (!uid || seen.has(uid)) {
      if (!uid) console.error("staff_requests.notify_skipped_empty_uid", input.kind, input.refId);
      continue;
    }
    seen.add(uid);
    try {
      await createNotification(
        db,
        { uid, kind: input.kind, title: input.title, body: input.body, refType: "staff_request", refId: input.refId },
        now,
      );
    } catch (err) {
      console.error(
        "staff_requests.notify_failed",
        uid,
        input.kind,
        input.refId,
        err instanceof Error ? err.message : String(err),
      );
      throw err;
    }
  }
}

function canDecideRequest(actor: SessionUser, departmentName: string, status: StaffRequestStatus): boolean {
  if (status !== "pending") return false;
  if (canHotelWideDecide(actor)) return true;
  return isDepartmentManagerOf(actor, departmentName);
}

async function toView(
  sql: SqlAdapter,
  actor: SessionUser,
  row: StaffRequestRow,
  usersByUid: Map<string, UserRecord>,
): Promise<StaffRequestView> {
  const requester = usersByUid.get(row.requester_id) ?? await sql.queryOne<UserRecord>("SELECT * FROM users WHERE uid = ?", [row.requester_id]);
  if (!requester) console.error("staff_requests.requester_missing", row.id, row.requester_id);
  const decider = row.decided_by
    ? (usersByUid.get(row.decided_by) ?? await sql.queryOne<UserRecord>("SELECT * FROM users WHERE uid = ?", [row.decided_by]))
    : null;
  if (row.decided_by && !decider) console.error("staff_requests.decider_missing", row.id, row.decided_by);
  const departmentName = await departmentNameForStoredId(sql, row.department_id);
  return {
    id: row.id,
    requesterId: row.requester_id,
    requesterName: preferredStaffName(requester) || row.requester_id,
    departmentId: row.department_id,
    departmentName,
    roomOrArea: row.room_or_area,
    details: row.details,
    urgent: Number(row.urgent) === 1,
    status: row.status,
    decidedBy: row.decided_by,
    decidedByName: preferredStaffName(decider),
    decisionComment: row.decision_comment,
    decidedAt: row.decided_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
    canDecide: canDecideRequest(actor, departmentName, row.status),
  };
}

function actorCanView(actor: SessionUser, row: StaffRequestRow, departmentName: string): boolean {
  if (row.requester_id === actor.uid) return true;
  if (canSeeAllStaffRequests(actor)) return true;
  return isDepartmentManagerOf(actor, departmentName);
}

export async function listStaffRequests(
  sql: SqlAdapter,
  ctx: RequestContext,
  actor: SessionUser,
): Promise<StaffRequestView[]> {
  const rows = await sql.query<StaffRequestRow>(
    "SELECT * FROM staff_requests WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 500",
    [ctx.tenantId],
  );
  const users = await sql.query<UserRecord>("SELECT * FROM users");
  const usersByUid = new Map(users.map((u) => [u.uid, u]));
  const managed = new Set(managedHodDepartments(actor));
  const seeAll = canSeeAllStaffRequests(actor);
  const out: StaffRequestView[] = [];
  for (const row of rows) {
    const departmentName = await departmentNameForStoredId(sql, row.department_id);
    const visible = row.requester_id === actor.uid || seeAll || managed.has(departmentName);
    if (!visible) continue;
    if (!actorCanView(actor, row, departmentName)) {
      console.error("staff_requests.visibility_mismatch", actor.uid, row.id);
      continue;
    }
    out.push(await toView(sql, actor, row, usersByUid));
  }
  return out;
}

function requireBoundedText(value: unknown, field: string, maxLen: number, code: string): string {
  if (typeof value !== "string") {
    throw new ApiError(400, code, field + " must be a string.");
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ApiError(400, code, field + " is required.");
  }
  if (trimmed.length > maxLen) {
    throw new ApiError(400, code, field + " must be at most " + maxLen + " characters.");
  }
  return trimmed;
}

export async function createStaffRequest(
  sql: SqlAdapter,
  ctx: RequestContext,
  eventBus: OpsEventBus,
  actor: SessionUser,
  input: { roomOrArea?: unknown; room_or_area?: unknown; details?: unknown; urgent?: unknown },
  now = new Date(),
): Promise<StaffRequestView> {
  const roomOrArea = requireBoundedText(input.room_or_area ?? input.roomOrArea, "room_or_area", 200, "INVALID_ROOM_OR_AREA");
  const details = requireBoundedText(input.details, "details", 4000, "INVALID_DETAILS");
  if (typeof input.urgent !== "boolean") throw new ApiError(400, "INVALID_URGENT", "urgent must be a boolean.");

  const requester = await sql.queryOne<UserRecord>("SELECT * FROM users WHERE uid = ?", [actor.uid]);
  if (!requester) throw new ApiError(401, "UNAUTHORIZED", "Authenticated user record was not found.");

  const resolved = await resolveDepartment(sql, requester.department || "");
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();

  const inserted = await sql.execute(
    `INSERT INTO staff_requests
      (id, tenant_id, requester_id, department_id, room_or_area, details, urgent, status, created_at, updated_at, version)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, 1)`,
    [id, ctx.tenantId, actor.uid, resolved.departmentId, roomOrArea, details, input.urgent ? 1 : 0, nowIso, nowIso],
  );
  if (inserted.changes !== 1) {
    throw new Error("Failed to insert staff_requests row");
  }

  const saved = await sql.queryOne<StaffRequestRow>(
    "SELECT * FROM staff_requests WHERE id = ? AND tenant_id = ?",
    [id, ctx.tenantId],
  );
  if (!saved) throw new Error("Failed to read inserted staff_requests row");

  const requesterName = preferredStaffName(requester) || actor.uid;
  await eventBus.publish<StaffRequestCreatedPayload>({
    topic: "staff_request.created",
    version: 1,
    tenantId: ctx.tenantId,
    propertyId: ctx.propertyId,
    idempotencyKey: `staff_request.created:${ctx.tenantId}:${id}`,
    occurredAt: nowIso,
    actorId: actor.uid,
    payload: {
      requestId: id,
      requesterId: actor.uid,
      requesterName,
      departmentId: resolved.departmentId,
      departmentName: resolved.departmentName,
      roomOrArea,
      details,
      urgent: Boolean(input.urgent),
      actorRole: actor.role,
    },
  });

  const users = await sql.query<UserRecord>("SELECT * FROM users");
  return toView(sql, actor, saved, new Map(users.map((u) => [u.uid, u])));
}

export async function decideStaffRequest(
  sql: SqlAdapter,
  ctx: RequestContext,
  eventBus: OpsEventBus,
  actor: SessionUser,
  requestId: string,
  input: { decision?: unknown; comment?: unknown },
  now = new Date(),
): Promise<StaffRequestView> {
  const decision = String(input.decision ?? "").trim();
  if (decision !== "approved" && decision !== "rejected") {
    throw new ApiError(400, "INVALID_DECISION", "decision must be 'approved' or 'rejected'.");
  }
  if (typeof input.comment !== "string") {
    throw new ApiError(400, "COMMENT_REQUIRED", "A comment is required to approve or reject a staff request.");
  }
  const comment = requireBoundedText(input.comment, "comment", 4000, "INVALID_COMMENT");

  const row = await sql.queryOne<StaffRequestRow>(
    "SELECT * FROM staff_requests WHERE id = ? AND tenant_id = ?",
    [requestId, ctx.tenantId],
  );
  if (!row) throw new ApiError(404, "STAFF_REQUEST_NOT_FOUND", "Staff request not found.");

  const departmentName = await departmentNameForStoredId(sql, row.department_id);
  if (!canHotelWideDecide(actor) && !isDepartmentManagerOf(actor, departmentName)) {
    throw new ApiError(403, "FORBIDDEN", "Only a department manager, Hotel Manager, Admin, or Superuser can decide this staff request.");
  }

  const nowIso = now.toISOString();
  const updated = await sql.execute(
    `UPDATE staff_requests
     SET status = ?, decided_by = ?, decision_comment = ?, decided_at = ?, updated_at = ?, version = version + 1
     WHERE id = ? AND tenant_id = ? AND status = 'pending'`,
    [decision, actor.uid, comment, nowIso, nowIso, requestId, ctx.tenantId],
  );
  if (updated.changes !== 1) {
    throw new ApiError(409, "ALREADY_DECIDED", "This staff request has already been decided.");
  }

  const saved = await sql.queryOne<StaffRequestRow>(
    "SELECT * FROM staff_requests WHERE id = ? AND tenant_id = ?",
    [requestId, ctx.tenantId],
  );
  if (!saved) throw new Error("Failed to read decided staff_requests row");

  const requester = await sql.queryOne<UserRecord>("SELECT * FROM users WHERE uid = ?", [row.requester_id]);
  if (!requester) console.error("staff_requests.requester_missing_on_decide", requestId, row.requester_id);
  const requesterName = preferredStaffName(requester) || row.requester_id;
  const deciderName = preferredStaffName(actor);

  await eventBus.publish<StaffRequestDecidedPayload>({
    topic: "staff_request.decided",
    version: 1,
    tenantId: ctx.tenantId,
    propertyId: ctx.propertyId,
    idempotencyKey: `staff_request.decided:${ctx.tenantId}:${requestId}:${saved.version}`,
    occurredAt: nowIso,
    actorId: actor.uid,
    payload: {
      requestId,
      requesterId: row.requester_id,
      requesterName,
      departmentId: row.department_id,
      departmentName,
      roomOrArea: row.room_or_area,
      details: row.details,
      decision,
      comment,
      decidedBy: actor.uid,
      decidedByName: deciderName,
      actorRole: actor.role,
    },
  });

  const users = await sql.query<UserRecord>("SELECT * FROM users");
  return toView(sql, actor, saved, new Map(users.map((u) => [u.uid, u])));
}

export async function handleStaffRequestCreatedEvent(
  db: SqlDatabase,
  event: OpsEvent<StaffRequestCreatedPayload>,
): Promise<void> {
  const payload = event.payload;
  if (!payload?.requestId) {
    console.error("staff_requests.created_event_missing_payload", event.idempotencyKey);
    return;
  }
  const now = new Date(event.occurredAt);
  await appendAuditLog(db, {
    actorId: event.actorId,
    actorRole: payload.actorRole,
    action: "staff_request.create",
    entityType: "staff_request",
    entityId: payload.requestId,
    details: { departmentId: payload.departmentId, roomOrArea: payload.roomOrArea, urgent: payload.urgent, tenantId: event.tenantId },
    at: event.occurredAt,
  });

  const sqlUsers = await db.all<UserRecord>("SELECT * FROM users WHERE active = 1 AND pending = 0");
  const today = klParts(now).date;
  const managers = sqlUsers
    .filter((u) => isActiveAccount(u, today))
    .filter((u) => hasRoleInDepartment(userSubject(u), "hod", payload.departmentName))
    .filter((m) => m.uid !== payload.requesterId);
  const title = `Staff request · ${payload.roomOrArea}`;
  const body = `${payload.requesterName} · ${payload.departmentName || "No department"} · ${payload.details}${payload.urgent ? " · Urgent" : ""}`;

  if (managers.length > 0) {
    await notifyUsers(
      db,
      managers.map((m) => m.uid),
      { kind: "staff_request_pending", title, body, refId: payload.requestId },
      now,
    );
    return;
  }

  console.error(
    "staff_requests.no_department_manager",
    payload.requestId,
    payload.departmentName || "(none)",
    "falling back to HM/Superuser notifications",
  );
  const fallback = sqlUsers.filter((u) => {
    if (!isActiveAccount(u, today)) return false;
    const subj = userSubject(u);
    return hasRole(subj, "hm") || hasRole(subj, "superuser");
  });
  if (fallback.length === 0) {
    console.error("staff_requests.no_hm_or_superuser_fallback", payload.requestId);
    return;
  }
  await notifyUsers(
    db,
    fallback.map((u) => u.uid),
    { kind: "staff_request_pending", title, body, refId: payload.requestId },
    now,
  );
}

export async function handleStaffRequestDecidedEvent(
  db: SqlDatabase,
  event: OpsEvent<StaffRequestDecidedPayload>,
): Promise<void> {
  const payload = event.payload;
  if (!payload?.requestId) {
    console.error("staff_requests.decided_event_missing_payload", event.idempotencyKey);
    return;
  }
  const now = new Date(event.occurredAt);
  await appendAuditLog(db, {
    actorId: event.actorId,
    actorRole: payload.actorRole,
    action: `staff_request.${payload.decision}`,
    entityType: "staff_request",
    entityId: payload.requestId,
    details: { decision: payload.decision, comment: payload.comment, departmentId: payload.departmentId, tenantId: event.tenantId },
    at: event.occurredAt,
  });

  const decisionLabel = payload.decision === "approved" ? "Approved" : "Rejected";
  await notifyUsers(
    db,
    [payload.requesterId],
    {
      kind: "staff_request_decided",
      title: `Staff request ${decisionLabel}`,
      body: `${decisionLabel} by ${payload.decidedByName}: ${payload.comment}`,
      refId: payload.requestId,
    },
    now,
  );

  const today = klParts(now).date;
  const users = await db.all<UserRecord>("SELECT * FROM users WHERE active = 1 AND pending = 0");
  const leaders = users.filter((u) => {
    if (!isActiveAccount(u, today)) return false;
    const subj = userSubject(u);
    return hasRole(subj, "hm") || hasRole(subj, "superuser");
  });
  if (leaders.length === 0) {
    console.error("staff_requests.no_hm_or_superuser_on_decide", payload.requestId, payload.decision);
    return;
  }
  await notifyUsers(
    db,
    leaders.map((u) => u.uid),
    {
      kind: "staff_request_decided",
      title: `Staff request ${decisionLabel} · ${payload.roomOrArea}`,
      body: `${payload.requesterName} · ${payload.departmentName || "No department"} · ${payload.roomOrArea} · ${payload.details} · ${decisionLabel} by ${payload.decidedByName}: ${payload.comment}`,
      refId: payload.requestId,
    },
    now,
  );
}
