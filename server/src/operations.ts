import { appendAuditLog } from "./audit-log.ts";
import { ApiError, klParts, maskIdLast4, type SqlDatabase } from "./db.ts";
import { defaultOpsScope, omitTenantId, omitTenantIdRows, opsEventKey, publishOpsEvent, sqlFromScope, type OpsTenantScope } from "./framework/ops-scope.ts";
import { assertCanMutateMaintenanceInventory, canAccessDepartment, canViewMaintenanceTeamTools, canViewFullGuestId, hasAssignableRole, hasDeptHod, hasRole, isAdminLike, isHkCleaningStaff } from "./rbac.ts";
import { resolveEffectiveDay, type RosterRow, type ShiftRow } from "./rosters.ts";
import { loadHolidayMap } from "./holidays.ts";
import type { SessionUser, UserRecord } from "./types.ts";

const VALID_OCCUPANCY = new Set(["vacant", "occupied", "due_in", "due_out", "stayover"]);
const VALID_CLEANLINESS = new Set(["clean", "dirty", "in_progress"]);
const VALID_INSPECTION = new Set(["pending", "inspected", "redo"]);
const VALID_BLOCK = new Set(["none", "dnd", "refused", "ooo", "oos"]);
const VALID_MAINTENANCE = new Set(["ok", "open_fault", "blocked"]);

// ============================================================================
// 135 Rooms & Housekeeping / Guest Requests / Maintenance Tickets
// ============================================================================

export async function listRooms(db: SqlDatabase, floor?: number, scope: OpsTenantScope = defaultOpsScope()) {
  const sql = sqlFromScope(db, scope);
  const query = `SELECT r.*,
    t.id AS task_id,
    t.task_type AS task_type,
    t.status AS task_status,
    t.claimed_by AS assigned_to_uid,
    u.name AS assigned_to_name, u.nickname AS assigned_to_nickname,
    t.claimed_at AS task_claimed_at,
    t.started_at AS task_started_at,
    t.expected_finish_at AS task_expected_finish_at,
    t.completed_at AS task_completed_at,
    iu.name AS task_inspected_by_name, iu.nickname AS task_inspected_by_nickname,
    t.inspected_at AS task_inspected_at,
    p.stay_kind AS pms_stay_kind,
    p.guest_name AS guest_name,
    p.reservation_no AS reservation_no,
    p.check_in AS check_in,
    p.check_out AS check_out,
    p.updated_at AS pms_synced_at,
    json_extract(p.details_json, '$.dirtyReason') AS pms_dirty_reason,
    json_extract(p.details_json, '$.guest.folioNo') AS pms_folio_no,
    json_extract(p.details_json, '$.cleanliness') AS pms_cleanliness
  FROM rooms r
  LEFT JOIN pms_room_state p ON p.room_number = r.room_number AND p.tenant_id = r.tenant_id
  LEFT JOIN housekeeping_tasks t ON t.id = (
    SELECT ht.id FROM housekeeping_tasks ht
    WHERE ht.room_number = r.room_number AND ht.tenant_id = r.tenant_id
    ORDER BY ht.updated_at DESC, ht.created_at DESC
    LIMIT 1
  )
  LEFT JOIN users u ON u.uid = t.claimed_by
  LEFT JOIN users iu ON iu.uid = t.inspected_by`;
  const rows = floor !== undefined
    ? await sql.query<Record<string, unknown>>(query + " WHERE r.tenant_id = ? AND r.floor = ? ORDER BY r.room_number ASC", [scope.tenantId, floor])
    : await sql.query<Record<string, unknown>>(query + " WHERE r.tenant_id = ? ORDER BY r.floor ASC, r.room_number ASC", [scope.tenantId]);
  return omitTenantIdRows(rows);
}

export function canManageHousekeepingDispatch(actor: SessionUser): boolean {
  if (isAdminLike(actor) || hasRole(actor, "hm")) return true;
  if (hasDeptHod(actor, "Housekeeping") || hasDeptHod(actor, "Front Office")) return true;
  if (hasAssignableRole(actor, "hk_supervisor")) return true;
  if (actor.department === "Housekeeping" && hasRole(actor, "supervisor")) return true;
  return false;
}

export async function listHousekeepingShiftStaff(
  db: SqlDatabase,
  actor: SessionUser,
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  const allowed =
    canManageHousekeepingDispatch(actor) ||
    actor.department === "Housekeeping" ||
    actor.department === "Front Office";
  if (!allowed) {
    throw new ApiError(403, "FORBIDDEN", "Not permitted to view Housekeeping shift staff.");
  }
  const todayYmd = klParts(now).date;
  const yearMonth = todayYmd.slice(0, 7);

  const hkUsers = await db.all<UserRecord>(
    `SELECT * FROM users
     WHERE active = 1 AND department = 'Housekeeping'
     ORDER BY name ASC`,
  );
  const rosterRows = await db.all<RosterRow>(
    "SELECT * FROM rosters WHERE tenant_id = ? AND year_month = ?",
    [scope.tenantId, yearMonth],
  );
  const rosterByUid = new Map(rosterRows.map((r) => [r.uid, r]));
  const holidays = await loadHolidayMap(db);
  const shifts = await db.all<ShiftRow>("SELECT * FROM shifts WHERE tenant_id = ?", [scope.tenantId]);
  const shiftByCode = new Map(shifts.map((s) => [s.code, s]));

  // Today's effective day = weekly pattern + default shift, with published roster overrides and
  // national holidays applied (same resolver as the staff calendar). Only working days are on shift.
  const staff: Array<{
    uid: string;
    name: string;
    nickname?: string;
    role: string;
    department: string;
    shiftCode: string;
    shiftStart: string | null;
    shiftEnd: string | null;
    dayType: string;
    onShift: boolean;
  }> = [];
  for (const u of hkUsers) {
    if (!isHkCleaningStaff(u)) continue;
    const roster = rosterByUid.get(u.uid) ?? null;
    const eff = await resolveEffectiveDay(db, u, todayYmd, false, { holidays, roster }, scope);
    if (eff.dayType !== "W" || eff.resigned) continue;
    const shift = eff.shiftCode ? shiftByCode.get(eff.shiftCode) : undefined;
    staff.push({
      uid: u.uid,
      name: u.name,
      nickname: String(u.nickname ?? "").trim(),
      role: u.role,
      department: u.department,
      shiftCode: eff.shiftCode || u.default_shift_code || "",
      shiftStart: shift?.start_time ?? null,
      shiftEnd: shift?.end_time ?? null,
      dayType: eff.dayType,
      onShift: true,
    });
  }

  const rosterPublished = hkUsers.some((u) => rosterByUid.get(u.uid)?.status === "published");
  return { date: todayYmd, rosterPublished, staff };
}

