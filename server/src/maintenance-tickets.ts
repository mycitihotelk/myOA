import { appendAuditLog } from "./audit-log.ts";
import { ApiError, type SqlDatabase } from "./db.ts";
import { defaultOpsScope, opsEventKey, publishOpsEvent, sqlFromScope, type OpsTenantScope } from "./framework/ops-scope.ts";
import { hasRole, isAdminLike } from "./rbac.ts";
import type { SessionUser } from "./types.ts";

interface TicketRow {
  id: string;
  room_number: string | null;
  area: string;
  title: string;
  description: string;
  priority: string;
  status: string;
  blocks_room: number;
  reported_by: string;
  assigned_to: string | null;
  resolved_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

function canUseTickets(actor: SessionUser): boolean {
  return isAdminLike(actor) || hasRole(actor, "hm") || actor.department === "Maintenance" || actor.department === "Housekeeping" || actor.department === "Front Office";
}

function toView(row: TicketRow) {
  return {
    id: row.id,
    roomNumber: row.room_number,
    area: row.area,
    title: row.title,
    description: row.description,
    priority: row.priority,
    status: row.status,
    blocksRoom: Number(row.blocks_room) === 1,
    reportedBy: row.reported_by,
    assignedTo: row.assigned_to,
    resolvedAt: row.resolved_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listMaintenanceTickets(db: SqlDatabase, actor: SessionUser, scope: OpsTenantScope = defaultOpsScope()) {
  if (!canUseTickets(actor)) throw new ApiError(403, "FORBIDDEN", "Maintenance tickets are visible only to Maintenance, Housekeeping, Front Office, HM, Admin, and Superuser.");
  const rows = await sqlFromScope(db, scope).query<TicketRow>(
    "SELECT * FROM maintenance_tickets WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 200",
    [scope.tenantId],
  );
  return rows.map(toView);
}

export async function createMaintenanceTicket(
  db: SqlDatabase,
  actor: SessionUser,
  input: { roomNumber?: unknown; room?: unknown; area?: unknown; title?: unknown; description?: unknown; priority?: unknown; blocksRoom?: unknown },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  if (!canUseTickets(actor)) throw new ApiError(403, "FORBIDDEN", "Only Maintenance, Housekeeping, Front Office, HM, Admin, or Superuser may create maintenance tickets.");
  const title = String(input.title ?? "").trim();
  if (!title) throw new ApiError(400, "INVALID_TITLE", "title is required.");
  const roomNumber = String(input.roomNumber ?? input.room ?? "").trim() || null;
  const area = String(input.area ?? "").trim();
  const description = String(input.description ?? "").trim();
  const priority = String(input.priority ?? "normal").trim() || "normal";
  if (!["low", "normal", "high", "urgent"].includes(priority)) throw new ApiError(400, "INVALID_PRIORITY", "priority must be low, normal, high, or urgent.");
  const sql = sqlFromScope(db, scope);
  if (roomNumber) {
    const room = await sql.queryOne<{ room_number: string }>("SELECT room_number FROM rooms WHERE room_number = ? AND tenant_id = ?", [roomNumber, scope.tenantId]);
    if (!room) throw new ApiError(404, "ROOM_NOT_FOUND", "Room " + roomNumber + " was not found.");
  }
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  const inserted = await sql.execute(
    `INSERT INTO maintenance_tickets
      (id, tenant_id, room_number, area, title, description, priority, status, blocks_room, reported_by, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, 1, ?, ?)`,
    [id, scope.tenantId, roomNumber, area, title, description, priority, input.blocksRoom ? 1 : 0, actor.uid, nowIso, nowIso],
  );
  if (inserted.changes !== 1) throw new Error("Failed to insert maintenance_tickets row");
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "maintenance_ticket.create",
    entityType: "maintenance_ticket",
    entityId: id,
    details: { roomNumber, title, priority },
    at: nowIso,
  });
  const saved = await sql.queryOne<TicketRow>("SELECT * FROM maintenance_tickets WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!saved) throw new Error("Failed to read inserted maintenance_tickets row");
  return toView(saved);
}

export async function resolveMaintenanceTicket(
  db: SqlDatabase,
  actor: SessionUser,
  ticketId: string,
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  if (!isAdminLike(actor) && !hasRole(actor, "hm") && actor.department !== "Maintenance") {
    throw new ApiError(403, "FORBIDDEN", "Only Maintenance, HM, Admin, or Superuser may resolve maintenance tickets.");
  }
  const sql = sqlFromScope(db, scope);
  const existing = await sql.queryOne<TicketRow>("SELECT * FROM maintenance_tickets WHERE id = ? AND tenant_id = ?", [ticketId, scope.tenantId]);
  if (!existing) throw new ApiError(404, "TICKET_NOT_FOUND", "Maintenance ticket not found.");
  const nowIso = now.toISOString();
  const updated = await sql.execute(
    `UPDATE maintenance_tickets
     SET status = 'resolved', resolved_at = ?, version = version + 1, updated_at = ?
     WHERE id = ? AND tenant_id = ? AND status IN ('open','in_progress')`,
    [nowIso, nowIso, ticketId, scope.tenantId],
  );
  if (updated.changes !== 1) throw new ApiError(409, "ALREADY_RESOLVED", "This maintenance ticket is already resolved.");
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "maintenance_ticket.resolve",
    entityType: "maintenance_ticket",
    entityId: ticketId,
    details: { roomNumber: existing.room_number },
    at: nowIso,
  });
  const saved = await sql.queryOne<TicketRow>("SELECT * FROM maintenance_tickets WHERE id = ? AND tenant_id = ?", [ticketId, scope.tenantId]);
  if (!saved) throw new Error("Failed to read resolved maintenance_tickets row");
  await publishOpsEvent(scope, {
    topic: "maintenance.done",
    idempotencyKey: opsEventKey("maintenance.done", scope.tenantId, ticketId, saved.version),
    occurredAt: nowIso,
    actorId: actor.uid,
    payload: { ticketId, roomNumber: existing.room_number, title: existing.title },
  });
  return toView(saved);
}
