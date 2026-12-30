import { batchWithAudit } from "./audit-log.ts";
import { ApiError, type SqlDatabase } from "./db.ts";
import { defaultOpsScope, opsEventKey, publishOpsEvent, sqlFromScope, type OpsTenantScope } from "./framework/ops-scope.ts";
import { assertCanUpdateRoomFields } from "./operations.ts";
import { canViewGuestRequests, hasRole, isAdminLike } from "./rbac.ts";
import type { SessionUser } from "./types.ts";

export interface SyncOpInput {
  clientOpId: string;
  entityType: "room" | "housekeeping_task" | "maintenance_ticket" | "guest_request";
  entityId: string;
  operation: "update_status";
  expectedVersion: number;
  payload: Record<string, unknown>;
}

export interface SyncOpResult {
  clientOpId: string;
  status: "committed" | "conflict";
  idempotentReplay: boolean;
  serverVersion: number;
  conflictReason?: string;
}

const TABLE_MAP: Record<SyncOpInput["entityType"], { table: string; pk: string }> = {
  room: { table: "rooms", pk: "room_number" },
  housekeeping_task: { table: "housekeeping_tasks", pk: "id" },
  maintenance_ticket: { table: "maintenance_tickets", pk: "id" },
  guest_request: { table: "guest_requests", pk: "id" },
};

const VALID_OPERATIONS = new Set(["update_status"]);