export async function assignOrUpdateRoomTask(
  db: SqlDatabase,
  actor: SessionUser,
  roomNumber: string,
  input: {
    assigneeUid?: string | null;
    assigneeName?: string | null;
    action?: "assign" | "start" | "complete" | "inspect";
    taskType?: "checkout" | "stayover" | "deep_clean" | "inspection" | "turndown";
    expectedMinutes?: number;
  },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  const action = input.action ?? "assign";
  const VALID_HK_ACTIONS = new Set(["assign", "start", "complete", "inspect"]);
  if (!VALID_HK_ACTIONS.has(action)) {
    throw new ApiError(400, "INVALID_ACTION", `Unsupported housekeeping action: ${String(action)}`);
  }
  const VALID_TASK_TYPES = new Set(["checkout", "stayover", "deep_clean", "inspection", "turndown"]);
  if (input.taskType !== undefined && !VALID_TASK_TYPES.has(input.taskType)) {
    throw new ApiError(400, "INVALID_TASK_TYPE", `Unsupported taskType: ${String(input.taskType)}`);
  }
  const isDispatcher = canManageHousekeepingDispatch(actor);
  if (action === "assign") {
    if (!isDispatcher) {
      throw new ApiError(403, "FORBIDDEN", "Only HK Supervisor, HK Manager, FO Manager, HM, Admin, or Superuser can reassign rooms.");
    }
  } else if (action === "start" || action === "complete") {
    if (!isDispatcher && actor.department !== "Housekeeping") {
      throw new ApiError(403, "FORBIDDEN", "Only Housekeeping or dispatch managers can start or complete cleaning.");
    }
  } else if (action === "inspect") {
    const canInspect =
      isAdminLike(actor) ||
      hasRole(actor, "hm") ||
      hasDeptHod(actor, "Housekeeping") ||
      hasAssignableRole(actor, "hk_supervisor") ||
      (actor.department === "Housekeeping" && hasRole(actor, "supervisor"));
    if (!canInspect) {
      throw new ApiError(403, "FORBIDDEN", "Only HK Supervisor, HK Manager, HM, Admin, or Superuser can inspect rooms.");
    }
  }

  const sql = sqlFromScope(db, scope);
  const room = await sql.queryOne<Record<string, unknown>>("SELECT * FROM rooms WHERE room_number = ? AND tenant_id = ?", [roomNumber, scope.tenantId]);
  if (!room) throw new ApiError(404, "ROOM_NOT_FOUND", `Room ${roomNumber} not found.`);

  let resolvedUid: string | null | undefined = input.assigneeUid;
  if (resolvedUid === undefined && input.assigneeName !== undefined) {
    if (!input.assigneeName || input.assigneeName === "Unassigned") {
      resolvedUid = null;
    } else {
      const matched = await sql.queryOne<{ uid: string }>(
        "SELECT uid FROM users WHERE active = 1 AND (lower(name) = lower(?) OR uid = ?) LIMIT 1",
        [input.assigneeName.trim(), input.assigneeName.trim()],
      );
      if (!matched) {
        throw new ApiError(404, "USER_NOT_FOUND", `Assignee "${input.assigneeName}" not found.`);
      }
      resolvedUid = matched.uid;
    }
  } else if (typeof resolvedUid === "string" && resolvedUid.trim()) {
    const matched = await sql.queryOne<{ uid: string }>("SELECT uid FROM users WHERE uid = ? AND active = 1", [resolvedUid.trim()]);
    if (!matched) {
      throw new ApiError(404, "USER_NOT_FOUND", "Target assignee user not found.");
    }
    resolvedUid = matched.uid;
  }

  if (resolvedUid && (action === "assign" || action === "start")) {
    const assignee = await sql.queryOne<UserRecord>("SELECT * FROM users WHERE uid = ?", [resolvedUid]);
    if (!assignee || !isHkCleaningStaff(assignee)) {
      throw new ApiError(400, "NOT_HK_CLEANING_STAFF", "Rooms can only be assigned to Housekeeping cleaning staff, not managers or other roles.");
    }
  }

  const nowIso = now.toISOString();
  let task = await sql.queryOne<Record<string, unknown>>(
    "SELECT * FROM housekeeping_tasks WHERE room_number = ? AND tenant_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1",
    [roomNumber, scope.tenantId],
  );

  if (!task || (["inspected", "dnd", "refused"].includes(String(task.status)) && (action === "assign" || action === "start"))) {
    const newId = crypto.randomUUID();
    const tType = input.taskType ?? (String(room.occupancy_status) === "stayover" ? "stayover" : "checkout");
    const inserted = await sql.execute(
      `INSERT INTO housekeeping_tasks (id, tenant_id, room_number, task_type, status, claimed_by, claimed_at, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [newId, scope.tenantId, roomNumber, tType, resolvedUid ? "claimed" : "queued", resolvedUid ?? null, resolvedUid ? nowIso : null, nowIso, nowIso],
    );
    if (inserted.changes !== 1) throw new Error("Failed to insert housekeeping_tasks row");
    task = await sql.queryOne<Record<string, unknown>>("SELECT * FROM housekeeping_tasks WHERE id = ? AND tenant_id = ?", [newId, scope.tenantId]);
  }

  const taskId = String(task!.id);
  const persistedClaimedBy = (task!.claimed_by as string | null) ?? null;
  if (!isDispatcher && resolvedUid !== undefined && resolvedUid !== persistedClaimedBy && persistedClaimedBy && persistedClaimedBy !== actor.uid) {
    throw new ApiError(403, "FORBIDDEN_REASSIGN", "Only dispatch managers may reassign a room already assigned to another attendant.");
  }
  const currentClaimedBy = isDispatcher && resolvedUid !== undefined ? resolvedUid : (persistedClaimedBy ?? (resolvedUid ?? null));

  if (action === "assign") {
    const nextStatus =
      currentClaimedBy
        ? (String(task!.status) === "in_progress" ? "in_progress" : "claimed")
        : "queued";
    const assigned = await sql.execute(
      `UPDATE housekeeping_tasks
       SET claimed_by = ?, claimed_at = ?, status = ?, version = version + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [currentClaimedBy ?? null, currentClaimedBy ? nowIso : null, nextStatus, nowIso, taskId, scope.tenantId],
    );
    if (assigned.changes !== 1) throw new ApiError(409, "CONCURRENT_MODIFICATION", "Housekeeping task was modified concurrently. Please refresh.");
  } else if (action === "start") {
    const roomType = String(room.room_type || "Standard");
    const defaultMin = roomType === "Family" || roomType === "Suite" ? 40 : roomType === "Deluxe" ? 35 : 30;
    const expectedMin = Math.max(5, Math.min(180, Number(input.expectedMinutes) || defaultMin));
    const startedAt = (String(task!.status) === "in_progress" && (task!.started_at as string | null)) || nowIso;
    const expectedFinishAt = new Date(Date.parse(startedAt) + expectedMin * 60_000).toISOString();
    if (!isDispatcher && currentClaimedBy && currentClaimedBy !== actor.uid) {
      throw new ApiError(409, "TASK_ALREADY_CLAIMED", "This room is assigned to another attendant.");
    }
    const cleanerUid = currentClaimedBy ?? actor.uid;
    const cleaner = cleanerUid === actor.uid ? actor : await sql.queryOne<UserRecord>("SELECT * FROM users WHERE uid = ?", [cleanerUid]);
    if (!cleaner || !isHkCleaningStaff(cleaner)) {
      throw new ApiError(400, "NOT_HK_CLEANING_STAFF", "Assign this room to a Housekeeping cleaning attendant before starting.");
    }
    const started = await sql.execute(
      `UPDATE housekeeping_tasks
       SET claimed_by = ?, claimed_at = COALESCE(claimed_at, ?), status = 'in_progress',
           started_at = ?, expected_finish_at = ?, version = version + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [cleanerUid, nowIso, startedAt, expectedFinishAt, nowIso, taskId, scope.tenantId],
    );
    if (started.changes !== 1) throw new ApiError(409, "CONCURRENT_MODIFICATION", "Housekeeping task was modified concurrently. Please refresh.");
    const roomStarted = await sql.execute(
      `UPDATE rooms SET cleanliness_status = 'in_progress', version = version + 1, updated_at = ? WHERE room_number = ? AND tenant_id = ?`,
      [nowIso, roomNumber, scope.tenantId],
    );
    if (roomStarted.changes !== 1) throw new Error("Failed to mark room in_progress");
  } else if (action === "complete") {
    if (!isDispatcher && persistedClaimedBy && persistedClaimedBy !== actor.uid) {
      throw new ApiError(403, "FORBIDDEN_ASSIGNEE", "Cannot complete a room assigned to another attendant.");
    }
    const completed = await sql.execute(
      `UPDATE housekeeping_tasks
       SET status = 'completed', completed_at = ?, version = version + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [nowIso, nowIso, taskId, scope.tenantId],
    );
    if (completed.changes !== 1) throw new ApiError(409, "CONCURRENT_MODIFICATION", "Housekeeping task was modified concurrently. Please refresh.");
    const roomClean = await sql.execute(
      `UPDATE rooms SET cleanliness_status = 'clean', inspection_status = 'pending', version = version + 1, updated_at = ? WHERE room_number = ? AND tenant_id = ?`,
      [nowIso, roomNumber, scope.tenantId],
    );
    if (roomClean.changes !== 1) throw new Error("Failed to mark room clean after completion");
  } else if (action === "inspect") {
    const inspected = await sql.execute(
      `UPDATE housekeeping_tasks
       SET status = 'inspected', inspected_by = ?, inspected_at = ?, version = version + 1, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [actor.uid, nowIso, nowIso, taskId, scope.tenantId],
    );
    if (inspected.changes !== 1) throw new ApiError(409, "CONCURRENT_MODIFICATION", "Housekeeping task was modified concurrently. Please refresh.");
    const roomInspected = await sql.execute(
      `UPDATE rooms SET cleanliness_status = 'clean', inspection_status = 'inspected', version = version + 1, updated_at = ? WHERE room_number = ? AND tenant_id = ?`,
      [nowIso, roomNumber, scope.tenantId],
    );
    if (roomInspected.changes !== 1) throw new Error("Failed to mark room inspected");
  }

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "housekeeping_task." + action,
    entityType: "housekeeping_task",
    entityId: taskId,
    details: { roomNumber, assigneeUid: currentClaimedBy ?? null, action },
    at: nowIso,
  });

  const updatedTaskRow = await sql.queryOne<Record<string, unknown>>(
    `SELECT t.*, u.name AS assigned_to_name, u.nickname AS assigned_to_nickname
     FROM housekeeping_tasks t
     LEFT JOIN users u ON u.uid = t.claimed_by
     WHERE t.id = ? AND t.tenant_id = ?`,
    [taskId, scope.tenantId],
  );
  if (!updatedTaskRow) throw new Error("Failed to read updated housekeeping_tasks row");
  const updatedTask = omitTenantId(updatedTaskRow);
  const updatedRooms = await listRooms(db, Number(room.floor), scope);
  const updatedRoom = updatedRooms.find((r: Record<string, unknown>) => String(r.room_number) === roomNumber) ?? null;

  if (action === "assign" && currentClaimedBy) {
    await publishOpsEvent(scope, {
      topic: "room.assigned",
      idempotencyKey: opsEventKey("room.assigned", scope.tenantId, taskId, String(updatedTask.version ?? "")),
      occurredAt: nowIso,
      actorId: actor.uid,
      payload: { roomNumber, taskId, assigneeUid: currentClaimedBy, action },
    });
  } else if (action === "start") {
    await publishOpsEvent(scope, {
      topic: "cleaning.started",
      idempotencyKey: opsEventKey("cleaning.started", scope.tenantId, taskId, String(updatedTask.version ?? "")),
      occurredAt: nowIso,
      actorId: actor.uid,
      payload: { roomNumber, taskId, assigneeUid: updatedTask.claimed_by ?? actor.uid },
    });
  } else if (action === "complete") {
    await publishOpsEvent(scope, {
      topic: "cleaning.finished",
      idempotencyKey: opsEventKey("cleaning.finished", scope.tenantId, taskId, String(updatedTask.version ?? "")),
      occurredAt: nowIso,
      actorId: actor.uid,
      payload: { roomNumber, taskId },
    });
  } else if (action === "assign" && !currentClaimedBy) {
    console.error("ops_event_bus.publish_skipped", "room.assigned", taskId, "assign left room unassigned");
  }

  return { task: updatedTask, room: updatedRoom };
}

export function assertCanUpdateRoomFields(
  actor: SessionUser,
  existing: Record<string, unknown>,
  patch: {
    occupancyStatus?: string;
    cleanlinessStatus?: string;
    inspectionStatus?: string;
    blockStatus?: string;
    maintenanceStatus?: string;
  },
): void {
  const isMgmt = isAdminLike(actor) || hasRole(actor, "hm");
  if (hasRole(actor, "hr") && !hasDeptHod(actor, "Housekeeping")) {
    throw new ApiError(403, "FORBIDDEN", "HR is not permitted to modify room statuses.");
  }

  if (patch.occupancyStatus !== undefined) {
    if (!VALID_OCCUPANCY.has(patch.occupancyStatus)) {
      throw new ApiError(400, "INVALID_OCCUPANCY_STATUS", `Invalid occupancyStatus: ${patch.occupancyStatus}`);
    }
    if (!isMgmt && actor.department !== "Front Office") {
      throw new ApiError(403, "FORBIDDEN", "Only Front Office, HM, Admin, or Superuser may change room occupancy.");
    }
  }

  if (patch.cleanlinessStatus !== undefined) {
    if (!VALID_CLEANLINESS.has(patch.cleanlinessStatus)) {
      throw new ApiError(400, "INVALID_CLEANLINESS_STATUS", `Invalid cleanlinessStatus: ${patch.cleanlinessStatus}`);
    }
    if (!isMgmt && actor.department !== "Housekeeping") {
      throw new ApiError(403, "FORBIDDEN", "Only Housekeeping, HM, Admin, or Superuser may change room cleanliness.");
    }
  }

  if (patch.inspectionStatus !== undefined) {
    if (!VALID_INSPECTION.has(patch.inspectionStatus)) {
      throw new ApiError(400, "INVALID_INSPECTION_STATUS", `Invalid inspectionStatus: ${patch.inspectionStatus}`);
    }
    const isHkInspector = hasDeptHod(actor, "Housekeeping") || (actor.department === "Housekeeping" && hasRole(actor, "supervisor"));
    if (!isMgmt && !isHkInspector) {
      throw new ApiError(403, "FORBIDDEN", "Only Housekeeping Supervisor/HOD, HM, Admin, or Superuser may change inspection status.");
    }
  }

  if (patch.maintenanceStatus !== undefined) {
    if (!VALID_MAINTENANCE.has(patch.maintenanceStatus)) {
      throw new ApiError(400, "INVALID_MAINTENANCE_STATUS", `Invalid maintenanceStatus: ${patch.maintenanceStatus}`);
    }
    if (!isMgmt && actor.department !== "Maintenance") {
      throw new ApiError(403, "FORBIDDEN", "Only Maintenance, HM, Admin, or Superuser may change maintenance status.");
    }
  }

  if (patch.blockStatus !== undefined) {
    if (!VALID_BLOCK.has(patch.blockStatus)) {
      throw new ApiError(400, "INVALID_BLOCK_STATUS", `Invalid blockStatus: ${patch.blockStatus}`);
    }
    const curBlock = String(existing.block_status ?? "none");
    const curMaint = String(existing.maintenance_status ?? "ok");
    const touchesOooOos =
      patch.blockStatus === "ooo" ||
      patch.blockStatus === "oos" ||
      curBlock === "ooo" ||
      curBlock === "oos" ||
      curMaint === "blocked";
    if (touchesOooOos && (patch.blockStatus === "ooo" || patch.blockStatus === "oos" || curBlock === "ooo" || curBlock === "oos")) {
      throw new ApiError(403, "BLOCK_IN_PMS_ONLY", "Rooms can only be blocked or unblocked in eZee PMS. Submit a Block or Unblock request instead.");
    }
    if (touchesOooOos && !isMgmt && actor.department !== "Maintenance") {
      throw new ApiError(403, "FORBIDDEN", "Only Maintenance, HM, Admin, or Superuser may set or clear OOO/OOS or maintenance-blocked rooms.");
    }
    if (!touchesOooOos && !isMgmt && actor.department !== "Housekeeping" && actor.department !== "Front Office") {
      throw new ApiError(403, "FORBIDDEN", "Not permitted to change room block status.");
    }
  }
}

export async function updateRoomStatus(
  db: SqlDatabase,
  actor: SessionUser,
  roomNumber: string,
  patch: {
    occupancyStatus?: string;
    cleanlinessStatus?: string;
    inspectionStatus?: string;
    blockStatus?: string;
    maintenanceStatus?: string;
  },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  const sql = sqlFromScope(db, scope);
  const existing = await sql.queryOne<Record<string, unknown>>("SELECT * FROM rooms WHERE room_number = ? AND tenant_id = ?", [roomNumber, scope.tenantId]);
  if (!existing) throw new ApiError(404, "ROOM_NOT_FOUND", `Room ${roomNumber} not found.`);

  assertCanUpdateRoomFields(actor, existing, patch);

  const nowIso = now.toISOString();
  const skipClean = patch.blockStatus === "dnd" || patch.blockStatus === "refused";
  const nextClean = patch.cleanlinessStatus ?? existing.cleanliness_status;
  const updated = await sql.execute(
    `UPDATE rooms
     SET occupancy_status = ?, cleanliness_status = ?, inspection_status = ?,
         block_status = ?, maintenance_status = ?, version = version + 1, updated_at = ?
     WHERE room_number = ? AND tenant_id = ?`,
    [
      patch.occupancyStatus ?? existing.occupancy_status,
      skipClean && (nextClean === "in_progress" || existing.cleanliness_status === "in_progress") ? "dirty" : nextClean,
      patch.inspectionStatus ?? existing.inspection_status,
      patch.blockStatus ?? existing.block_status,
      patch.maintenanceStatus ?? existing.maintenance_status,
      nowIso,
      roomNumber,
      scope.tenantId,
    ],
  );
  if (updated.changes !== 1) throw new ApiError(409, "CONCURRENT_MODIFICATION", "Room was modified concurrently. Please refresh.");
  if (skipClean) {
    await sql.execute("UPDATE housekeeping_tasks SET status = ?, completed_at = NULL, expected_finish_at = NULL, version = version + 1, updated_at = ? WHERE room_number = ? AND tenant_id = ? AND status IN ('queued','claimed','in_progress','redo')", [patch.blockStatus, nowIso, roomNumber, scope.tenantId]);
  }
  if (patch.inspectionStatus === "redo") {
    await sql.execute("UPDATE housekeeping_tasks SET status = 'redo', version = version + 1, updated_at = ? WHERE tenant_id = ? AND id = (SELECT id FROM housekeeping_tasks WHERE room_number = ? AND tenant_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1)", [nowIso, scope.tenantId, roomNumber, scope.tenantId]);
  }
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "room.update",
    entityType: "room",
    entityId: roomNumber,
    details: patch,
    at: nowIso,
  });
  const saved = await sql.queryOne<Record<string, unknown>>("SELECT * FROM rooms WHERE room_number = ? AND tenant_id = ?", [roomNumber, scope.tenantId]);
  if (!saved) throw new Error("Failed to read updated rooms row");
  return omitTenantId(saved);
}

export async function claimHousekeepingTask(
  db: SqlDatabase,
  actor: SessionUser,
  taskId: string,
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  if (!isHkCleaningStaff(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Only Housekeeping cleaning staff may claim housekeeping tasks.");
  }
  const sql = sqlFromScope(db, scope);
  const existing = await sql.queryOne<{ id: string; status: string; claimed_by: string | null; room_number: string; version: number }>(
    "SELECT id, status, claimed_by, room_number, version FROM housekeeping_tasks WHERE id = ? AND tenant_id = ?",
    [taskId, scope.tenantId],
  );
  if (!existing) throw new ApiError(404, "TASK_NOT_FOUND", "Housekeeping task not found.");
  if (existing.claimed_by && existing.claimed_by !== actor.uid) {
    throw new ApiError(409, "TASK_ALREADY_CLAIMED", "This task has already been claimed by another staff member.");
  }

  const nowIso = now.toISOString();
  const res = await sql.execute(
    `UPDATE housekeeping_tasks
     SET status = 'claimed', claimed_by = ?, version = version + 1, updated_at = ?
     WHERE id = ? AND tenant_id = ? AND status = 'queued' AND claimed_by IS NULL`,
    [actor.uid, nowIso, taskId, scope.tenantId],
  );
  if (res.changes === 0) {
    throw new ApiError(409, "TASK_ALREADY_CLAIMED", "This task is no longer available to claim.");
  }

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "housekeeping_task.claim",
    entityType: "housekeeping_task",
    entityId: taskId,
    at: nowIso,
  });
  const saved = await sql.queryOne<Record<string, unknown>>("SELECT * FROM housekeeping_tasks WHERE id = ? AND tenant_id = ?", [taskId, scope.tenantId]);
  if (!saved) throw new Error("Failed to read claimed housekeeping_tasks row");
  await publishOpsEvent(scope, {
    topic: "room.assigned",
    idempotencyKey: opsEventKey("room.assigned", scope.tenantId, taskId, Number(saved.version ?? existing.version + 1)),
    occurredAt: nowIso,
    actorId: actor.uid,
    payload: { roomNumber: existing.room_number, taskId, assigneeUid: actor.uid, action: "claim" },
  });
  return omitTenantId(saved);
}

// ============================================================================
// Maintenance Inventory (READ-ONLY for everyone; ONLY Maintenance Manager in Admin mode)
// ============================================================================

export async function listMaintenanceInventory(db: SqlDatabase, scope: OpsTenantScope = defaultOpsScope()) {
  const rows = await sqlFromScope(db, scope).query<Record<string, unknown>>(
    "SELECT * FROM maintenance_inventory WHERE tenant_id = ? ORDER BY category ASC, name ASC",
    [scope.tenantId],
  );
  return omitTenantIdRows(rows);
}

export async function createMaintenanceInventoryItem(
  db: SqlDatabase,
  actor: SessionUser,
  adminMode: boolean,
  input: { sku: string; name: string; category: string; unit?: string; quantity: number; minStock?: number; location?: string },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  assertCanMutateMaintenanceInventory(actor, adminMode);
  if (!Number.isInteger(input.quantity) || input.quantity < 0) {
    throw new ApiError(400, "INVALID_QUANTITY", "Inventory quantity must be a non-negative integer.");
  }
  const minStock = input.minStock ?? 0;
  if (!Number.isInteger(minStock) || minStock < 0) {
    throw new ApiError(400, "INVALID_MIN_STOCK", "minStock must be a non-negative integer.");
  }
  const sql = sqlFromScope(db, scope);
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  const inserted = await sql.execute(
    `INSERT INTO maintenance_inventory (id, tenant_id, sku, name, category, unit, quantity, min_stock, location, updated_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      scope.tenantId,
      input.sku.trim(),
      input.name.trim(),
      input.category.trim(),
      input.unit ?? "pcs",
      input.quantity,
      minStock,
      input.location ?? "",
      actor.uid,
      nowIso,
      nowIso,
    ],
  );
  if (inserted.changes !== 1) throw new Error("Failed to insert maintenance_inventory row");
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "maintenance_inventory.create",
    entityType: "maintenance_inventory",
    entityId: id,
    details: { sku: input.sku, quantity: input.quantity, adminMode },
    at: nowIso,
  });
  const saved = await sql.queryOne<Record<string, unknown>>("SELECT * FROM maintenance_inventory WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!saved) throw new Error("Failed to read inserted maintenance_inventory row");
  return omitTenantId(saved);
}

