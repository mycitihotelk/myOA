import { appendAuditLog } from "./audit-log.ts";
import { ApiError, isValidIsoDate, type SqlDatabase } from "./db.ts";
import { defaultOpsScope, sqlFromScope, type OpsTenantScope } from "./framework/ops-scope.ts";
import { hasRole, isAdminLike } from "./rbac.ts";
import type { SessionUser, UserRecord } from "./types.ts";

export interface AttendanceStartBulkResult {
  updated: number;
  skipped: number;
  results: Array<{ uid: string; status: "updated" | "skipped"; attendanceStartsFrom?: string; reason?: string }>;
}

function canBulkSetAttendanceStart(actor: SessionUser): boolean {
  return isAdminLike(actor) || hasRole(actor, "hr");
}

export async function setAttendanceStartFromFirstClockIn(
  db: SqlDatabase,
  actor: SessionUser,
  input: { uids?: string[]; allMissing?: boolean },
  now = new Date(),
  scope: OpsTenantScope = defaultOpsScope(),
): Promise<AttendanceStartBulkResult> {
  if (!canBulkSetAttendanceStart(actor)) {
    throw new ApiError(403, "FORBIDDEN", "Only Admin, HR, or Superuser can set attendance start dates in bulk.");
  }
  const sql = sqlFromScope(db, scope);
  const requested = Array.isArray(input.uids) ? [...new Set(input.uids.map((u) => String(u || "").trim()).filter(Boolean))] : [];
  const allMissing = input.allMissing === true || requested.length === 0;
  let targets: UserRecord[] = [];
  if (allMissing && requested.length === 0) {
    targets = await sql.query<UserRecord>(
      "SELECT * FROM users WHERE active = 1 AND (attendance_starts_from IS NULL OR attendance_starts_from = '')",
    );
    if (targets.length === 0) {
      console.error("attendance_start.bulk_none_missing");
    }
  } else {
    for (const uid of requested) {
      const user = await sql.queryOne<UserRecord>("SELECT * FROM users WHERE uid = ?", [uid]);
      if (!user) {
        console.error("attendance_start.bulk_user_missing", uid);
        continue;
      }
      targets.push(user);
    }
  }

  const results: AttendanceStartBulkResult["results"] = [];
  let updated = 0;
  let skipped = 0;
  const nowIso = now.toISOString();

  if (!allMissing || requested.length > 0) {
    for (const uid of requested) {
      if (!targets.some((u) => u.uid === uid)) {
        skipped += 1;
        results.push({ uid, status: "skipped", reason: "user_not_found" });
      }
    }
  }

  for (const user of targets) {
    const uid = user.uid;
    if (user.active !== 1) {
      console.error("attendance_start.bulk_skip_inactive", uid);
      skipped += 1;
      results.push({ uid, status: "skipped", reason: "inactive" });
      continue;
    }
    if (user.attendance_starts_from) {
      console.error("attendance_start.bulk_skip_already_set", uid, user.attendance_starts_from);
      skipped += 1;
      results.push({ uid, status: "skipped", reason: "already_set", attendanceStartsFrom: user.attendance_starts_from });
      continue;
    }
    const first = await sql.queryOne<{ work_date: string }>(
      `SELECT work_date FROM attendance_daily_ledger
       WHERE tenant_id = ? AND uid = ? AND clock_in_at IS NOT NULL
       ORDER BY work_date ASC LIMIT 1`,
      [scope.tenantId, uid],
    );
    if (!first?.work_date || !isValidIsoDate(first.work_date)) {
      console.error("attendance_start.bulk_skip_no_clock_in", uid);
      skipped += 1;
      results.push({ uid, status: "skipped", reason: "no_clock_in" });
      continue;
    }
    const written = await sql.execute(
      `UPDATE users SET attendance_starts_from = ?, updated_at = ?, version = version + 1
       WHERE uid = ? AND active = 1 AND (attendance_starts_from IS NULL OR attendance_starts_from = '')`,
      [first.work_date, nowIso, uid],
    );
    if (written.changes < 1) {
      console.error("attendance_start.bulk_skip_concurrent", uid);
      skipped += 1;
      results.push({ uid, status: "skipped", reason: "concurrent_or_already_set" });
      continue;
    }
    await appendAuditLog(db, {
      actorId: actor.uid,
      actorRole: actor.role,
      action: "attendance.start_from_first_clock_in",
      entityType: "user",
      entityId: uid,
      details: { attendanceStartsFrom: first.work_date },
      at: nowIso,
    });
    updated += 1;
    results.push({ uid, status: "updated", attendanceStartsFrom: first.work_date });
  }

  return { updated, skipped, results };
}