export async function processSyncOp(
  db: SqlDatabase,
  actor: SessionUser,
  input: SyncOpInput,
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<SyncOpResult> {
  if (!input.clientOpId || typeof input.clientOpId !== "string") {
    throw new ApiError(400, "INVALID_OP_ID", "clientOpId is required.");
  }
  if (!VALID_OPERATIONS.has(input.operation)) {
    throw new ApiError(400, "INVALID_OPERATION", `Unsupported sync operation: ${String(input.operation)}`);
  }

  const meta = TABLE_MAP[input.entityType];
  if (!meta) throw new ApiError(400, "UNSUPPORTED_ENTITY", `Unsupported sync entity: ${String(input.entityType)}`);

  const payloadJson = JSON.stringify(input.payload ?? {});

  // Idempotency keyed on (actor_id, client_op_id) + payload match
  const prior = await db.first<{
    actor_id: string;
    entity_type: string;
    entity_id: string;
    operation: string;
    payload_json: string;
    status: "committed" | "conflict" | "rejected";
    server_version: number | null;
    conflict_reason: string | null;
  }>(
    "SELECT actor_id, entity_type, entity_id, operation, payload_json, status, server_version, conflict_reason FROM sync_queue WHERE client_op_id = ?",
    [input.clientOpId],
  );

  if (prior) {
    if (prior.actor_id !== actor.uid) {
      throw new ApiError(409, "OP_ID_CONFLICT", "Operation ID belongs to a different user.");
    }
    if (
      prior.entity_type !== input.entityType ||
      prior.entity_id !== input.entityId ||
      prior.operation !== input.operation ||
      prior.payload_json !== payloadJson
    ) {
      throw new ApiError(409, "OP_PAYLOAD_MISMATCH", "Operation ID was already used with a different payload.");
    }
    return {
      clientOpId: input.clientOpId,
      status: prior.status === "committed" ? "committed" : "conflict",
      idempotentReplay: true,
      serverVersion: prior.server_version ?? 0,
      conflictReason: prior.conflict_reason ?? undefined,
    };
  }

  const sql = sqlFromScope(db, scope);
  const row = await sql.queryOne<Record<string, unknown>>(
    `SELECT * FROM ${meta.table} WHERE ${meta.pk} = ? AND tenant_id = ?`,
    [input.entityId, scope.tenantId],
  );
  if (!row) {
    throw new ApiError(404, "ENTITY_NOT_FOUND", `${input.entityType} ${input.entityId} not found.`);
  }

  // Role, department & assignee enforcement before mutating
  const isMgmt = isAdminLike(actor.role) || actor.role === "hm";
  if (input.entityType === "maintenance_ticket") {
    if (!isMgmt && actor.department !== "Maintenance") {
      throw new ApiError(403, "FORBIDDEN", "Only Maintenance, HM, Admin, or Superuser may update maintenance tickets.");
    }
  } else if (input.entityType === "housekeeping_task") {
    if (!isMgmt && actor.department !== "Housekeeping") {
      throw new ApiError(403, "FORBIDDEN", "Only Housekeeping, HM, Admin, or Superuser may update housekeeping tasks.");
    }
    const nextStatus = String(input.payload.status ?? "in_progress");
    const validTaskStatuses = new Set(["queued", "claimed", "in_progress", "completed", "inspected", "redo"]);
    if (!validTaskStatuses.has(nextStatus)) {
      throw new ApiError(400, "INVALID_STATUS", `Invalid housekeeping task status: ${nextStatus}`);
    }
    const isSupervisorPlus = isMgmt || hasRole(actor, "hod") || hasRole(actor, "supervisor");
    if ((nextStatus === "inspected" || nextStatus === "redo") && !isSupervisorPlus) {
      throw new ApiError(403, "FORBIDDEN", "Only HK Supervisor, HK Manager, HM, Admin, or Superuser may inspect or mark redo.");
    }
    const claimedBy = row.claimed_by as string | null;
    if (!isSupervisorPlus && claimedBy && claimedBy !== actor.uid) {
      throw new ApiError(403, "FORBIDDEN_ASSIGNEE", "Cannot update a housekeeping task claimed by another staff member.");
    }
  } else if (input.entityType === "guest_request") {
    if (!canViewGuestRequests(actor)) {
      throw new ApiError(403, "FORBIDDEN", "Guest Requests are limited to Front Office staff, Managers, HODs, HM, Admin, and Superuser.");
    }
  } else if (input.entityType === "room") {
    assertCanUpdateRoomFields(actor, row, {
      occupancyStatus: input.payload.occupancyStatus as string | undefined,
      cleanlinessStatus: input.payload.cleanlinessStatus as string | undefined,
      inspectionStatus: input.payload.inspectionStatus as string | undefined,
      blockStatus: input.payload.blockStatus as string | undefined,
      maintenanceStatus: input.payload.maintenanceStatus as string | undefined,
    });
  }

  const nowIso = now.toISOString();
  const currentVersion = Number(row.version ?? 1);

  if (currentVersion !== input.expectedVersion) {
    const reason = `Version conflict: expected ${input.expectedVersion}, server has ${currentVersion}`;
    await db.run(
      `INSERT INTO sync_queue
        (client_op_id, actor_id, entity_type, entity_id, operation, expected_version, payload_json, status, conflict_reason, server_version, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'conflict', ?, ?, ?)`,
      [input.clientOpId, actor.uid, input.entityType, input.entityId, input.operation, input.expectedVersion, payloadJson, reason, currentVersion, nowIso],
    );
    return {
      clientOpId: input.clientOpId,
      status: "conflict",
      idempotentReplay: false,
      serverVersion: currentVersion,
      conflictReason: reason,
    };
  }

  const nextVersion = currentVersion + 1;
  let updateChanges = 0;

  if (input.entityType === "room") {
    const res = await sql.execute(
      `UPDATE rooms
       SET occupancy_status = ?, cleanliness_status = ?, inspection_status = ?,
           block_status = ?, maintenance_status = ?, version = ?, updated_at = ?
       WHERE room_number = ? AND tenant_id = ? AND version = ?`,
      [
        (input.payload.occupancyStatus as string | undefined) ?? row.occupancy_status,
        (input.payload.cleanlinessStatus as string | undefined) ?? row.cleanliness_status,
        (input.payload.inspectionStatus as string | undefined) ?? row.inspection_status,
        (input.payload.blockStatus as string | undefined) ?? row.block_status,
        (input.payload.maintenanceStatus as string | undefined) ?? row.maintenance_status,
        nextVersion,
        nowIso,
        input.entityId,
        scope.tenantId,
        input.expectedVersion,
      ],
    );
    updateChanges = res.changes;
  } else {
    const status = String(input.payload.status ?? "in_progress");
    const res = await sql.execute(
      `UPDATE ${meta.table} SET status = ?, version = ?, updated_at = ? WHERE ${meta.pk} = ? AND tenant_id = ? AND version = ?`,
      [status, nextVersion, nowIso, input.entityId, scope.tenantId, input.expectedVersion],
    );
    updateChanges = res.changes;
  }

  if (updateChanges === 0) {
    const latest = await sql.queryOne<{ version: number }>(
      `SELECT version FROM ${meta.table} WHERE ${meta.pk} = ? AND tenant_id = ?`,
      [input.entityId, scope.tenantId],
    );
    const serverVer = latest?.version ?? currentVersion;
    const reason = `Concurrent version conflict: expected ${input.expectedVersion}, server has ${serverVer}`;
    await db.run(
      `INSERT INTO sync_queue
        (client_op_id, actor_id, entity_type, entity_id, operation, expected_version, payload_json, status, conflict_reason, server_version, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'conflict', ?, ?, ?)`,
      [input.clientOpId, actor.uid, input.entityType, input.entityId, input.operation, input.expectedVersion, payloadJson, reason, serverVer, nowIso],
    );
    return {
      clientOpId: input.clientOpId,
      status: "conflict",
      idempotentReplay: false,
      serverVersion: serverVer,
      conflictReason: reason,
    };
  }

  // M151: Commit sync_queue idempotency record and audit entry atomically
  await batchWithAudit(
    db,
    [
      {
        sql: `INSERT INTO sync_queue
          (client_op_id, actor_id, entity_type, entity_id, operation, expected_version, payload_json, status, server_version, processed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'committed', ?, ?)`,
        params: [input.clientOpId, actor.uid, input.entityType, input.entityId, input.operation, input.expectedVersion, payloadJson, nextVersion, nowIso],
      },
    ],
    {
      actorId: actor.uid,
      actorRole: actor.role,
      action: "sync.commit",
      entityType: input.entityType,
      entityId: input.entityId,
      details: { clientOpId: input.clientOpId, nextVersion, payload: input.payload },
      at: nowIso,
    },
  );

  const nextStatus = String(input.payload.status ?? "");
  if (input.entityType === "housekeeping_task" && nextStatus === "in_progress") {
    await publishOpsEvent(scope, {
      topic: "cleaning.started",
      idempotencyKey: opsEventKey("cleaning.started", scope.tenantId, input.entityId, nextVersion),
      occurredAt: nowIso,
      actorId: actor.uid,
      payload: { taskId: input.entityId, roomNumber: row.room_number },
    });
  } else if (input.entityType === "housekeeping_task" && nextStatus === "completed") {
    await publishOpsEvent(scope, {
      topic: "cleaning.finished",
      idempotencyKey: opsEventKey("cleaning.finished", scope.tenantId, input.entityId, nextVersion),
      occurredAt: nowIso,
      actorId: actor.uid,
      payload: { taskId: input.entityId, roomNumber: row.room_number },
    });
  } else if (input.entityType === "maintenance_ticket" && (nextStatus === "resolved" || nextStatus === "closed")) {
    await publishOpsEvent(scope, {
      topic: "maintenance.done",
      idempotencyKey: opsEventKey("maintenance.done", scope.tenantId, input.entityId, nextVersion),
      occurredAt: nowIso,
      actorId: actor.uid,
      payload: { ticketId: input.entityId, status: nextStatus },
    });
  } else if (input.entityType === "guest_request" && nextStatus === "completed") {
    await publishOpsEvent(scope, {
      topic: "guest_request.completed",
      idempotencyKey: opsEventKey("guest_request.completed", scope.tenantId, input.entityId, nextVersion),
      occurredAt: nowIso,
      actorId: actor.uid,
      payload: { requestId: input.entityId, roomNumber: row.room_number },
    });
  }

  return {
    clientOpId: input.clientOpId,
    status: "committed",
    idempotentReplay: false,
    serverVersion: nextVersion,
  };
}