export async function updateMaintenanceInventoryItem(
  db: SqlDatabase,
  actor: SessionUser,
  adminMode: boolean,
  itemId: string,
  patch: { quantity?: number; minStock?: number; location?: string; name?: string },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  assertCanMutateMaintenanceInventory(actor, adminMode);
  if (patch.quantity !== undefined && (!Number.isInteger(patch.quantity) || patch.quantity < 0)) {
    throw new ApiError(400, "INVALID_QUANTITY", "Inventory quantity must be a non-negative integer.");
  }
  if (patch.minStock !== undefined && (!Number.isInteger(patch.minStock) || patch.minStock < 0)) {
    throw new ApiError(400, "INVALID_MIN_STOCK", "minStock must be a non-negative integer.");
  }
  const sql = sqlFromScope(db, scope);
  const existing = await sql.queryOne<Record<string, unknown>>("SELECT * FROM maintenance_inventory WHERE id = ? AND tenant_id = ?", [itemId, scope.tenantId]);
  if (!existing) throw new ApiError(404, "ITEM_NOT_FOUND", "Inventory item not found.");
  const nowIso = now.toISOString();

  const invRes = await sql.execute(
    `UPDATE maintenance_inventory
     SET name = ?, quantity = ?, min_stock = ?, location = ?, updated_by = ?, version = version + 1, updated_at = ?
     WHERE id = ? AND tenant_id = ? AND version = ?`,
    [
      patch.name ?? existing.name,
      patch.quantity ?? existing.quantity,
      patch.minStock ?? existing.min_stock,
      patch.location ?? existing.location,
      actor.uid,
      nowIso,
      itemId,
      scope.tenantId,
      Number(existing.version ?? 1),
    ],
  );
  if (invRes.changes !== 1) {
    throw new ApiError(409, "CONCURRENT_MODIFICATION", "Inventory item was modified concurrently. Please refresh.");
  }
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "maintenance_inventory.update",
    entityType: "maintenance_inventory",
    entityId: itemId,
    details: { before: existing.quantity, after: patch.quantity ?? existing.quantity, adminMode },
    at: nowIso,
  });
  const saved = await sql.queryOne<Record<string, unknown>>("SELECT * FROM maintenance_inventory WHERE id = ? AND tenant_id = ?", [itemId, scope.tenantId]);
  if (!saved) throw new Error("Failed to read updated maintenance_inventory row");
  return omitTenantId(saved);
}

