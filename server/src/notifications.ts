import { validateHotelIpList } from "./hotel-wifi.ts";
import { validateLaborLawEntitlements } from "./labor-law-leave.ts";
import { DEFAULT_OT_CUTOFF, DEFAULT_SALARY_CUTOFF, parseCutoffDays, validateCutoffDays } from "./payroll-cutoff.ts";
import { preferredStaffName } from "./types.ts";
import { appendAuditLog } from "./audit-log.ts";
import { ApiError, klParts, type SqlDatabase } from "./db.ts";
import { canAccessDepartment, canPostAnnouncement, canViewGuestRequests, hasRole, isAdminLike, isNonStaff } from "./rbac.ts";
import type { SessionUser, UserRecord } from "./types.ts";

export async function createNotification(
  db: SqlDatabase,
  input: { uid: string; kind: string; title: string; body: string; refType?: string; refId?: string },
  now = new Date(),
) {
  const id = crypto.randomUUID();
  await db.run(
    `INSERT INTO notifications (id, uid, kind, title, body, ref_type, ref_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, input.uid, input.kind, input.title, input.body, input.refType ?? null, input.refId ?? null, now.toISOString()],
  );
  return id;
}

export async function listMyNotifications(db: SqlDatabase, actorOrUid: SessionUser | string) {
  const uid = typeof actorOrUid === "string" ? actorOrUid : actorOrUid.uid;
  const persisted = await db.all<Record<string, unknown>>(
    "SELECT * FROM notifications WHERE uid = ? ORDER BY created_at DESC LIMIT 100",
    [uid],
  );
  if (typeof actorOrUid === "string") return persisted;

  const actor = actorOrUid;
  const derived: Record<string, unknown>[] = [];
  const isMgmt = isAdminLike(actor) || hasRole(actor, "hm");
  const isHr = hasRole(actor, "hr");
  const isApprover = isMgmt || isHr || hasRole(actor, "hod");

  // 1. Pending Leave Requests (scoped to actor's department or HM/HR/Admin)
  if (isApprover) {
    const pendingLeaves = await db.all<{
      id: string;
      uid: string;
      staff_name: string;
      staff_nickname?: string | null;
      department: string;
      leave_type: string;
      start_date: string;
      end_date: string;
      days: number;
      status: string;
      created_at: string;
    }>(
      `SELECT l.id, l.uid, u.name AS staff_name, u.nickname AS staff_nickname, u.department, l.leave_type, l.start_date, l.end_date, l.days, l.status, l.created_at
       FROM leave_requests l
       JOIN users u ON u.uid = l.uid
       WHERE l.tenant_id = 'myciti' AND l.status IN ('pending_hod', 'pending_hm', 'pending_hr')
       ORDER BY l.created_at DESC LIMIT 30`,
    );
    for (const lv of pendingLeaves) {
      if (!isMgmt && !isHr && !canAccessDepartment(actor, lv.department)) continue;
      derived.push({
        id: "derived-leave-" + lv.id,
        uid: actor.uid,
        kind: "leave_pending",
        title: `${preferredStaffName({ name: lv.staff_name, nickname: lv.staff_nickname })} applied ${lv.leave_type} (${lv.start_date} to ${lv.end_date})`,
        body: `${lv.days}d · ${lv.department || "General"} · Status: ${lv.status === "pending_hm" ? "Pending HM" : lv.status === "pending_hr" ? "Pending HR" : "Pending HOD"}`,
        department: lv.department || "All",
        ref_type: "leave",
        ref_id: lv.id,
        read_at: null,
        created_at: lv.created_at,
      });
    }
  }

  // 2. Pending OT Requests (scoped to actor's department or HM/HR/Admin)
  if (isApprover) {
    const pendingOts = await db.all<{
      id: string;
      uid: string;
      staff_name: string;
      staff_nickname?: string | null;
      department: string;
      work_date: string;
      start_time: string;
      end_time: string;
      requested_minutes: number;
      status: string;
      created_at: string;
    }>(
      `SELECT o.id, o.uid, u.name AS staff_name, u.nickname AS staff_nickname, o.department, o.work_date, o.start_time, o.end_time, o.requested_minutes, o.status, o.created_at
       FROM ot_requests o
       JOIN users u ON u.uid = o.uid
       WHERE o.tenant_id = 'myciti' AND o.status IN ('pending', 'pending_hod', 'pending_hm')
       ORDER BY o.created_at DESC LIMIT 30`,
    );
    for (const ot of pendingOts) {
      if (!isMgmt && !isHr && !canAccessDepartment(actor, ot.department)) continue;
      const hrs = Math.round((Number(ot.requested_minutes || 0) / 60) * 10) / 10;
      derived.push({
        id: "derived-ot-" + ot.id,
        uid: actor.uid,
        kind: "ot_pending",
        title: `OT Pending: ${preferredStaffName({ name: ot.staff_name, nickname: ot.staff_nickname })} (${ot.work_date} ${ot.start_time}–${ot.end_time})`,
        body: `${hrs}h · ${ot.department || "General"}`,
        department: ot.department || "All",
        ref_type: "ot",
        ref_id: ot.id,
        read_at: null,
        created_at: ot.created_at,
      });
    }
  }

  // 3. Open Guest Requests (Housekeeping, Front Office, HM, Admin)
  if (canViewGuestRequests(actor)) {
    const openReqs = await db.all<{
      id: string;
      room_number: string;
      category: string;
      details: string;
      priority: string;
      status: string;
      created_at: string;
    }>(
      `SELECT id, room_number, category, details, priority, status, created_at
       FROM guest_requests
       WHERE tenant_id = 'myciti' AND status IN ('open', 'assigned')
       ORDER BY created_at DESC LIMIT 20`,
    );
    for (const gr of openReqs) {
      derived.push({
        id: "derived-guest-" + gr.id,
        uid: actor.uid,
        kind: "guest_request",
        title: `Guest Request · Room ${gr.room_number}: ${gr.category}`,
        body: gr.details || `Priority: ${gr.priority}`,
        department: "Housekeeping",
        ref_type: "guest_request",
        ref_id: gr.id,
        read_at: null,
        created_at: gr.created_at,
      });
    }
  }

  // 4. Open Maintenance Tickets (Maintenance, Housekeeping, Front Office, HM, Admin)
  if (isMgmt || actor.department === "Maintenance" || actor.department === "Housekeeping" || actor.department === "Front Office") {
    const openMaint = await db.all<{
      id: string;
      room_number: string | null;
      area: string;
      title: string;
      priority: string;
      status: string;
      created_at: string;
    }>(
      `SELECT id, room_number, area, title, priority, status, created_at
       FROM maintenance_tickets
       WHERE tenant_id = 'myciti' AND status IN ('open', 'in_progress')
       ORDER BY created_at DESC LIMIT 20`,
    );
    for (const mt of openMaint) {
      derived.push({
        id: "derived-maint-" + mt.id,
        uid: actor.uid,
        kind: "maintenance_ticket",
        title: `Maintenance ${mt.room_number ? "Rm " + mt.room_number : mt.area}: ${mt.title}`,
        body: `Status: ${mt.status} · Priority: ${mt.priority}`,
        department: "Maintenance",
        ref_type: "maintenance",
        ref_id: mt.id,
        read_at: null,
        created_at: mt.created_at,
      });
    }
  }

  // 5. Unacknowledged Announcements scoped to actor's department/all
  const anns = await listAnnouncements(db, actor);
  const ackedRows = await db.all<{ announcement_id: string }>(
    "SELECT announcement_id FROM announcement_receipts WHERE uid = ?",
    [actor.uid],
  );
  const ackedSet = new Set(ackedRows.map((r) => r.announcement_id));
  for (const a of anns) {
    if (ackedSet.has(a.id)) continue;
    derived.push({
      id: "derived-ann-" + a.id,
      uid: actor.uid,
      kind: a.kind === "birthday" ? "birthday" : "announcement",
      title: a.kind === "birthday" ? "Birthday Announcement" : `Announcement from ${a.sender_name}`,
      body: a.text,
      department: a.audience === "all" ? "All" : a.audience,
      ref_type: "announcement",
      ref_id: a.id,
      read_at: null,
      created_at: a.created_at,
    });
  }

  const readRows = await db.all<{ notification_id: string; read_at: string }>(
    "SELECT notification_id, read_at FROM notification_reads WHERE uid = ?",
    [actor.uid],
  );
  const readMap = new Map(readRows.map((r) => [r.notification_id, r.read_at]));
  const seen = new Set(persisted.map((p) => String(p.id)));
  const merged = [...persisted];
  for (const d of derived) {
    const idStr = String(d.id);
    if (!seen.has(idStr)) {
      merged.push({ ...d, read_at: readMap.get(idStr) ?? null });
    }
  }
  merged.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  return merged.slice(0, 100);
}

export async function markNotificationRead(db: SqlDatabase, uid: string, notificationId: string, now = new Date()) {
  const nowIso = now.toISOString();
  if (notificationId.startsWith("derived-")) {
    await db.run(
      "INSERT INTO notification_reads (uid, notification_id, read_at) VALUES (?, ?, ?) ON CONFLICT(uid, notification_id) DO UPDATE SET read_at = excluded.read_at",
      [uid, notificationId, nowIso],
    );
    return;
  }
  await db.run("UPDATE notifications SET read_at = ? WHERE id = ? AND uid = ?", [nowIso, notificationId, uid]);
}

export async function postAnnouncement(
  db: SqlDatabase,
  actor: SessionUser,
  input: { audience?: string; text: string },
  now = new Date(),
) {
  if (!canPostAnnouncement(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Only HOD, HM, Admin, or Superuser can post announcements.");
  }
  const text = input.text?.trim() ?? "";
  if (!text || text.length > 500) {
    throw new ApiError(400, "INVALID_TEXT", "Announcement text must be 1–500 characters.");
  }
  const id = crypto.randomUUID();
  const nowIso = now.toISOString();
  let audience = input.audience?.trim() || (actor.role === "hod" ? actor.department : "all");
  if (actor.role === "hod") {
    if (audience === "all" || audience !== actor.department) {
      throw new ApiError(403, "FORBIDDEN_AUDIENCE", "HOD can only post announcements to their own department.");
    }
  }

  await db.run(
    `INSERT INTO announcements (id, audience, kind, text, sender_uid, sender_name, created_at)
     VALUES (?, ?, 'general', ?, ?, ?, ?)`,
    [id, audience, text, actor.uid, preferredStaffName(actor), nowIso],
  );
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "announcement.post",
    entityType: "announcement",
    entityId: id,
    details: { audience },
    at: nowIso,
  });
  return db.first("SELECT * FROM announcements WHERE id = ?", [id]);
}

export async function listAnnouncements(db: SqlDatabase, actor: SessionUser) {
  const rows = await db.all<{ id: string; audience: string; kind: string; text: string; sender_uid: string | null; sender_name: string; event_date: string | null; closed: number; created_at: string }>(
    "SELECT * FROM announcements WHERE closed = 0 ORDER BY created_at DESC LIMIT 100",
  );
  if (isAdminLike(actor.role) || actor.role === "hm" || actor.role === "hr") {
    return rows;
  }
  return rows.filter((a) => a.audience === "all" || a.audience === actor.department);
}

export async function acknowledgeAnnouncement(db: SqlDatabase, actor: SessionUser, announcementId: string, now = new Date()) {
  const existing = await db.first<{ id: string }>("SELECT id FROM announcements WHERE id = ? AND closed = 0", [announcementId]);
  if (!existing) throw new ApiError(404, "ANNOUNCEMENT_NOT_FOUND", "Announcement not found.");
  await db.run(
    `INSERT INTO announcement_receipts (announcement_id, uid, ack_at)
     VALUES (?, ?, ?)
     ON CONFLICT(announcement_id, uid) DO NOTHING`,
    [announcementId, actor.uid, now.toISOString()],
  );
  return { acknowledged: true };
}

export async function deleteAnnouncement(
  db: SqlDatabase,
  actor: SessionUser,
  announcementId: string,
  now = new Date(),
) {
  const row = await db.first<{ id: string; sender_uid: string | null; closed: number }>(
    "SELECT id, sender_uid, closed FROM announcements WHERE id = ?",
    [announcementId],
  );
  if (!row || row.closed === 1) throw new ApiError(404, "ANNOUNCEMENT_NOT_FOUND", "Announcement not found.");
  const privileged = isAdminLike(actor) || hasRole(actor, "hm") || hasRole(actor, "hr");
  const isAuthor = Boolean(row.sender_uid && row.sender_uid === actor.uid);
  if (!privileged && !isAuthor) {
    throw new ApiError(403, "FORBIDDEN", "Only HM, HR, Admin, Superuser, or the original author can delete an announcement.");
  }
  const closed = await db.run("UPDATE announcements SET closed = 1 WHERE id = ? AND closed = 0", [announcementId]);
  if (closed.changes < 1) {
    console.error("announcement.delete_noop", announcementId);
    throw new ApiError(404, "ANNOUNCEMENT_NOT_FOUND", "Announcement not found.");
  }
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "announcement.delete",
    entityType: "announcement",
    entityId: announcementId,
    at: now.toISOString(),
  });
  return { deleted: true, id: announcementId };
}

export async function postDailyBirthdayAnnouncements(db: SqlDatabase, now = new Date()): Promise<{ posted: number }> {
  const kl = klParts(now);
  if (kl.hour < 9) {
    console.error("birthday.skip_before_9am", kl.date, kl.hour);
    return { posted: 0 };
  }
  const settings = await getSettings(db);
  if (settings.birthday_announcements_enabled === false) {
    console.error("birthday.skip_disabled", kl.date);
    return { posted: 0 };
  }

  const already = await db.first<{ id: string }>(
    "SELECT id FROM announcements WHERE kind = 'birthday' AND event_date = ?",
    [kl.date],
  );
  if (already) {
    console.error("birthday.skip_already_posted", kl.date, already.id);
    return { posted: 0 };
  }

  const users = await db.all<UserRecord>(
    "SELECT * FROM users WHERE active = 1 AND birthday_mmdd = ?",
    [kl.mmdd],
  );
  const staffCelebrants = users.filter((u) => !isNonStaff(u.role) && (!u.resign_date || kl.date <= u.resign_date));
  if (staffCelebrants.length === 0) {
    console.error("birthday.skip_none_today", kl.date, kl.mmdd);
    return { posted: 0 };
  }

  const names = staffCelebrants.map((u) => preferredStaffName(u)).join(", ");
  const text = `Happy Birthday to ${names}! Wishing you a wonderful day from all of us at MyCiti Hotel KL!`;
  const id = crypto.randomUUID();
  await db.run(
    `INSERT INTO announcements (id, audience, kind, text, sender_uid, sender_name, event_date, created_at)
     VALUES (?, 'all', 'birthday', ?, NULL, 'MyCiti Operations', ?, ?)`,
    [id, text, kl.date, kl.iso],
  );
  return { posted: staffCelebrants.length };
}

export async function getSettings(db: SqlDatabase): Promise<Record<string, unknown>> {
  const rows = await db.all<{ key: string; value_json: string }>("SELECT key, value_json FROM settings");
  const out: Record<string, unknown> = {
    late_grace_minutes: 10,
    geofence_radius_m: 120,
    allow_ot_clock_before_approval: false,
    month_lock_cycle: DEFAULT_SALARY_CUTOFF.startDay + "-" + DEFAULT_SALARY_CUTOFF.endDay,
    max_daily_hours: 12,
    max_monthly_ot_hours: 104,
    hotel_wifi_ips: [],
    hotel_wifi_last_sync_at: null,
    salary_cutoff: { ...DEFAULT_SALARY_CUTOFF },
    ot_cutoff: { ...DEFAULT_OT_CUTOFF },
    hod_away_uids: [],
    overdue_minutes: 30,
    round_ot_to_10: false,
    warn_over_12h: true,
    warn_over_104_ot: true,
    birthday_announcements_enabled: true,
  };
  for (const r of rows) {
    try {
      out[r.key] = JSON.parse(r.value_json);
    } catch (err) {
      console.error("settings.parse_failed", r.key, err instanceof Error ? err.message : String(err));
      out[r.key] = r.value_json;
    }
  }
  out.salary_cutoff = parseCutoffDays(out.salary_cutoff, DEFAULT_SALARY_CUTOFF);
  out.ot_cutoff = parseCutoffDays(out.ot_cutoff, DEFAULT_OT_CUTOFF);
  const salaryCycle = out.salary_cutoff as { startDay: number; endDay: number };
  out.month_lock_cycle = salaryCycle.startDay + "-" + salaryCycle.endDay;
  return out;
}

export async function updateSetting(
  db: SqlDatabase,
  actor: SessionUser,
  key: string,
  value: unknown,
  now = new Date(),
) {
  const isHkInventoryKey =
    key === "linen_inventory" || key === "amenities_inventory" || key === "fixture_inventory";
  const isHkLead =
    actor.department === "Housekeeping" && (actor.role === "hod" || actor.role === "supervisor");
  if (!isAdminLike(actor.role) && actor.role !== "hr" && actor.role !== "hm" && !(isHkInventoryKey && isHkLead)) {
    throw new ApiError(403, "FORBIDDEN", "Only Admin, Superuser, HR, or HM can update settings.");
  }
  // Strict settings key & range validation
  switch (key) {
    case "late_grace_minutes": {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0 || n > 60) {
        throw new ApiError(400, "INVALID_SETTING", "late_grace_minutes must be an integer between 0 and 60.");
      }
      value = n;
      break;
    }
    case "geofence_radius_m": {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 10 || n > 1000) {
        throw new ApiError(400, "INVALID_SETTING", "geofence_radius_m must be an integer between 10 and 1000.");
      }
      value = n;
      break;
    }
    case "max_daily_hours": {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 8 || n > 24) {
        throw new ApiError(400, "INVALID_SETTING", "max_daily_hours must be between 8 and 24.");
      }
      value = n;
      break;
    }
    case "max_monthly_ot_hours": {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 1 || n > 300) {
        throw new ApiError(400, "INVALID_SETTING", "max_monthly_ot_hours must be between 1 and 300.");
      }
      value = n;
      break;
    }
    case "allow_ot_clock_before_approval": {
      if (typeof value !== "boolean") {
        throw new ApiError(400, "INVALID_SETTING", "allow_ot_clock_before_approval must be a boolean.");
      }
      break;
    }
    case "month_lock_cycle": {
      if (typeof value !== "string" || !/^\d{1,2}-\d{1,2}$/.test(value)) {
        throw new ApiError(400, "INVALID_SETTING", "month_lock_cycle must match the salary cut-off start-end days.");
      }
      break;
    }
    case "hotel_wifi_ips": {
      value = validateHotelIpList(value);
      break;
    }
    case "labor_law_leave_entitlements": {
      value = validateLaborLawEntitlements(value);
      break;
    }
    case "salary_cutoff": {
      try {
        value = validateCutoffDays(value, "salary_cutoff");
      } catch (err) {
        throw new ApiError(400, "INVALID_SETTING", err instanceof Error ? err.message : "Invalid salary_cutoff.");
      }
      break;
    }
    case "ot_cutoff": {
      try {
        value = validateCutoffDays(value, "ot_cutoff");
      } catch (err) {
        throw new ApiError(400, "INVALID_SETTING", err instanceof Error ? err.message : "Invalid ot_cutoff.");
      }
      break;
    }
    case "linen_inventory":
    case "amenities_inventory":
    case "fixture_inventory": {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new ApiError(400, "INVALID_SETTING", `${key} must be a JSON object.`);
      }
      break;
    }
    case "overdue_minutes": {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 5 || n > 240) {
        throw new ApiError(400, "INVALID_SETTING", "overdue_minutes must be an integer between 5 and 240.");
      }
      value = n;
      break;
    }
    case "round_ot_to_10":
    case "warn_over_12h":
    case "warn_over_104_ot":
    case "birthday_announcements_enabled": {
      if (typeof value !== "boolean") {
        throw new ApiError(400, "INVALID_SETTING", `${key} must be a boolean.`);
      }
      break;
    }
    case "hod_away_uids": {
      if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !String(item).trim())) {
        throw new ApiError(400, "INVALID_SETTING", "hod_away_uids must be an array of HOD user IDs.");
      }
      const unique = [...new Set(value.map((item) => String(item).trim()))];
      for (const uid of unique) {
        const hod = await db.first<{ uid: string; role: string; active: number }>(
          "SELECT uid, role, active FROM users WHERE uid = ?",
          [uid],
        );
        if (!hod || hod.role !== "hod" || hod.active !== 1) {
          throw new ApiError(400, "INVALID_SETTING", "hod_away_uids may only contain active HOD user IDs.");
        }
      }
      value = unique;
      break;
    }
    default:
      throw new ApiError(400, "UNKNOWN_SETTING_KEY", `Unknown setting key: ${key}`);
  }
  const nowIso = now.toISOString();
  await db.run(
    `INSERT INTO settings (key, value_json, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    [key, JSON.stringify(value), actor.uid, nowIso],
  );
  await appendAuditLog(db, {
    actorId: actor.uid,
    actorRole: actor.role,
    action: "settings.update",
    entityType: "settings",
    entityId: key,
    details: { value },
    at: nowIso,
  });
  return { key, value };
}
