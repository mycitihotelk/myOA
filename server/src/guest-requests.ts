import { appendAuditLog } from "./audit-log.ts";
import { ApiError, type SqlDatabase } from "./db.ts";
import { defaultOpsScope, opsEventKey, publishOpsEvent, sqlFromScope, type OpsTenantScope } from "./framework/ops-scope.ts";
import { canViewGuestRequests, hasRole, isAdminLike } from "./rbac.ts";
import type { SessionUser } from "./types.ts";

interface GuestRequestRow {
  id: string;
  room_number: string;
  category: string;
  details: string;
  priority: string;
  status: string;
  assigned_to: string | null;
  created_by: string;
  completed_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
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

function toView(row: GuestRequestRow) {
  return {
    id: row.id,
    roomNumber: row.room_number,
    category: row.category,
    details: row.details,
    priority: row.priority,
    status: row.status,
    assignedTo: row.assigned_to,
    createdBy: row.created_by,
    completedAt: row.completed_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listGuestRequests(db: SqlDatabase, actor: SessionUser, scope: OpsTenantScope = defaultOpsScope()) {
  if (!canViewGuestRequests(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Guest Requests are limited to Front Office staff, Managers, HODs, HM, Admin, and Superuser.");
  }
  const rows = await sqlFromScope(db, scope).query<GuestRequestRow>(
    "SELECT * FROM guest_requests WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 200",
    [scope.tenantId],
  );
  return rows.map(toView);
}

export async function createGuestRequest(
  db: SqlDatabase,
  actor: SessionUser,
  input: { roomNumber?: unknown; room?: unknown; category?: unknown; details?: unknown; priority?: unknown },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  if (!canViewGuestRequests(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Guest Requests are limited to Front Office staff, Managers, HODs, HM, Admin, and Superuser.");
  }
  const roomNumber = requireBoundedText(input.roomNumber ?? input.room, "roomNumber", 200, "INVALID_ROOM");
  const category = requireBoundedText(input.category, "category", 200, "INVALID_CATEGORY");
  const details = requireBoundedText(input.details, "details", 4000, "INVALID_DETAILS");
  const priority = typeof input.priority === "string" || input.priority == null
    ? String(input.priority ?? "normal").trim() || "normal"
    : "";
  if (input.priority != null && typeof input.priority !== "string") {
    throw new ApiError(400, "INVALID_PRIORITY", "priority must be low, normal, or urgent.");
  }
  if (!["low", "normal", "urgent"].includes(priority)) throw new ApiError(400, "INVALID_PRIORITY", "priority must be low, normal, or urgent.");
  const sql = sqlFromScope(db, scope);
  const room = await sql.queryOne<{ room_number: string }>("SELECT room_number FROM rooms WHERE room_number = ? AND tenant_id = ?", [roomNumber, scope.tenantId]);
  if (!room) throw new ApiError(404, "ROOM_NOT_FOUND", "Room " + roomNumber + " was not found.");
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  const inserted = await sql.execute(
    `INSERT INTO guest_requests (id, tenant_id, room_number, category, details, priority, status, created_by, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?, 1, ?, ?)`,
    [id, scope.tenantId, roomNumber, category, details, priority, actor.uid, nowIso, nowIso],
  );
  if (inserted.changes !== 1) throw new Error("Failed to insert guest_requests row");
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "guest_request.create",
    entityType: "guest_request",
    entityId: id,
    details: { roomNumber, category, priority },
    at: nowIso,
  });
  const saved = await sql.queryOne<GuestRequestRow>("SELECT * FROM guest_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!saved) throw new Error("Failed to read inserted guest_requests row");
  await publishOpsEvent(scope, {
    topic: "guest_request.created",
    idempotencyKey: opsEventKey("guest_request.created", scope.tenantId, id),
    occurredAt: nowIso,
    actorId: actor.uid,
    payload: { requestId: id, roomNumber, category, details, priority },
  });
  return toView(saved);
}

export async function completeGuestRequest(
  db: SqlDatabase,
  actor: SessionUser,
  requestId: string,
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  if (!canViewGuestRequests(actor) && actor.department !== "Housekeeping" && !isAdminLike(actor) && !hasRole(actor, "hm")) {
    throw new ApiError(403, "FORBIDDEN", "Not permitted to complete this guest request.");
  }
  const sql = sqlFromScope(db, scope);
  const existing = await sql.queryOne<GuestRequestRow>("SELECT * FROM guest_requests WHERE id = ? AND tenant_id = ?", [requestId, scope.tenantId]);
  if (!existing) throw new ApiError(404, "GUEST_REQUEST_NOT_FOUND", "Guest request not found.");
  const nowIso = now.toISOString();
  const updated = await sql.execute(
    `UPDATE guest_requests
     SET status = 'completed', completed_at = ?, version = version + 1, updated_at = ?
     WHERE id = ? AND tenant_id = ? AND status IN ('open','assigned')`,
    [nowIso, nowIso, requestId, scope.tenantId],
  );
  if (updated.changes !== 1) throw new ApiError(409, "ALREADY_COMPLETED", "This guest request is no longer open.");
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "guest_request.complete",
    entityType: "guest_request",
    entityId: requestId,
    details: { roomNumber: existing.room_number },
    at: nowIso,
  });
  const saved = await sql.queryOne<GuestRequestRow>("SELECT * FROM guest_requests WHERE id = ? AND tenant_id = ?", [requestId, scope.tenantId]);
  if (!saved) throw new Error("Failed to read completed guest_requests row");
  await publishOpsEvent(scope, {
    topic: "guest_request.completed",
    idempotencyKey: opsEventKey("guest_request.completed", scope.tenantId, requestId, saved.version),
    occurredAt: nowIso,
    actorId: actor.uid,
    payload: { requestId, roomNumber: existing.room_number, category: existing.category },
  });
  return toView(saved);
}
