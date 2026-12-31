import { autoClockOutForgottenAfterMidnight, autoCloseForgottenPunches, parseHhmmToMinutes } from "./attendance-clock.ts";
import { addDays, klParts, type SqlDatabase } from "./db.ts";
import { reconcilePendingCheckoutEvents } from "./ezee-sync.ts";
import { releaseClockedOutTopUpDuties, runDispatch } from "./hk-workflow.ts";
import { postDailyBirthdayAnnouncements } from "./notifications.ts";
import { autoClockOutForgottenOtAfterMidnight, autoClockOutOpenOtAtShiftStart, autoCloseOpenOt, processExpiredHmOtWindows, windowBoundsUtc, type OtRequestRow } from "./ot.ts";
import { isNonStaff, parseUserRoles } from "./rbac.ts";
import { lockDailyShiftSnapshots, resolveEffectiveDay, type RosterRow, type ShiftRow } from "./rosters.ts";
import { loadHolidayMap } from "./holidays.ts";
import { defaultOpsScope, sqlFromScope, type OpsTenantScope } from "./framework/ops-scope.ts";
import type { UserRecord } from "./types.ts";

export interface MissedClockInResult {
  checked: number;
  sent: number;
  remindedUids: string[];
}

/**
 * M122 + M123 + M152 + M154:
 * - Bulk-loads shifts, ledgers, reminders, and approved leave (eliminates N+1 queries).
 * - Skips employees on approved leave today.
 * - Handles late-night shifts crossing midnight (checks yesterday's late-night shift when hour < 3).
 * - Atomically inserts missed_clock_in_reminders + notification in one DB batch.
 */
