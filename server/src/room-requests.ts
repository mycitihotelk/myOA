import { appendAuditLog } from "./audit-log.ts";
import { ApiError, type SqlDatabase } from "./db.ts";
import { defaultOpsScope, opsEventKey, publishOpsEvent, sqlFromScope, type OpsTenantScope } from "./framework/ops-scope.ts";
import { hasRole, isAdminLike, userEffectiveDepartments } from "./rbac.ts";
import type { SessionUser } from "./types.ts";

const MAX_PHOTO_CHARS = 1_400_000;

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function isManager(actor: SessionUser): boolean {
  return isAdminLike(actor) || hasRole(actor, "hm") || hasRole(actor, "hod");
}

function inDept(actor: SessionUser, dept: string): boolean {
  return userEffectiveDepartments(actor).includes(dept);
}

export function canSeeAllBlockRequests(actor: SessionUser): boolean {
  return isManager(actor) || inDept(actor, "Front Office");
}

async function requireRoom(db: SqlDatabase, room: string, scope: OpsTenantScope) {
  if (!room) throw new ApiError(400, "INVALID_ROOM", "Please enter a room number.");
  const found = await sqlFromScope(db, scope).queryOne<{ room_number: string }>(
    "SELECT room_number FROM rooms WHERE room_number = ? AND tenant_id = ?",
    [room, scope.tenantId],
  );
  if (!found) throw new ApiError(404, "ROOM_NOT_FOUND", "Room " + room + " was not found.");
}

interface BlockRow {
  id: string;
  room_number: string;
  action: "block" | "unblock";
  reason: string;
  requested_by_uid: string;
  requested_by_name: string;
  requested_by_department: string;
  photo_data: string | null;
  status: string;
  created_at: string;
  resolved_at: string | null;
}

function toBlockRequest(r: BlockRow) {
  return {
    id: r.id,
    room: r.room_number,
    action: r.action === "block" ? "Block" : "Unblock",
    reason: r.reason,
    requestedByUid: r.requested_by_uid,
    requestedBy: r.requested_by_name,
    department: r.requested_by_department,
    photo: r.photo_data ?? null,
    status: r.status === "done_in_pms" ? "Done in PMS" : "Requested",
    createdAt: r.created_at,
    resolvedAt: r.resolved_at,
  };
}

export async function listRoomBlocks(db: SqlDatabase, actor: SessionUser, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  const sql = sqlFromScope(db, scope);
  const all = canSeeAllBlockRequests(actor);
  const rows = all
    ? await sql.query<BlockRow>("SELECT * FROM room_block_requests WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 200", [scope.tenantId])
    : await sql.query<BlockRow>("SELECT * FROM room_block_requests WHERE tenant_id = ? AND requested_by_uid = ? ORDER BY created_at DESC LIMIT 200", [scope.tenantId, actor.uid]);
  const blocked = await sql.query<{ room_number: string; floor: number; room_type: string; pms_blocked_by: string | null; pms_blocked_at: string | null; pms_block_reason: string | null }>(
    "SELECT room_number, floor, room_type, pms_blocked_by, pms_blocked_at, pms_block_reason FROM rooms WHERE tenant_id = ? AND is_blocked = 1 ORDER BY room_number ASC",
    [scope.tenantId],
  );
  return {
    scope: all ? "all" : "own",
    requests: rows.map(toBlockRequest),
    blockedRooms: blocked.map((b) => {
      const at = b.pms_blocked_at ? Date.parse(b.pms_blocked_at) : NaN;
      return {
        room: b.room_number,
        floor: b.floor,
        roomType: b.room_type,
        blockedBy: b.pms_blocked_by,
        blockedAt: b.pms_blocked_at,
        reason: b.pms_block_reason,
        blockedMinutes: Number.isFinite(at) ? Math.max(0, Math.floor((now.getTime() - at) / 60_000)) : null,
      };
    }),
  };
}

