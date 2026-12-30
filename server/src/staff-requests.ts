import { appendAuditLog, batchWithAudit } from "./audit-log.ts";
import { ApiError, klParts, type SqlDatabase } from "./db.ts";
import { createNotification } from "./notifications.ts";
import { hasRole, hasRoleInDepartment, isAdminLike, parseUserRoles } from "./rbac.ts";
import { DEPARTMENTS, preferredStaffName, type SessionUser, type UserRecord } from "./types.ts";

export type StaffRequestStatus = "pending" | "approved" | "rejected";

export interface StaffRequestRow {
  id: string;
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
  db: SqlDatabase,
  departmentName: string,
): Promise<{ departmentId: string | null; departmentName: string }> {
  const name = departmentName.trim();
  if (!name) {
    console.error("staff_requests.department_unresolved", "requester has empty department");
    return { departmentId: null, departmentName: "" };
  }
  const row = await db.first<{ id: string; name: string }>(
    "SELECT id, name FROM departments WHERE id = ? OR name = ? LIMIT 1",
    [name, name],
  );
  if (!row) {
    console.error("staff_requests.department_row_missing", name);
    return { departmentId: name, departmentName: name };
  }
  return { departmentId: row.id, departmentName: row.name };
}

async function departmentNameForStoredId(db: SqlDatabase, departmentId: string | null): Promise<string> {
  if (!departmentId) return "";
  const row = await db.first<{ name: string }>(
    "SELECT name FROM departments WHERE id = ? OR name = ? LIMIT 1",
    [departmentId, departmentId],
  );
  if (!row) {
    console.error("staff_requests.department_name_missing", departmentId);
    return departmentId;
  }
  return row.name;
}

async function listActiveUsers(db: SqlDatabase, today: string): Promise<UserRecord[]> {
  const rows = await db.all<UserRecord>("SELECT * FROM users WHERE active = 1 AND pending = 0");
  return rows.filter((u) => isActiveAccount(u, today));
}

async function listDepartmentManagers(
  db: SqlDatabase,
  departmentName: string,
  today: string,
): Promise<UserRecord[]> {
  if (!departmentName) return [];
  const users = await listActiveUsers(db, today);
  return users.filter((u) => hasRoleInDepartment(userSubject(u), "hod", departmentName));
}

async function listHmAndSuperusers(db: SqlDatabase, today: string): Promise<UserRecord[]> {
  const users = await listActiveUsers(db, today);
  return users.filter((u) => {
    const subj = userSubject(u);
    return hasRole(subj, "hm") || hasRole(subj, "superuser");
  });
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
  db: SqlDatabase,
  actor: SessionUser,
  row: StaffRequestRow,
  usersByUid: Map<string, UserRecord>,
): Promise<StaffRequestView> {
  const requester = usersByUid.get(row.requester_id) ?? await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [row.requester_id]);
  if (!requester) console.error("staff_requests.requester_missing", row.id, row.requester_id);
  const decider = row.decided_by
    ? (usersByUid.get(row.decided_by) ?? await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [row.decided_by]))
    : null;
  if (row.decided_by && !decider) console.error("staff_requests.decider_missing", row.id, row.decided_by);
  const departmentName = await departmentNameForStoredId(db, row.department_id);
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
  db: SqlDatabase,
  actor: SessionUser,
): Promise<StaffRequestView[]> {
  const rows = await db.all<StaffRequestRow>("SELECT * FROM staff_requests ORDER BY created_at DESC LIMIT 500");
  const users = await db.all<UserRecord>("SELECT * FROM users");
  const usersByUid = new Map(users.map((u) => [u.uid, u]));
  const managed = new Set(managedHodDepartments(actor));
  const seeAll = canSeeAllStaffRequests(actor);
  const out: StaffRequestView[] = [];
  for (const row of rows) {
    const departmentName = await departmentNameForStoredId(db, row.department_id);
    const visible = row.requester_id === actor.uid || seeAll || managed.has(departmentName);
    if (!visible) continue;
    if (!actorCanView(actor, row, departmentName)) {
      console.error("staff_requests.visibility_mismatch", actor.uid, row.id);
      continue;
    }
    out.push(await toView(db, actor, row, usersByUid));
  }
  return out;
}