export async function createPurchaseRequest(
  db: SqlDatabase,
  actor: SessionUser,
  input: { inventoryId?: string | null; itemName: string; quantity: number; estimatedCost?: number; vendorName?: string; reason?: string },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  if (!canViewMaintenanceTeamTools(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Only the Maintenance team, HM, Admin, or Superuser may submit maintenance purchase requests.");
  }
  if (!input.itemName?.trim()) {
    throw new ApiError(400, "INVALID_ITEM", "itemName is required.");
  }
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
    throw new ApiError(400, "INVALID_QUANTITY", "Purchase quantity must be a positive integer.");
  }
  const estCost = input.estimatedCost ?? 0;
  if (!Number.isFinite(estCost) || estCost < 0) {
    throw new ApiError(400, "INVALID_COST", "estimatedCost must be a non-negative number.");
  }

  const sql = sqlFromScope(db, scope);
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  const inserted = await sql.execute(
    `INSERT INTO maintenance_purchase_requests
      (id, tenant_id, inventory_id, item_name, quantity, estimated_cost, vendor_name, reason, status, requested_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [
      id,
      scope.tenantId,
      input.inventoryId ?? null,
      input.itemName.trim(),
      input.quantity,
      estCost,
      input.vendorName ?? "",
      input.reason ?? "",
      actor.uid,
      nowIso,
      nowIso,
    ],
  );
  if (inserted.changes !== 1) throw new Error("Failed to insert maintenance_purchase_requests row");
  const saved = await sql.queryOne<Record<string, unknown>>("SELECT * FROM maintenance_purchase_requests WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!saved) throw new Error("Failed to read inserted maintenance_purchase_requests row");
  return omitTenantId(saved);
}

// ============================================================================
// Linen Vendor Management (HK / HM / Admin / Superuser; per-SKU reconciliation)
// ============================================================================

function validateLinenItems(items: Record<string, number>, requirePositiveTotal: boolean): number {
  if (!items || typeof items !== "object" || Array.isArray(items)) {
    throw new ApiError(400, "INVALID_LINEN_ITEMS", "Linen items map is required.");
  }
  let total = 0;
  for (const [sku, rawQty] of Object.entries(items)) {
    const qty = Number(rawQty);
    if (!sku.trim() || !Number.isInteger(qty) || qty < 0) {
      throw new ApiError(400, "INVALID_LINEN_LINE", `Linen item '${sku}' must have a non-negative integer count.`);
    }
    total += qty;
  }
  if (requirePositiveTotal && total <= 0) {
    throw new ApiError(400, "EMPTY_LINEN_BATCH", "Linen batch must include at least one item.");
  }
  return total;
}

export async function listLinenVendorBatches(db: SqlDatabase, actor: SessionUser, scope: OpsTenantScope = defaultOpsScope()) {
  const isMgmt = isAdminLike(actor) || hasRole(actor, "hm") || hasRole(actor, "hr");
  if (!isMgmt && actor.department !== "Housekeeping") {
    throw new ApiError(403, "FORBIDDEN", "Only Housekeeping, HM, HR, Admin, or Superuser may view linen vendor batches.");
  }
  const rows = await sqlFromScope(db, scope).query<Record<string, unknown>>(
    "SELECT * FROM linen_vendor_batches WHERE tenant_id = ? ORDER BY sent_date DESC, created_at DESC LIMIT 200",
    [scope.tenantId],
  );
  return omitTenantIdRows(rows);
}

export async function createLinenVendorBatch(
  db: SqlDatabase,
  actor: SessionUser,
  input: { vendorName: string; manifestNo: string; sentDate: string; sentItems: Record<string, number> },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  const isMgmt = isAdminLike(actor) || hasRole(actor, "hm");
  if (!isMgmt && actor.department !== "Housekeeping") {
    throw new ApiError(403, "FORBIDDEN", "Only Housekeeping, HM, Admin, or Superuser may dispatch linen vendor batches.");
  }
  const sentTotal = validateLinenItems(input.sentItems, true);
  const sql = sqlFromScope(db, scope);
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  const inserted = await sql.execute(
    `INSERT INTO linen_vendor_batches
      (id, tenant_id, vendor_name, manifest_no, sent_date, sent_items_json, sent_total, signed_by_staff, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, scope.tenantId, input.vendorName.trim(), input.manifestNo.trim(), input.sentDate, JSON.stringify(input.sentItems), sentTotal, actor.uid, nowIso, nowIso],
  );
  if (inserted.changes !== 1) throw new Error("Failed to insert linen_vendor_batches row");
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "linen_batch.create",
    entityType: "linen_vendor_batches",
    entityId: id,
    details: { manifestNo: input.manifestNo, sentTotal },
    at: nowIso,
  });
  const saved = await sql.queryOne<Record<string, unknown>>("SELECT * FROM linen_vendor_batches WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!saved) throw new Error("Failed to read inserted linen_vendor_batches row");
  return omitTenantId(saved);
}