export async function createRoomBlockRequest(
  db: SqlDatabase,
  actor: SessionUser,
  input: { room?: string; action?: string; reason?: string; photo?: string | null },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  const room = text(input.room, 16);
  await requireRoom(db, room, scope);
  const action = text(input.action, 16).toLowerCase();
  if (action !== "block" && action !== "unblock") throw new ApiError(400, "INVALID_ACTION", "Choose Block or Unblock.");
  const reason = text(input.reason, 500);
  if (!reason) throw new ApiError(400, "INVALID_REASON", "Please enter a reason.");
  let photo: string | null = null;
  if (input.photo) {
    if (typeof input.photo !== "string" || !/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(input.photo)) {
      throw new ApiError(400, "INVALID_PHOTO", "The photo must be a PNG, JPEG, WebP or GIF image.");
    }
    if (input.photo.length > MAX_PHOTO_CHARS) throw new ApiError(413, "PHOTO_TOO_LARGE", "The photo is too large. Please use a smaller image.");
    photo = input.photo;
  }
  const sql = sqlFromScope(db, scope);
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  const inserted = await sql.execute(
    `INSERT INTO room_block_requests (id, tenant_id, room_number, action, reason, requested_by_uid, requested_by_name, requested_by_department, photo_data, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?)`,
    [id, scope.tenantId, room, action, reason, actor.uid, actor.name, actor.department, photo, nowIso],
  );
  if (inserted.changes !== 1) throw new Error("Failed to insert room_block_requests row");
  await appendAuditLog(db, { actorId: actor.uid, actorRole: actor.role, action: "room_block_requested", entityType: "room_block_request", entityId: id, details: { room, action }, at: nowIso });
  const row = await sql.queryOne<BlockRow>("SELECT * FROM room_block_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!row) throw new Error("Failed to read inserted room_block_requests row");
  return { request: toBlockRequest(row) };
}

interface PciRow {
  id: string;
  room_number: string;
  status: "waiting" | "in_progress" | "completed";
  requested_by_uid: string;
  requested_by_name: string;
  inspector_uid: string | null;
  inspector_name: string | null;
  outcome: "all_ok" | "damaged" | null;
  details_json: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  updated_at: string;
}

function pciDetails(r: PciRow): Record<string, unknown> {
  try { return JSON.parse(r.details_json) as Record<string, unknown>; } catch (err) {
    console.error("pci.details_parse_failed", r.id, err instanceof Error ? err.message : String(err));
    return {};
  }
}

function toPci(r: PciRow) {
  return {
    id: r.id,
    room: r.room_number,
    status: r.status,
    requestedBy: r.requested_by_name,
    createdAt: r.created_at,
    inspector: r.inspector_name,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    outcome: r.outcome,
    details: pciDetails(r),
  };
}

const canRequestPci = (a: SessionUser) => isAdminLike(a) || hasRole(a, "hm") || inDept(a, "Front Office");
const canInspectPci = (a: SessionUser) => isAdminLike(a) || hasRole(a, "hm") || inDept(a, "Housekeeping");

export async function listActivePci(db: SqlDatabase, actor: SessionUser, scope: OpsTenantScope = defaultOpsScope()) {
  const sql = sqlFromScope(db, scope);
  const active = await sql.query<PciRow>("SELECT * FROM pci_requests WHERE tenant_id = ? AND status IN ('waiting','in_progress') ORDER BY created_at ASC", [scope.tenantId]);
  const followUpAllowed = canRequestPci(actor) || inDept(actor, "Maintenance") || (inDept(actor, "Housekeeping") && (hasRole(actor, "supervisor") || hasRole(actor, "hod")));
  const followUps = followUpAllowed
    ? (await sql.query<PciRow>("SELECT * FROM pci_requests WHERE tenant_id = ? AND status = 'completed' ORDER BY completed_at DESC LIMIT 50", [scope.tenantId])).filter((r) => !pciDetails(r).closedBy).map(toPci)
    : [];
  return { active: active.map(toPci), followUps };
}

export async function createPci(db: SqlDatabase, actor: SessionUser, input: { room?: string }, now = new Date(), scope: OpsTenantScope = defaultOpsScope()) {
  if (!canRequestPci(actor)) throw new ApiError(403, "FORBIDDEN", "Only Front Office can request a Pre-Checkout Inspection.");
  const room = text(input.room, 16);
  await requireRoom(db, room, scope);
  const sql = sqlFromScope(db, scope);
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  const res = await sql.execute(
    `INSERT INTO pci_requests (id, tenant_id, room_number, status, requested_by_uid, requested_by_name, created_at, updated_at)
     SELECT ?, ?, ?, 'waiting', ?, ?, ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM pci_requests WHERE tenant_id = ? AND room_number = ? AND status IN ('waiting','in_progress'))`,
    [id, scope.tenantId, room, actor.uid, actor.name, nowIso, nowIso, scope.tenantId, room],
  );
  if (!res.changes) throw new ApiError(409, "PCI_ALREADY_ACTIVE", "An active PCI already exists for Room " + room + ".");
  await appendAuditLog(db, { actorId: actor.uid, actorRole: actor.role, action: "pci_requested", entityType: "pci", entityId: id, details: { room }, at: nowIso });
  const saved = await sql.queryOne<PciRow>("SELECT * FROM pci_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!saved) throw new Error("Failed to read inserted pci_requests row");
  await publishOpsEvent(scope, {
    topic: "pci.requested",
    idempotencyKey: opsEventKey("pci.requested", scope.tenantId, id),
    occurredAt: nowIso,
    actorId: actor.uid,
    payload: { pciId: id, roomNumber: room },
  });
  return { pci: toPci(saved) };
}

export async function updatePci(
  db: SqlDatabase,
  actor: SessionUser,
  id: string,
  input: { action?: string; outcome?: string; category?: string; comment?: string; photo?: boolean; followUp?: Record<string, unknown> },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  const sql = sqlFromScope(db, scope);
  const row = await sql.queryOne<PciRow>("SELECT * FROM pci_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!row) throw new ApiError(404, "PCI_NOT_FOUND", "PCI not found.");
  const nowIso = now.toISOString();
  if (input.action === "start") {
    if (!canInspectPci(actor)) throw new ApiError(403, "FORBIDDEN", "Only Housekeeping can start a PCI.");
    const res = await sql.execute("UPDATE pci_requests SET status = 'in_progress', inspector_uid = ?, inspector_name = ?, started_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'waiting'", [actor.uid, actor.name, nowIso, nowIso, id, scope.tenantId]);
    if (!res.changes) throw new ApiError(409, "PCI_NOT_WAITING", "This PCI is no longer waiting.");
  } else if (input.action === "complete") {
    if (!canInspectPci(actor)) throw new ApiError(403, "FORBIDDEN", "Only Housekeeping can complete a PCI.");
    if (row.inspector_uid && row.inspector_uid !== actor.uid && !isManager(actor)) {
      throw new ApiError(403, "PCI_ASSIGNED_TO_OTHER", "This PCI is already in progress by another inspector.");
    }
    if (input.outcome !== "all_ok" && input.outcome !== "damaged") throw new ApiError(400, "INVALID_OUTCOME", "PCI outcome must be all_ok or damaged.");
    const details = input.outcome === "damaged" ? { category: text(input.category, 40), comment: text(input.comment, 500), photo: !!input.photo } : {};
    const res = await sql.execute(
      `UPDATE pci_requests SET status = 'completed', outcome = ?, details_json = ?, inspector_uid = ?, inspector_name = ?,
         started_at = COALESCE(started_at, ?), completed_at = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ? AND status IN ('waiting','in_progress')`,
      [input.outcome, JSON.stringify(details), actor.uid, actor.name, nowIso, nowIso, nowIso, id, scope.tenantId],
    );
    if (!res.changes) throw new ApiError(409, "PCI_ALREADY_COMPLETED", "This PCI is already completed.");
  } else if (input.action === "follow_up") {
    if (row.status !== "completed") throw new ApiError(409, "PCI_NOT_COMPLETED", "Complete the PCI first.");
    const isFoOrMgmt = canRequestPci(actor);
    const isMaintOrHkSup = isManager(actor) || inDept(actor, "Maintenance") || (inDept(actor, "Housekeeping") && (hasRole(actor, "supervisor") || hasRole(actor, "hod")));
    if (!isFoOrMgmt && !isMaintOrHkSup) throw new ApiError(403, "FORBIDDEN", "Not permitted to update PCI follow-up.");
    const details = pciDetails(row);
    const fu = input.followUp ?? {};
    if (fu.foDecision !== undefined || fu.foResolution !== undefined || fu.closedBy !== undefined || fu.close === true) {
      if (!isFoOrMgmt) throw new ApiError(403, "FORBIDDEN", "Only Front Office or Management may record FO decisions or close a PCI.");
      if (typeof fu.foDecision === "string") {
        details.foDecision = text(fu.foDecision, 300);
        details.foAckBy = actor.name;
        details.foAckAt = nowIso;
      }
      if (typeof fu.foResolution === "string") {
        details.foResolution = text(fu.foResolution, 300);
      }
      if (fu.close === true || (typeof fu.closedBy === "string" && fu.closedBy.trim())) {
        details.closedBy = actor.name;
        details.closedAt = nowIso;
      }
    }
    if (fu.fixMode !== undefined || fu.replacedItem !== undefined) {
      if (!isMaintOrHkSup) throw new ApiError(403, "FORBIDDEN", "Only Maintenance, HK Supervisor+, or Management may record PCI repairs.");
      if (typeof fu.fixMode === "string") {
        details.fixMode = text(fu.fixMode, 300);
        details.fixBy = actor.name;
        details.fixAt = nowIso;
      }
      if (typeof fu.replacedItem === "string") {
        details.replacedItem = text(fu.replacedItem, 300);
      }
    }
    if (typeof fu.roomReleased === "boolean") {
      if (!isFoOrMgmt && !isMaintOrHkSup) throw new ApiError(403, "FORBIDDEN", "Not permitted to release room.");
      details.roomReleased = fu.roomReleased;
      details.roomReleasedBy = actor.name;
      details.roomReleasedAt = nowIso;
    }
    const followed = await sql.execute("UPDATE pci_requests SET details_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?", [JSON.stringify(details), nowIso, id, scope.tenantId]);
    if (followed.changes !== 1) throw new Error("Failed to update pci_requests follow-up");
  } else {
    throw new ApiError(400, "INVALID_ACTION", "Unknown PCI action.");
  }
  await appendAuditLog(db, { actorId: actor.uid, actorRole: actor.role, action: "pci." + input.action, entityType: "pci", entityId: id, details: { room: row.room_number }, at: nowIso });
  const saved = await sql.queryOne<PciRow>("SELECT * FROM pci_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!saved) throw new Error("Failed to read updated pci_requests row");
  if (input.action === "complete") {
    await publishOpsEvent(scope, {
      topic: "pci.completed",
      idempotencyKey: opsEventKey("pci.completed", scope.tenantId, id),
      occurredAt: nowIso,
      actorId: actor.uid,
      payload: { pciId: id, roomNumber: row.room_number, outcome: input.outcome },
    });
  }
  return { pci: toPci(saved) };
}