export async function createStaffRequest(
  db: SqlDatabase,
  actor: SessionUser,
  input: { roomOrArea?: unknown; room_or_area?: unknown; details?: unknown; urgent?: unknown },
  now = new Date(),
): Promise<StaffRequestView> {
  const roomOrArea = String(input.room_or_area ?? input.roomOrArea ?? "").trim();
  const details = String(input.details ?? "").trim();
  if (!roomOrArea) throw new ApiError(400, "INVALID_ROOM_OR_AREA", "room_or_area is required.");
  if (!details) throw new ApiError(400, "INVALID_DETAILS", "details is required.");
  if (typeof input.urgent !== "boolean") throw new ApiError(400, "INVALID_URGENT", "urgent must be a boolean.");

  const requester = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [actor.uid]);
  if (!requester) throw new ApiError(401, "UNAUTHORIZED", "Authenticated user record was not found.");

  const resolved = await resolveDepartment(db, requester.department || "");
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  const today = klParts(now).date;

  await batchWithAudit(
    db,
    [
      {
        sql: `INSERT INTO staff_requests
          (id, requester_id, department_id, room_or_area, details, urgent, status, created_at, updated_at, version)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, 1)`,
        params: [id, actor.uid, resolved.departmentId, roomOrArea, details, input.urgent ? 1 : 0, nowIso, nowIso],
      },
    ],
    {
      actorId: actor.uid,
      actorRole: actor.role,
      action: "staff_request.create",
      entityType: "staff_request",
      entityId: id,
      details: { departmentId: resolved.departmentId, roomOrArea, urgent: input.urgent },
      at: nowIso,
    },
  );

  const saved = await db.first<StaffRequestRow>("SELECT * FROM staff_requests WHERE id = ?", [id]);
  if (!saved) throw new Error("Failed to read inserted staff_requests row");

  const managers = (await listDepartmentManagers(db, resolved.departmentName, today)).filter((m) => m.uid !== actor.uid);
  const requesterName = preferredStaffName(requester) || actor.uid;
  const title = `Staff request · ${roomOrArea}`;
  const body = `${requesterName} · ${resolved.departmentName || "No department"} · ${details}${input.urgent ? " · Urgent" : ""}`;

  if (managers.length > 0) {
    await notifyUsers(
      db,
      managers.map((m) => m.uid),
      { kind: "staff_request_pending", title, body, refId: id },
      now,
    );
  } else {
    console.error(
      "staff_requests.no_department_manager",
      id,
      resolved.departmentName || "(none)",
      "falling back to HM/Superuser notifications",
    );
    const fallback = await listHmAndSuperusers(db, today);
    if (fallback.length === 0) {
      console.error("staff_requests.no_hm_or_superuser_fallback", id);
    } else {
      await notifyUsers(
        db,
        fallback.map((u) => u.uid),
        { kind: "staff_request_pending", title, body, refId: id },
        now,
      );
    }
  }

  const users = await db.all<UserRecord>("SELECT * FROM users");
  return toView(db, actor, saved, new Map(users.map((u) => [u.uid, u])));
}

export async function decideStaffRequest(
  db: SqlDatabase,
  actor: SessionUser,
  requestId: string,
  input: { decision?: unknown; comment?: unknown },
  now = new Date(),
): Promise<StaffRequestView> {
  const decision = String(input.decision ?? "").trim();
  if (decision !== "approved" && decision !== "rejected") {
    throw new ApiError(400, "INVALID_DECISION", "decision must be 'approved' or 'rejected'.");
  }
  const comment = String(input.comment ?? "").trim();
  if (!comment) {
    throw new ApiError(400, "COMMENT_REQUIRED", "A comment is required to approve or reject a staff request.");
  }

  const row = await db.first<StaffRequestRow>("SELECT * FROM staff_requests WHERE id = ?", [requestId]);
  if (!row) throw new ApiError(404, "STAFF_REQUEST_NOT_FOUND", "Staff request not found.");

  const departmentName = await departmentNameForStoredId(db, row.department_id);
  if (!canHotelWideDecide(actor) && !isDepartmentManagerOf(actor, departmentName)) {
    throw new ApiError(403, "FORBIDDEN", "Only a department manager, Hotel Manager, Admin, or Superuser can decide this staff request.");
  }

  const nowIso = now.toISOString();
  const updated = await db.run(
    `UPDATE staff_requests
     SET status = ?, decided_by = ?, decision_comment = ?, decided_at = ?, updated_at = ?, version = version + 1
     WHERE id = ? AND status = 'pending'`,
    [decision, actor.uid, comment, nowIso, nowIso, requestId],
  );
  if (updated.changes !== 1) {
    throw new ApiError(409, "ALREADY_DECIDED", "This staff request has already been decided.");
  }

  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: `staff_request.${decision}`,
    entityType: "staff_request",
    entityId: requestId,
    details: { decision, comment, departmentId: row.department_id },
    at: nowIso,
  });

  const saved = await db.first<StaffRequestRow>("SELECT * FROM staff_requests WHERE id = ?", [requestId]);
  if (!saved) throw new Error("Failed to read decided staff_requests row");

  const requester = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [row.requester_id]);
  if (!requester) console.error("staff_requests.requester_missing_on_decide", requestId, row.requester_id);
  const requesterName = preferredStaffName(requester) || row.requester_id;
  const deciderName = preferredStaffName(actor);
  const decisionLabel = decision === "approved" ? "Approved" : "Rejected";

  await notifyUsers(
    db,
    [row.requester_id],
    {
      kind: "staff_request_decided",
      title: `Staff request ${decisionLabel}`,
      body: `${decisionLabel} by ${deciderName}: ${comment}`,
      refId: requestId,
    },
    now,
  );

  const today = klParts(now).date;
  const leaders = await listHmAndSuperusers(db, today);
  if (leaders.length === 0) {
    console.error("staff_requests.no_hm_or_superuser_on_decide", requestId, decision);
  } else {
    await notifyUsers(
      db,
      leaders.map((u) => u.uid),
      {
        kind: "staff_request_decided",
        title: `Staff request ${decisionLabel} · ${row.room_or_area}`,
        body: `${requesterName} · ${departmentName || "No department"} · ${row.room_or_area} · ${row.details} · ${decisionLabel} by ${deciderName}: ${comment}`,
        refId: requestId,
      },
      now,
    );
  }

  const users = await db.all<UserRecord>("SELECT * FROM users");
  return toView(db, actor, saved, new Map(users.map((u) => [u.uid, u])));
}