export async function recordLinenVendorReturn(
  db: SqlDatabase,
  actor: SessionUser,
  batchId: string,
  input: { returnedItems: Record<string, number>; claimAmount?: number; claimNotes?: string; invoiceNo?: string; invoiceAmount?: number },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  const isMgmt = isAdminLike(actor) || hasRole(actor, "hm");
  if (!isMgmt && actor.department !== "Housekeeping") {
    throw new ApiError(403, "FORBIDDEN", "Only Housekeeping, HM, Admin, or Superuser may record linen returns.");
  }
  validateLinenItems(input.returnedItems, false);

  const sql = sqlFromScope(db, scope);
  const existing = await sql.queryOne<{ sent_total: number; sent_items_json: string; returned_items_json: string }>(
    "SELECT sent_total, sent_items_json, returned_items_json FROM linen_vendor_batches WHERE id = ? AND tenant_id = ?",
    [batchId, scope.tenantId],
  );
  if (!existing) throw new ApiError(404, "BATCH_NOT_FOUND", "Linen vendor batch not found.");

  const sentItems = JSON.parse(existing.sent_items_json || "{}") as Record<string, number>;
  const prevReturned = JSON.parse(existing.returned_items_json || "{}") as Record<string, number>;
  const mergedReturned: Record<string, number> = { ...prevReturned };
  for (const [sku, qty] of Object.entries(input.returnedItems)) {
    mergedReturned[sku] = (mergedReturned[sku] ?? 0) + Number(qty);
  }

  // Per-SKU reconciliation: only mark 'returned' when every SKU matches exactly
  let hasOverOrUnexpectedSku = false;
  let allSentMatched = true;
  const allSkus = new Set([...Object.keys(sentItems), ...Object.keys(mergedReturned)]);
  for (const sku of allSkus) {
    const sentQty = Number(sentItems[sku] ?? 0);
    const retQty = Number(mergedReturned[sku] ?? 0);
    if (retQty > sentQty) hasOverOrUnexpectedSku = true;
    if (retQty !== sentQty) allSentMatched = false;
  }

  const returnedTotal = Object.values(mergedReturned).reduce((a, b) => a + Number(b || 0), 0);
  const varianceTotal = returnedTotal - existing.sent_total;
  const status =
    (input.claimAmount && input.claimAmount > 0) || hasOverOrUnexpectedSku
      ? "disputed"
      : allSentMatched
        ? "returned"
        : "partial_return";
  const nowIso = now.toISOString();

  const updated = await sql.execute(
    `UPDATE linen_vendor_batches
     SET returned_items_json = ?, returned_total = ?, variance_total = ?, status = ?,
         claim_amount = ?, claim_notes = ?, invoice_no = ?, invoice_amount = ?,
         version = version + 1, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [
      JSON.stringify(mergedReturned),
      returnedTotal,
      varianceTotal,
      status,
      input.claimAmount ?? 0,
      input.claimNotes ?? "",
      input.invoiceNo ?? null,
      input.invoiceAmount ?? null,
      nowIso,
      batchId,
      scope.tenantId,
    ],
  );
  if (updated.changes !== 1) throw new ApiError(409, "CONCURRENT_MODIFICATION", "Linen vendor batch was modified concurrently. Please refresh.");
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "linen_batch.return",
    entityType: "linen_vendor_batches",
    entityId: batchId,
    details: { mergedReturned, returnedTotal, varianceTotal, status },
    at: nowIso,
  });
  const saved = await sql.queryOne<Record<string, unknown>>("SELECT * FROM linen_vendor_batches WHERE id = ? AND tenant_id = ?", [batchId, scope.tenantId]);
  if (!saved) throw new Error("Failed to read updated linen_vendor_batches row");
  return omitTenantId(saved);
}

// ============================================================================
// Lost & Found (Masked IDs on list views; Q3=A full ID on FO HOD / HM / Admin / Superuser detail)
// ============================================================================

export async function listLostAndFoundMasked(db: SqlDatabase, scope: OpsTenantScope = defaultOpsScope()) {
  const rows = await sqlFromScope(db, scope).query<Record<string, unknown>>(
    "SELECT * FROM lost_and_found WHERE tenant_id = ? ORDER BY found_at DESC",
    [scope.tenantId],
  );
  return rows.map((r) => {
    const out: Record<string, unknown> = { ...omitTenantId(r), claimant_id_masked: maskIdLast4(r.claimant_id_full as string | null) };
    delete out.claimant_id_full;
    return out;
  });
}

export async function getLostAndFoundDetail(db: SqlDatabase, actor: SessionUser, id: string, scope: OpsTenantScope = defaultOpsScope()) {
  const row = await sqlFromScope(db, scope).queryOne<Record<string, unknown>>("SELECT * FROM lost_and_found WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!row) throw new ApiError(404, "LF_NOT_FOUND", "Lost & Found record not found.");
  const canSeeFullId = canViewFullGuestId(actor);
  const out: Record<string, unknown> = {
    ...omitTenantId(row),
    claimant_id_masked: maskIdLast4(row.claimant_id_full as string | null),
  };
  if (!canSeeFullId) {
    delete out.claimant_id_full;
  }
  return out;
}

export async function createLostAndFoundItem(
  db: SqlDatabase,
  actor: SessionUser,
  input: { roomNumber?: string; itemDescription?: string; description?: string; locationFound?: string },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  const desc = (input.itemDescription ?? input.description ?? "").trim();
  if (!desc) throw new ApiError(400, "INVALID_DESCRIPTION", "Item description is required.");
  const sql = sqlFromScope(db, scope);
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  const inserted = await sql.execute(
    `INSERT INTO lost_and_found
      (id, tenant_id, room_number, item_description, found_by, found_at, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'stored', ?, ?)`,
    [id, scope.tenantId, input.roomNumber?.trim() || null, desc, actor.uid, nowIso, nowIso, nowIso],
  );
  if (inserted.changes !== 1) throw new Error("Failed to insert lost_and_found row");
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "lost_and_found.create",
    entityType: "lost_and_found",
    entityId: id,
    details: { roomNumber: input.roomNumber ?? null },
    at: nowIso,
  });
  return getLostAndFoundDetail(db, actor, id, scope);
}

export async function claimLostAndFoundItem(
  db: SqlDatabase,
  actor: SessionUser,
  id: string,
  input: { claimantName: string; claimantIdFull?: string; notes?: string },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
) {
  const isMgmt = isAdminLike(actor) || hasRole(actor, "hm");
  if (!isMgmt && actor.department !== "Front Office") {
    throw new ApiError(403, "FORBIDDEN", "Only Front Office, HM, Admin, or Superuser may process Lost & Found claims.");
  }
  const sql = sqlFromScope(db, scope);
  const existing = await sql.queryOne<{ id: string; status: string }>("SELECT id, status FROM lost_and_found WHERE id = ? AND tenant_id = ?", [id, scope.tenantId]);
  if (!existing) throw new ApiError(404, "LF_NOT_FOUND", "Lost & Found record not found.");
  if (existing.status === "claimed") {
    throw new ApiError(409, "ALREADY_CLAIMED", "This Lost & Found item has already been claimed.");
  }
  const claimantName = input.claimantName?.trim() ?? "";
  if (!claimantName) throw new ApiError(400, "CLAIMANT_REQUIRED", "claimantName is required.");

  const nowIso = now.toISOString();
  const claimNotes = typeof input.notes === "string" && input.notes.trim() ? input.notes.trim().slice(0, 500) : null;
  const claimRes = await sql.execute(
    `UPDATE lost_and_found
     SET status = 'claimed', claimant_name = ?, claimant_id_full = ?, claimed_at = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ? AND status != 'claimed'`,
    [claimantName, input.claimantIdFull?.trim() || null, nowIso, nowIso, id, scope.tenantId],
  );
  if (claimRes.changes !== 1) {
    throw new ApiError(409, "ALREADY_CLAIMED", "This Lost & Found item has already been claimed.");
  }
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "lost_and_found.claim",
    entityType: "lost_and_found",
    entityId: id,
    details: { claimantName, ...(claimNotes ? { notes: claimNotes } : {}) },
    at: nowIso,
  });
  return getLostAndFoundDetail(db, actor, id, scope);
}

// ============================================================================
// Attachments (MC Proof Upload & Authorized Download)
// ============================================================================

export async function uploadAttachment(
  db: SqlDatabase,
  actor: SessionUser,
  input: { kind?: string; filename?: string; fileName?: string; contentType?: string; mimeType?: string; dataBase64?: string },
  now = new Date(),
) {
  const kind = (input.kind || "MC").trim().toUpperCase();
  const filename = (input.filename || input.fileName || `${kind.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}.bin`).trim();
  const contentType = (input.contentType || input.mimeType || "application/octet-stream").trim();
  const dataBase64 = typeof input.dataBase64 === "string" ? input.dataBase64.trim() : "";
  const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
  if (!dataBase64) {
    throw new ApiError(400, "EMPTY_ATTACHMENT", "Attachment content cannot be empty.");
  }
  const sizeBytes = Math.floor((dataBase64.length * 3) / 4);
  if (sizeBytes > MAX_ATTACHMENT_BYTES) {
    throw new ApiError(413, "ATTACHMENT_TOO_LARGE", "Attachment exceeds maximum allowed size of 5 MB.");
  }
  const key = `att/${kind.toLowerCase()}/${actor.uid}/${crypto.randomUUID()}`;
  const nowIso = now.toISOString();

  await db.run(
    `INSERT INTO attachments (key, uid, kind, filename, content_type, size_bytes, data_base64, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [key, actor.uid, kind, filename, contentType, sizeBytes, dataBase64, nowIso],
  );
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "attachment.upload",
    entityType: "attachment",
    entityId: key,
    details: { kind, filename, sizeBytes },
    at: nowIso,
  });
  return { key, uid: actor.uid, kind, filename, contentType, sizeBytes, createdAt: nowIso };
}