export async function runMissedClockInReminders(db: SqlDatabase, now = new Date(), scope: OpsTenantScope = defaultOpsScope()): Promise<MissedClockInResult> {
  const sql = sqlFromScope(db, scope);
  const kl = klParts(now);
  const nowMin = kl.hour * 60 + kl.minute;
  const yesterday = addDays(kl.date, -1);

  const [users, shifts, todayLedgers, todayReminders, approvedLeaves, holidays] = await Promise.all([
    db.all<UserRecord>("SELECT * FROM users WHERE active = 1 AND pending = 0"),
    sql.query<ShiftRow>("SELECT * FROM shifts WHERE tenant_id = ? AND active = 1", [scope.tenantId]),
    sql.query<{ uid: string; work_date: string; clock_in_at: string | null }>(
      "SELECT uid, work_date, clock_in_at FROM attendance_daily_ledger WHERE tenant_id = ? AND work_date IN (?, ?) AND clock_in_at IS NOT NULL",
      [scope.tenantId, kl.date, yesterday],
    ),
    sql.query<{ uid: string; work_date: string }>(
      "SELECT uid, work_date FROM missed_clock_in_reminders WHERE tenant_id = ? AND work_date IN (?, ?)",
      [scope.tenantId, kl.date, yesterday],
    ),
    sql.query<{ uid: string; start_date: string; end_date: string }>(
      "SELECT uid, start_date, end_date FROM leave_requests WHERE tenant_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ?",
      [scope.tenantId, kl.date, yesterday],
    ),
    loadHolidayMap(db),
  ]);

  const shiftByCode = new Map(shifts.map((s) => [s.code, s]));
  const punchedSet = new Set(todayLedgers.map((l) => `${l.uid}|${l.work_date}`));
  const remindedSet = new Set(todayReminders.map((r) => `${r.uid}|${r.work_date}`));
  const onLeaveOn = (uid: string, date: string) => approvedLeaves.some((l) => l.uid === uid && l.start_date <= date && l.end_date >= date);

  // Preload current month rosters in one query
  const yearMonths = [...new Set([kl.date.slice(0, 7), yesterday.slice(0, 7)])];
  const rosterRows = await sql.query<RosterRow>(
    `SELECT * FROM rosters WHERE tenant_id = ? AND year_month IN (${yearMonths.map(() => "?").join(",")})`,
    [scope.tenantId, ...yearMonths],
  );
  const rosterByKey = new Map(rosterRows.map((r) => [`${r.uid}|${r.year_month}`, r]));

  let checked = 0;
  let sent = 0;
  const remindedUids: string[] = [];

  for (const user of users) {
    if (isNonStaff({ role: user.role, roles: parseUserRoles(user) })) continue;
    if (user.resign_date && kl.date > user.resign_date) continue;

    // Check today's shift, and if early morning (00:00-02:59), also check yesterday's late-night shift (M123)
    const datesToCheck = kl.hour < 3 ? [yesterday, kl.date] : [kl.date];
    for (const checkDate of datesToCheck) {
      if (onLeaveOn(user.uid, checkDate)) continue;
      if (punchedSet.has(`${user.uid}|${checkDate}`)) continue;
      if (remindedSet.has(`${user.uid}|${checkDate}`)) continue;

      const roster = rosterByKey.get(`${user.uid}|${checkDate.slice(0, 7)}`) ?? null;
      const eff = await resolveEffectiveDay(db, user, checkDate, false, { holidays, roster }, scope);
      if (eff.dayType !== "W" || !eff.shiftCode) continue;

      const shift = shiftByCode.get(eff.shiftCode);
      if (!shift) continue;

      checked += 1;
      const startMin = parseHhmmToMinutes(shift.start_time);
      const elapsed = checkDate === kl.date ? (nowMin - startMin) : (nowMin + 24 * 60 - startMin);
      if (elapsed < 10 || elapsed > 120) continue;

      // M154: Commit reminder deduplication row and notification atomically
      await db.batch([
        {
          sql: "INSERT OR IGNORE INTO missed_clock_in_reminders (id, tenant_id, uid, work_date, shift_code, sent_at) VALUES (?, ?, ?, ?, ?, ?)",
          params: [crypto.randomUUID(), scope.tenantId, user.uid, checkDate, shift.code, kl.iso],
        },
        {
          sql: `INSERT INTO notifications (id, uid, kind, title, body, ref_type, ref_id, created_at)
                VALUES (?, ?, 'missed_clock_in', 'Missed Clock-In Reminder', ?, 'attendance', ?, ?)`,
          params: [
            crypto.randomUUID(),
            user.uid,
            `Your ${shift.name} (${shift.start_time}) shift has started and no clock-in was recorded yet.`,
            `${user.uid}_${checkDate}`,
            kl.iso,
          ],
        },
      ]);
      remindedSet.add(`${user.uid}|${checkDate}`);
      sent += 1;
      remindedUids.push(user.uid);
    }
  }

  return { checked, sent, remindedUids };
}

const EOT_REMINDER_INTERVAL_MS = 30 * 60_000;

/** Reminds staff every 30 minutes once an open EOT has run past its expected end time. */
export async function runEotClockOutReminders(db: SqlDatabase, now = new Date(), scope: OpsTenantScope = defaultOpsScope()): Promise<{ sent: number }> {
  const sql = sqlFromScope(db, scope);
  const rows = await sql.query<OtRequestRow>(
    `SELECT * FROM ot_requests
     WHERE tenant_id = ? AND is_emergency = 1 AND ot_clock_in_at IS NOT NULL AND ot_clock_out_at IS NULL AND status NOT IN ('rejected','cancelled')`,
    [scope.tenantId],
  );
  let sent = 0;
  const nowIso = now.toISOString();
  for (const row of rows) {
    if (!row.ot_clock_in_at) continue;
    const anchor = Math.max(windowBoundsUtc(row.work_date, row.start_time, row.end_time).endMs, Date.parse(row.ot_clock_in_at));
    const last = row.eot_last_reminder_at ? Date.parse(row.eot_last_reminder_at) : anchor;
    if (now.getTime() - last < EOT_REMINDER_INTERVAL_MS) continue;
    const claimed = await sql.execute(
      `UPDATE ot_requests SET eot_last_reminder_at = ?
       WHERE id = ? AND tenant_id = ? AND ot_clock_out_at IS NULL AND eot_last_reminder_at IS ?`,
      [nowIso, row.id, scope.tenantId, row.eot_last_reminder_at ?? null],
    );
    if (claimed.changes !== 1) continue;
    await db.run(
      `INSERT INTO notifications (id, uid, kind, title, body, ref_type, ref_id, created_at)
       VALUES (?, ?, 'eot_clock_out_reminder', 'Emergency OT Still Open', ?, 'ot_request', ?, ?)`,
      [crypto.randomUUID(), row.uid,
        `Your Emergency OT started at ${row.ot_clock_in_time} on ${row.work_date}. Please clock out when you finish.`,
        row.id, nowIso],
    );
    sent += 1;
  }
  return { sent };
}

export interface CronTickResult {
  at: string;
  missedClockIn: MissedClockInResult;
  autoClose: { closedPunches: number; closedOt: number };
  eotReminders: { sent: number };
  otAutoApprove: { approved: number };
  birthdays: { posted: number };
  dailyShiftSnapshots?: { locked: number };
  errors?: Record<string, string>;
}

/**
 * M153: Each scheduled job runs in its own isolated try/catch so one failure never stops later jobs.
 * Also runs M003 checkout recovery and M240 expired session cleanup.
 */
export async function runCronTick(db: SqlDatabase, now = new Date()): Promise<CronTickResult> {
  const errors: Record<string, string> = {};
  const runJob = async <T>(name: string, fallback: T, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      errors[name] = err instanceof Error ? err.message : String(err);
      return fallback;
    }
  };

  const missedClockIn = await runJob("missedClockIn", { checked: 0, sent: 0, remindedUids: [] }, () => runMissedClockInReminders(db, now));
  const midnightPunchClose = await runJob("autoClockOutAfterMidnight", { closedPunches: 0 }, () => autoClockOutForgottenAfterMidnight(db, now));
  const midnightOtClose = await runJob("autoOtClockOutAfterMidnight", { closedOt: 0 }, () => autoClockOutForgottenOtAfterMidnight(db, now));
  const shiftStartOtClose = await runJob("autoOtClockOutAtShiftStart", { closedOt: 0 }, () => autoClockOutOpenOtAtShiftStart(db, now));
  const punchClose = await runJob("autoClosePunches", { closedPunches: 0 }, () => autoCloseForgottenPunches(db, now));
  const otClose = await runJob("autoCloseOt", { closedOt: 0 }, () => autoCloseOpenOt(db, now));
  const eotReminders = await runJob("eotReminders", { sent: 0 }, () => runEotClockOutReminders(db, now));
  const otAutoApprove = await runJob("otAutoApprove", { approved: 0 }, () => processExpiredHmOtWindows(db, now));
  const birthdays = await runJob("birthdays", { posted: 0 }, () => postDailyBirthdayAnnouncements(db, now));
  const dailyShiftSnapshots = await runJob("dailyShiftSnapshots", { locked: 0 }, () => lockDailyShiftSnapshots(db, now));
  await runJob("checkoutRecovery", 0, () => reconcilePendingCheckoutEvents(db, now));
  await runJob("hkTopUpDutyRelease", 0, async () => {
    await releaseClockedOutTopUpDuties(db, now);
    return 0;
  });
  await runJob("hkDispatch", [], () => runDispatch(db, now));
  // M240: Purge expired sessions and revoked sessions older than 7 days
  await runJob("sessionCleanup", 0, async () => {
    const cutoffRevoked = new Date(now.getTime() - 7 * 86_400_000).toISOString();
    const res = await db.run("DELETE FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)", [now.toISOString(), cutoffRevoked]);
    return res.changes;
  });

  return {
    at: now.toISOString(),
    missedClockIn,
    autoClose: {
      closedPunches: midnightPunchClose.closedPunches + punchClose.closedPunches,
      closedOt: midnightOtClose.closedOt + shiftStartOtClose.closedOt + otClose.closedOt,
    },
    eotReminders,
    otAutoApprove,
    birthdays,
    dailyShiftSnapshots,
    ...(Object.keys(errors).length > 0 ? { errors } : {}),
  };
}