export async function getAttachment(db: SqlDatabase, actor: SessionUser, key: string) {
  const att = await db.first<{
    key: string;
    uid: string;
    kind: string;
    filename: string;
    content_type: string;
    size_bytes: number;
    data_base64: string;
    created_at: string;
  }>("SELECT * FROM attachments WHERE key = ?", [key]);
  if (!att) throw new ApiError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found.");

  const isMgmt = isAdminLike(actor) || hasRole(actor, "hm") || hasRole(actor, "hr");
  if (!isMgmt && att.uid !== actor.uid) {
    const owner = await db.first<{ department: string }>("SELECT department FROM users WHERE uid = ?", [att.uid]);
    const isSameDeptHod = hasRole(actor, "hod") && Boolean(owner?.department && canAccessDepartment(actor, owner.department));
    if (!isSameDeptHod) {
      throw new ApiError(403, "FORBIDDEN", "Not permitted to download this attachment.");
    }
  }
  return att;
}

// ============================================================================
// Daily Owner KPI Dashboard
// ============================================================================

export async function getDailyOwnerKpiDashboard(db: SqlDatabase, date?: string, scope: OpsTenantScope = defaultOpsScope()) {
  const targetDate = date ?? klParts().date;
  const sql = sqlFromScope(db, scope);
  const [roomsAgg, staffAgg, clockedInAgg, openTicketsAgg, pendingOtAgg, pendingLeaveAgg, linenDisputesAgg] =
    await Promise.all([
      sql.query<{ occupancy_status: string; cleanliness_status: string; block_status: string }>(
        "SELECT occupancy_status, cleanliness_status, block_status FROM rooms WHERE tenant_id = ?",
        [scope.tenantId],
      ),
      sql.queryOne<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM users WHERE active = 1 AND role NOT IN ('admin','superuser')",
      ),
      sql.queryOne<{ cnt: number; late_cnt: number }>(
        `SELECT COUNT(*) AS cnt, SUM(CASE WHEN late_minutes > 0 THEN 1 ELSE 0 END) AS late_cnt
         FROM attendance_daily_ledger WHERE tenant_id = ? AND work_date = ? AND clock_in_at IS NOT NULL`,
        [scope.tenantId, targetDate],
      ),
      sql.queryOne<{ cnt: number; urgent_cnt: number }>(
        `SELECT COUNT(*) AS cnt, SUM(CASE WHEN priority = 'urgent' THEN 1 ELSE 0 END) AS urgent_cnt
         FROM maintenance_tickets WHERE tenant_id = ? AND status IN ('open','in_progress')`,
        [scope.tenantId],
      ),
      sql.queryOne<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM ot_requests WHERE tenant_id = ? AND status IN ('pending_hod','pending_hm')",
        [scope.tenantId],
      ),
      sql.queryOne<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM leave_requests WHERE tenant_id = ? AND status IN ('pending_hod','pending_hm','pending_hr')",
        [scope.tenantId],
      ),
      sql.queryOne<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM linen_vendor_batches WHERE tenant_id = ? AND status = 'disputed'",
        [scope.tenantId],
      ),
    ]);

  const totalRooms = roomsAgg.length;
  // M263: Include due_out guests who are still in house
  const occupiedRooms = roomsAgg.filter((r) => r.occupancy_status === "occupied" || r.occupancy_status === "stayover" || r.occupancy_status === "due_out").length;
  const dirtyRooms = roomsAgg.filter((r) => r.cleanliness_status === "dirty").length;
  const oooRooms = roomsAgg.filter((r) => r.block_status === "ooo" || r.block_status === "oos").length;

  return {
    date: targetDate,
    isHistorical: targetDate !== klParts().date,
    rooms: {
      total: totalRooms,
      occupied: occupiedRooms,
      occupancyPct: totalRooms > 0 ? Math.round((occupiedRooms / totalRooms) * 1000) / 10 : 0,
      dirty: dirtyRooms,
      oooOrOos: oooRooms,
    },
    attendance: {
      activeStaff: staffAgg?.cnt ?? 0,
      clockedInToday: clockedInAgg?.cnt ?? 0,
      lateToday: clockedInAgg?.late_cnt ?? 0,
    },
    maintenance: {
      openTickets: openTicketsAgg?.cnt ?? 0,
      urgentTickets: openTicketsAgg?.urgent_cnt ?? 0,
    },
    approvals: {
      pendingOt: pendingOtAgg?.cnt ?? 0,
      pendingLeave: pendingLeaveAgg?.cnt ?? 0,
    },
    linen: {
      disputedBatches: linenDisputesAgg?.cnt ?? 0,
    },
  };
}
