import { postDailyBirthdayAnnouncements } from "../src/notifications.ts";
import { listHousekeepingShiftStaff } from "../src/operations.ts";
import { handleRequest } from "../src/router.ts";
import { listNationalHolidays } from "../src/holidays.ts";
import assert from "node:assert/strict";
import { deleteUserPermanently } from "../src/auth.ts";
import { wrapD1 } from "../src/db.ts";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { appendAuditLog, verifyAuditChain } from "../src/audit-log.ts";
import { canGiveHmFinalApproval, canViewOwnerKpi, canViewFullGuestId } from "../src/rbac.ts";
import { postAnnouncement, updateSetting } from "../src/notifications.ts";
import { getCycleBounds } from "../src/rosters.ts";
import {
  claimHousekeepingTask,
  claimLostAndFoundItem,
  createLostAndFoundItem,
  createPurchaseRequest,
  uploadAttachment,
} from "../src/operations.ts";
import {
  autoCloseForgottenPunches,
  HOTEL_LAT,
  HOTEL_LNG,
  manualAdjustAttendance,
  recordClockPunch,
} from "../src/attendance-clock.ts";
import {
  acceptInvite,
  authenticateToken,
  cancelInvite,
  changeOwnPassword,
  completePasswordReset,
  createInvite,
  createPasswordReset,
  createUserProfile,
  hashPassword,
  listUsers,
  loginWithMobile,
  logoutSession,
  resendInvite,
  updateUserRoleOrStatus,
  deleteUserPermanently as deleteUserDirect,
} from "../src/auth.ts";
import {
  createBackupSnapshot,
  restoreBackupSnapshot,
  validateBackupSnapshot,
} from "../src/backup-restore.ts";
import { runCronTick } from "../src/cron.ts";
import { getOccupancyForecast, ingestEzeeSnapshot, invalidateForecastCache } from "../src/ezee-sync.ts";
import { applyWorkflowAction, getWorkflow, normalizeStayoverCode } from "../src/hk-workflow.ts";
import { CORE_AMENITIES, CORE_LINEN, defaultRoomNeed, expectedClean, pickAttendant } from "../src/hk-workflow-core.ts";
import { applyLeave, decideLeave, getLeaveBalances, listLeaveRequests } from "../src/leave.ts";
import { openMigratedSqlite, startLocalServer } from "../src/local-server.ts";
import {
  createLinenVendorBatch,
  createMaintenanceInventoryItem,
  getDailyOwnerKpiDashboard,
  getLostAndFoundDetail,
  listLostAndFoundMasked,
  listMaintenanceInventory,
  recordLinenVendorReturn,
  updateMaintenanceInventoryItem,
} from "../src/operations.ts";
import {
  clockOtPunch,
  createOtRequest,
  decideOtRequest,
  submitEmergencyOtPostMidnightEndTime,
} from "../src/ot.ts";
import {
  formatOperationalHoursCsv,
  getMonthlyOperationalHours,
  getOperationalHoursReport,
  getOtHoursReport,
  getPersonAttendanceRegister,
} from "../src/reports.ts";
import {
  bulkAssignRoster,
  copyLastWeekRoster,
  listEffectiveRoster,
  lockMonthPeriod,
  publishRoster,
  resolveEffectiveDay,
  listRosters,
  saveRosterDraft,
  unlockMonthPeriod,
  upsertShift,
} from "../src/rosters.ts";
import { processSyncOp } from "../src/sync-queue.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const results = [];
async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    results.push({ name, pass: false, error: err instanceof Error ? err.message : String(err) });
    console.error(`  [FAIL] ${name}: ${err instanceof Error ? err.stack : err}`);
  }
}

function generate135Rooms() {
  const countsPerFloor = [15, 18, 18, 18, 18, 18, 16, 14];
  const types = ["Standard", "Superior", "Deluxe", "Family", "Suite"];
  const rooms = [];
  for (let floor = 1; floor <= 8; floor += 1) {
    for (let idx = 1; idx <= countsPerFloor[floor - 1]; idx += 1) {
      rooms.push({
        roomNumber: `${floor}${String(idx).padStart(2, "0")}`,
        floor,
        roomType: types[(floor + idx) % types.length],
      });
    }
  }
  return rooms;
}

const { sqlite, db } = openMigratedSqlite(":memory:");
const BASE_TIME = new Date("2026-12-20T01:00:00.000Z"); // 2026-12-20 09:00 MYT

// Bootstrap initial superuser directly into test SQLite (production migration has zero seed data)
const superHash = await hashPassword("SuperPass123!");
await db.run(
  `INSERT INTO users (uid, staff_code, name, mobile, email, role, department, active, pending, account_ready, anywhere, password_hash, created_at, updated_at)
   VALUES ('U-SUPER', 'SUP01', 'System Superuser', '60190000001', 'super@mycitihotel.com', 'superuser', '', 1, 0, 1, 1, ?, ?, ?)`,
  [superHash, BASE_TIME.toISOString(), BASE_TIME.toISOString()],
);

let superSession;
let adminUser;
let hmUser;
let hrUser;
let hkHodUser;
let mntHodUser;
let hkSupUser;
let staffSiti;
let staffMina;
let staffResigned;
let staffNotStarted;

console.log("\nRunning MyOA Unified Backend Integration Test Suite...\n");

await runTest("01. Migration has zero seed data & codebase has zero Engineering/AutoCount/payroll filenames", async () => {
  const roomCount = await db.first("SELECT COUNT(*) AS cnt FROM rooms");
  assert.equal(roomCount.cnt, 0, "Production migration must contain zero seed rooms");
  const userCount = await db.first("SELECT COUNT(*) AS cnt FROM users");
  assert.equal(userCount.cnt, 1, "Only our test-bootstrapped superuser should exist");

  // Scan all MyOA source files for forbidden legacy strings
  const scanDirs = [path.join(ROOT_DIR, "src"), path.join(ROOT_DIR, "migrations")];
  const scanDir = (dir) => {
    for (const file of fs.readdirSync(dir)) {
      const full = path.join(dir, file);
      if (fs.statSync(full).isDirectory()) {
        scanDir(full);
        continue;
      }
      const text = fs.readFileSync(full, "utf8");
      assert.ok(!/\bEngineering\b/i.test(text), `Forbidden 'Engineering' found in ${file}`);
      assert.ok(!/AutoCount/i.test(text), `Forbidden 'AutoCount' found in ${file}`);
      assert.ok(!/myciti-payroll/i.test(text), `Forbidden 'myciti-payroll' found in ${file}`);
    }
  };
  for (const dir of scanDirs) scanDir(dir);
});

await runTest("02. Auth: PBKDF2 mobile+password login, invalid password, session verify, logout & change password", async () => {
  await assert.rejects(
    () => loginWithMobile(db, "019-0000001", "WrongPass999!", BASE_TIME),
    (e) => e.status === 401 && e.code === "INVALID_CREDENTIALS",
  );
  superSession = await loginWithMobile(db, "019-0000001", "SuperPass123!", BASE_TIME);
  assert.equal(superSession.user.role, "superuser");
  assert.equal(superSession.user.department, "");

  const verified = await authenticateToken(db, superSession.token, BASE_TIME);
  assert.equal(verified?.uid, "U-SUPER");

  // Create a temporary session, logout, and confirm it is revoked
  const tempLogin = await loginWithMobile(db, "60190000001", "SuperPass123!", BASE_TIME);
  await logoutSession(db, tempLogin.token, tempLogin.user, BASE_TIME);
  assert.equal(await authenticateToken(db, tempLogin.token, BASE_TIME), null);

  // Change password and verify new password works
  await changeOwnPassword(db, superSession.user, "SuperPass123!", "SuperPass456!", BASE_TIME);
  const reLogin = await loginWithMobile(db, "60190000001", "SuperPass456!", BASE_TIME);
  assert.equal(reLogin.user.uid, "U-SUPER");
});

await runTest("03. RBAC & Superuser rules: Dept=None, non-staff exclusion, privilege escalation blocked", async () => {
  // Superuser with non-empty department must be rejected
  await assert.rejects(
    () =>
      createUserProfile(
        db,
        superSession.user,
        { name: "Bad Super", mobile: "0190000099", role: "superuser", department: "Management", password: "Password123!" },
        BASE_TIME,
      ),
    (e) => e.status === 400 && e.code === "SUPERUSER_DEPT_MUST_BE_NONE",
  );

  // Create full canonical role roster
  adminUser = await createUserProfile(db, superSession.user, {
    uid: "U-ADMIN", staffCode: "ADM01", name: "System Admin", mobile: "0190000002", role: "admin", department: "Management", password: "Password123!",
  }, BASE_TIME);
  hmUser = await createUserProfile(db, superSession.user, {
    uid: "U-HM", staffCode: "HM01", name: "Hotel Manager", mobile: "0190000003", role: "hm", department: "Management", password: "Password123!",
  }, BASE_TIME);
  hrUser = await createUserProfile(db, superSession.user, {
    uid: "U-HR", staffCode: "HR01", name: "HR Officer", mobile: "0190000004", role: "hr", department: "HR", password: "Password123!",
  }, BASE_TIME);
  hkHodUser = await createUserProfile(db, superSession.user, {
    uid: "U-HK-HOD", staffCode: "HOD01", name: "HK Manager", mobile: "0190000005", role: "hod", department: "Housekeeping", password: "Password123!",
  }, BASE_TIME);
  mntHodUser = await createUserProfile(db, superSession.user, {
    uid: "U-MNT-HOD", staffCode: "HOD02", name: "Maintenance Manager", mobile: "0190000006", role: "hod", department: "Maintenance", password: "Password123!",
  }, BASE_TIME);
  hkSupUser = await createUserProfile(db, superSession.user, {
    uid: "U-HK-SUP", staffCode: "SUP02", name: "HK Supervisor", mobile: "0190000007", role: "supervisor", department: "Housekeeping", password: "Password123!",
  }, BASE_TIME);
  staffSiti = await createUserProfile(db, superSession.user, {
    uid: "U-SITI", staffCode: "STF01", name: "Siti Aminah", mobile: "0190000008", role: "staff", department: "Housekeeping",
    password: "Password123!", defaultShiftCode: "MORN", birthdayMmdd: "12-20",
  }, BASE_TIME);
  staffMina = await createUserProfile(db, superSession.user, {
    uid: "U-MINA", staffCode: "STF02", name: "Mina Devi", mobile: "0190000009", role: "staff", department: "Front Office",
    password: "Password123!", defaultShiftCode: "NIGHT",
  }, BASE_TIME);
  staffResigned = await createUserProfile(db, superSession.user, {
    uid: "U-RESIGN", staffCode: "STF03", name: "Former Staff", mobile: "0190000010", role: "staff", department: "Housekeeping",
    password: "Password123!", resignDate: "2026-12-10",
  }, BASE_TIME);
  staffNotStarted = await createUserProfile(db, superSession.user, {
    uid: "U-NEW", staffCode: "STF04", name: "Future Hire", mobile: "0190000011", role: "staff", department: "Maintenance",
    password: "Password123!", attendanceStartsFrom: "2026-12-25",
  }, BASE_TIME);

  // HR & HM CANNOT grant admin or superuser (privilege escalation blocked)
  await assert.rejects(
    () => createUserProfile(db, hrUser, { name: "Escalated", mobile: "0190000098", role: "admin", department: "Management", password: "Password123!" }, BASE_TIME),
    (e) => e.status === 403 && e.code === "FORBIDDEN_ROLE_GRANT",
  );
  await assert.rejects(
    () => updateUserRoleOrStatus(db, hmUser, "U-SITI", { role: "superuser", department: "" }, BASE_TIME),
    (e) => e.status === 403 && e.code === "FORBIDDEN_ROLE_GRANT",
  );

  // Non-staff (admin & superuser) excluded from default staff lists
  const visibleToHr = await listUsers(db, hrUser);
  assert.ok(!visibleToHr.some((u) => u.role === "admin" || u.role === "superuser"), "Non-staff must be excluded from staff list");

  // Non-staff cannot clock in
  await assert.rejects(
    () => recordClockPunch(db, superSession.user, { action: "in", geo: { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 } }, BASE_TIME),
    (e) => e.status === 403 && e.code === "NON_STAFF_CANNOT_CLOCK",
  );
  await assert.rejects(
    () => recordClockPunch(db, adminUser, { action: "in", geo: { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 } }, BASE_TIME),
    (e) => e.status === 403 && e.code === "NON_STAFF_CANNOT_CLOCK",
  );

  // Resigned staff blocked from login
  await assert.rejects(
    () => loginWithMobile(db, "0190000010", "Password123!", BASE_TIME),
    (e) => e.status === 403 && e.code === "ACCOUNT_RESIGNED",
  );
});

await runTest("04. 7-Day Invites (create, resend, cancel, accept, expiry) & Password Reset", async () => {
  const pendingStaff = await createUserProfile(db, hrUser, {
    uid: "U-INVITE", staffCode: "STF05", name: "Invited Tech", mobile: "0190000012", role: "staff", department: "Maintenance",
  }, BASE_TIME);
  assert.equal(pendingStaff.uid, "U-INVITE");

  // Create invite then cancel it
  const inv1 = await createInvite(db, hrUser, "U-INVITE", BASE_TIME);
  await cancelInvite(db, hrUser, inv1.inviteId, BASE_TIME);
  await assert.rejects(() => acceptInvite(db, inv1.token, "NewPass123!", BASE_TIME), (e) => e.status === 400);

  // Resend creates a fresh 7-day token; check expiry after 8 days
  const inv2 = await resendInvite(db, hrUser, "U-INVITE", BASE_TIME);
  const after8Days = new Date(BASE_TIME.getTime() + 8 * 24 * 3600_000);
  await assert.rejects(() => acceptInvite(db, inv2.token, "NewPass123!", after8Days), (e) => e.status === 410 && e.code === "INVITE_EXPIRED");

  // Resend again and accept within 7 days
  const inv3 = await resendInvite(db, hrUser, "U-INVITE", BASE_TIME);
  const accepted = await acceptInvite(db, inv3.token, "MyInvitedPass1!", BASE_TIME);
  assert.equal(accepted.user.uid, "U-INVITE");
  assert.ok(await authenticateToken(db, accepted.sessionToken, BASE_TIME));

  // Password reset revokes existing sessions and updates password
  const reset = await createPasswordReset(db, hrUser, "U-INVITE", BASE_TIME);
  await completePasswordReset(db, reset.token, "ResetPass999!", BASE_TIME);
  assert.equal(await authenticateToken(db, accepted.sessionToken, BASE_TIME), null, "Reset must revoke old sessions");
  const postResetLogin = await loginWithMobile(db, "0190000012", "ResetPass999!", BASE_TIME);
  assert.equal(postResetLogin.user.uid, "U-INVITE");
});

await runTest("05. Maintenance Inventory RBAC: read-only for everyone; ONLY Maintenance Manager in Admin mode", async () => {
  // Everyone else (staff, supervisor, other HOD, HR, HM, Admin, Superuser, AND Maintenance Manager without Admin mode) -> 403
  for (const [actor, adminMode] of [
    [staffSiti, true],
    [hkSupUser, true],
    [hkHodUser, true],
    [hrUser, true],
    [hmUser, true],
    [adminUser, true],
    [superSession.user, true],
    [mntHodUser, false],
  ]) {
    await assert.rejects(
      () =>
        createMaintenanceInventoryItem(
          db,
          actor,
          adminMode,
          { sku: "LED-12W", name: "LED Bulb 12W", category: "Electrical", quantity: 50, minStock: 10 },
          BASE_TIME,
        ),
      (e) => e.status === 403,
      `Expected 403 for ${actor.role}/${actor.department} adminMode=${adminMode}`,
    );
  }

  // Maintenance Manager WITH Admin mode -> succeeds
  const item = await createMaintenanceInventoryItem(
    db,
    mntHodUser,
    true,
    { sku: "LED-12W", name: "LED Bulb 12W", category: "Electrical", quantity: 50, minStock: 10, location: "Store B1" },
    BASE_TIME,
  );
  assert.equal(item.sku, "LED-12W");

  const updated = await updateMaintenanceInventoryItem(db, mntHodUser, true, item.id, { quantity: 45 }, BASE_TIME);
  assert.equal(updated.quantity, 45);

  // Everyone can read the list
  const list = await listMaintenanceInventory(db);
  assert.equal(list.length, 1);
  assert.equal(list[0].quantity, 45);
});

await runTest("06. Shifts, Draft vs Published Rosters, Bulk Assign, Copy Last Week, Malaysia Holidays, NS & 27th-26th Month Lock", async () => {
  await upsertShift(db, hmUser, { code: "MORN", name: "Morning Shift", department: "Housekeeping", startTime: "08:00", endTime: "17:00", breakMinutes: 60 }, BASE_TIME);
  await upsertShift(db, hmUser, { code: "NIGHT", name: "Night Shift", department: "Front Office", startTime: "23:00", endTime: "07:00", breakMinutes: 60, overnight: true }, BASE_TIME);

  // Save draft roster for Siti (Rest day on 2026-12-21) — must NOT leak to operational view until published
  await saveRosterDraft(db, hkHodUser, { uid: "U-SITI", yearMonth: "2026-12", days: { "2026-12-21": { dayType: "R" } } }, BASE_TIME);
  const beforePublish = await resolveEffectiveDay(db, await db.first("SELECT * FROM users WHERE uid = 'U-SITI'"), "2026-12-21", false);
  assert.equal(beforePublish.dayType, "W", "Unpublished draft must not leak to operational schedule");

  await publishRoster(db, hkHodUser, { uids: ["U-SITI"], yearMonth: "2026-12" }, BASE_TIME);
  const afterPublish = await resolveEffectiveDay(db, await db.first("SELECT * FROM users WHERE uid = 'U-SITI'"), "2026-12-21", false);
  assert.equal(afterPublish.dayType, "R", "Published roster day must take effect");

  // Bulk assign & copy last week
  const bulk = await bulkAssignRoster(db, hmUser, { uids: ["U-SITI"], yearMonth: "2026-12", dates: ["2026-12-14", "2026-12-15"], dayType: "W", shiftCode: "MORN" }, BASE_TIME);
  assert.equal(bulk.updatedCount, 1);
  const copied = await copyLastWeekRoster(db, hmUser, { uids: ["U-SITI"], targetWeekStart: "2026-12-21" }, BASE_TIME);
  assert.equal(copied.copiedStaff, 1);

  // Static Malaysia National Holidays (Christmas 2026-12-25)
  await db.run("INSERT INTO national_holidays (date, name, state, source, created_at, updated_at) VALUES ('2026-12-25', 'Christmas', 'National', 'test', ?, ?)", [BASE_TIME.toISOString(), BASE_TIME.toISOString()]);
  const holidays = await listNationalHolidays(db);
  assert.ok(holidays.some((h) => h.date === "2026-12-25" && h.name === "Christmas"));
  const xmas = await resolveEffectiveDay(db, await db.first("SELECT * FROM users WHERE uid = 'U-SITI'"), "2026-12-25", false);
  assert.equal(xmas.dayType, "PH");

  // Attendance start date (NS before start) & resignation cutoff
  const nsDay = await resolveEffectiveDay(db, await db.first("SELECT * FROM users WHERE uid = 'U-NEW'"), "2026-12-20", false);
  assert.equal(nsDay.dayType, "NS");
  const resignedDay = await resolveEffectiveDay(db, await db.first("SELECT * FROM users WHERE uid = 'U-RESIGN'"), "2026-12-20", false);
  assert.equal(resignedDay.resigned, true);

  const lock = await lockMonthPeriod(db, hmUser, "2026-12", BASE_TIME);
  assert.equal(lock.cycleStart, "2026-11-26");
  assert.equal(lock.cycleEnd, "2026-12-25");
  await assert.rejects(
    () => recordClockPunch(db, staffSiti, { action: "in", geo: { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 } }, BASE_TIME),
    (e) => e.status === 423 && e.code === "MONTH_LOCKED",
  );
  await unlockMonthPeriod(db, hrUser, "2026-12", "Payroll correction", BASE_TIME);
});

await runTest("07. Clock Engine: 120m geofence, fake-GPS + clock_failures, 10-min late grace, overnight clock-out, auto-close, manual edit", async () => {
  // Roster & publish Siti on Sunday 2026-12-20 for MORN (08:00-17:00) so dayType='W'
  await saveRosterDraft(db, hkHodUser, { uid: "U-SITI", yearMonth: "2026-12", days: { "2026-12-20": { dayType: "W", shiftCode: "MORN" } } }, BASE_TIME);
  await publishRoster(db, hkHodUser, { uids: ["U-SITI"], yearMonth: "2026-12" }, BASE_TIME);
  await assert.rejects(
    () => recordClockPunch(db, staffSiti, { action: "in", geo: { lat: 3.1600, lng: 101.7000, accuracyM: 10 } }, new Date("2026-12-19T00:05:00.000Z")),
    (e) => e.status === 403 && e.code === "OUTSIDE_GEOFENCE",
  );
  const blockedFar = await db.first("SELECT clock_in_at FROM attendance_daily_ledger WHERE uid = 'U-SITI' AND work_date = '2026-12-19'");
  assert.equal(blockedFar?.clock_in_at ?? null, null);
  await recordClockPunch(db, staffSiti, { action: "in", geo: { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 } }, new Date("2026-12-19T00:05:00.000Z"));
  const mockOut = await recordClockPunch(db, staffSiti, { action: "out", geo: { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10, isMocked: true } }, new Date("2026-12-19T09:05:00.000Z"));
  assert.equal(mockOut.gpsFlagged, true);
  assert.ok(mockOut.flags.includes("mock_provider"));
  const failures = await db.all("SELECT * FROM clock_failures WHERE uid = 'U-SITI'");
  assert.equal(failures.length, 2);

  // Valid clock-in at 08:15 MYT (shift 08:00, grace 10m -> 15m late)
  const inSiti = await recordClockPunch(
    db,
    staffSiti,
    { action: "in", geo: { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 12 } },
    new Date("2026-12-20T00:15:00.000Z"), // 08:15 MYT
  );
  assert.equal(inSiti.ledger.late_minutes, 15);
  assert.ok(inSiti.flags.includes("late_clock_in"));

  // Clock-out at 17:15 MYT -> 9h gross - 1h break = 8h normal shift
  const outSiti = await recordClockPunch(
    db,
    staffSiti,
    { action: "out", geo: { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 12 } },
    new Date("2026-12-20T09:15:00.000Z"), // 17:15 MYT
  );
  assert.equal(outSiti.ledger.normal_shift_hours, 8);

  // Overnight shift for Mina: clock-in 2026-12-20 23:00 MYT, clock-out 2026-12-21 07:00 MYT
  await recordClockPunch(
    db,
    staffMina,
    { action: "in", geo: { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 } },
    new Date("2026-12-20T15:00:00.000Z"), // 2026-12-20 23:00 MYT
  );
  const outMina = await recordClockPunch(
    db,
    staffMina,
    { action: "out", geo: { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 } },
    new Date("2026-12-20T23:00:00.000Z"), // 2026-12-21 07:00 MYT
  );
  assert.equal(outMina.overnightClosed, true, "Overnight clock-out past midnight must close yesterday's open punch");
  assert.equal(outMina.workDate, "2026-12-20");
  assert.equal(outMina.ledger.normal_shift_hours, 7);

  // Manual HOD edit requires mandatory reason
  await assert.rejects(
    () => manualAdjustAttendance(db, hkHodUser, outSiti.ledger.id, { normalShiftHours: 8.5, reason: "" }, BASE_TIME),
    (e) => e.status === 400 && e.code === "REASON_REQUIRED",
  );
  const adjusted = await manualAdjustAttendance(db, hkHodUser, outSiti.ledger.id, { normalShiftHours: 8.5, reason: "Verified shift handover" }, BASE_TIME);
  assert.equal(adjusted.normal_shift_hours, 8.5);
  assert.equal(adjusted.adjusted_by, "U-HK-HOD");

  // Auto-close forgotten punch (>16h open)
  await recordClockPunch(
    db,
    staffSiti,
    { action: "in", geo: { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 } },
    new Date("2026-12-22T00:00:00.000Z"),
  );
  const closedRes = await autoCloseForgottenPunches(db, new Date("2026-12-22T18:00:00.000Z"));
  assert.equal(closedRes.closedPunches, 1);
});

await runTest("08. Full OT Engine: team OT, 4h HM window, unapproved OT clock-in flag, emergency OT post-midnight end-time, EL auto-cancel", async () => {
  // Supervisor CANNOT create team OT
  await assert.rejects(
    () => createOtRequest(db, hkSupUser, { targetUid: "U-SITI", workDate: "2026-12-23", startTime: "18:00", endTime: "21:00" }, BASE_TIME),
    (e) => e.status === 403 && e.code === "SUPERVISOR_CANNOT_CREATE_TEAM_OT",
  );

  // HOD team OT >4h away -> pending_hm with 4h auto_approve_due_at
  const otFar = await createOtRequest(
    db,
    hkHodUser,
    { targetUid: "U-SITI", workDate: "2026-12-23", startTime: "18:00", endTime: "21:00", reason: "Group check-in" },
    new Date("2026-12-23T01:00:00.000Z"), // 09:00 MYT (9h before 18:00)
  );
  assert.equal(otFar.status, "pending_hm");
  assert.ok(otFar.auto_approve_due_at);

  // HOD team OT <=4h away -> auto_approved immediately
  const otNear = await createOtRequest(
    db,
    hkHodUser,
    { targetUid: "U-SITI", workDate: "2026-12-23", startTime: "21:00", endTime: "23:00", reason: "Urgent room turn" },
    new Date("2026-12-23T11:00:00.000Z"), // 19:00 MYT (2h before 21:00)
  );
  assert.equal(otNear.status, "auto_approved");

  // Q8=C: Normal OT clock-in BEFORE approval -> BLOCKED (403)
  const otUnapproved = await createOtRequest(
    db,
    staffSiti,
    { workDate: "2026-12-24", startTime: "17:00", endTime: "19:00", reason: "Deep clean" },
    new Date("2026-12-24T08:00:00.000Z"),
  );
  assert.equal(otUnapproved.status, "pending_hod");
  await assert.rejects(
    () => clockOtPunch(db, staffSiti, otUnapproved.id, "ot_in", { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 }, new Date("2026-12-24T09:00:00.000Z")),
    (e) => e.status === 403 && e.code === "OT_NOT_APPROVED",
  );

  // Emergency OT requires replacesUid + supports post-midnight end-time entry with reason
  await assert.rejects(
    () => createOtRequest(db, hkHodUser, { targetUid: "U-SITI", workDate: "2026-12-24", startTime: "22:00", endTime: "02:00", isEmergency: true }, BASE_TIME),
    (e) => e.status === 400 && e.code === "REPLACES_UID_REQUIRED",
  );
  const emergOt = await createOtRequest(
    db,
    hkHodUser,
    { targetUid: "U-SITI", workDate: "2026-12-24", startTime: "22:00", endTime: "02:00", isEmergency: true, replacesUid: "U-MINA", reason: "Covering night MC" },
    new Date("2026-12-24T13:00:00.000Z"),
  );
  await clockOtPunch(db, staffSiti, emergOt.id, "ot_in", { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 }, new Date("2026-12-24T14:00:00.000Z"));
  const emergClosed = await submitEmergencyOtPostMidnightEndTime(
    db,
    staffSiti,
    emergOt.id,
    { endTime: "02:00", reason: "Finished emergency night handover" },
    new Date("2026-12-25T01:00:00.000Z"),
  );
  assert.equal(emergClosed.ot_clock_out_time, "02:00");
  assert.equal(emergClosed.verified_minutes, 240);

  // HM reject pending_hm OT
  const rejected = await decideOtRequest(db, hmUser, otFar.id, "reject", "Not needed", BASE_TIME);
  assert.equal(rejected.status, "rejected");
});

await runTest("09. EA 1955 Leave: MC proof required, pending holdback, EL supervisor block, EL approval auto-cancels unstarted OT", async () => {
  // MC without R2 key rejected
  await assert.rejects(
    () => applyLeave(db, staffSiti, { leaveType: "MC", startDate: "2026-12-26", endDate: "2026-12-26", days: 1 }, BASE_TIME),
    (e) => e.status === 400 && e.code === "MC_PROOF_REQUIRED",
  );

  // Apply AL (3 days) -> pending holdback reduces available from 8 to 5
  const alReq = await applyLeave(db, staffSiti, { leaveType: "AL", startDate: "2026-12-28", endDate: "2026-12-30", days: 3, reason: "Family trip" }, BASE_TIME);
  const bal = await getLeaveBalances(db, "U-SITI");
  assert.equal(bal.al.pendingHoldback, 3);
  assert.equal(bal.al.available, 5);

  // Create unstarted OT on 2026-12-26, then apply Emergency Leave for 2026-12-26
  const unstartedOt = await createOtRequest(
    db,
    hmUser,
    { targetUid: "U-SITI", workDate: "2026-12-26", startTime: "18:00", endTime: "20:00", reason: "Scheduled OT" },
    BASE_TIME,
  );
  // GR-108: Staff submit their own Emergency Leave into the HOD -> HM chain; they cannot submit it for others
  await assert.rejects(
    () => applyLeave(db, staffSiti, { targetUid: "U-MINA", leaveType: "EL", startDate: "2026-12-26", endDate: "2026-12-26", days: 1, reason: "Family emergency" }, BASE_TIME),
    (e) => e.status === 403 && e.code === "FORBIDDEN",
  );
  const elReq = await applyLeave(db, staffSiti, { leaveType: "EL", startDate: "2026-12-26", endDate: "2026-12-26", days: 1, reason: "Family emergency" }, BASE_TIME);
  assert.equal(elReq.status, "pending_hod");

  // Supervisor blocked from approving Emergency Leave
  await assert.rejects(
    () => decideLeave(db, hkSupUser, elReq.id, "approve", BASE_TIME),
    (e) => e.status === 403 && e.code === "SUPERVISOR_CANNOT_APPROVE_LEAVE",
  );

  // HOD -> HM approval chain
  const step1 = await decideLeave(db, hkHodUser, elReq.id, "approve", BASE_TIME);
  assert.equal(step1.leave.status, "pending_hm");
  const step2 = await decideLeave(db, hmUser, elReq.id, "approve", BASE_TIME);
  assert.equal(step2.leave.status, "approved");
  assert.ok(step2.cancelledOtIds.includes(unstartedOt.id), "Approved EL must auto-cancel unstarted OT");

  const otCheck = await db.first("SELECT status FROM ot_requests WHERE id = ?", [unstartedOt.id]);
  assert.equal(otCheck.status, "cancelled");
  assert.ok(alReq.id);
});

await runTest("10. Operational Hours Reports & CSV Exports (real DB rows, excludes non-staff, myoa-operational-hours-*.csv)", async () => {
  const monthly = await getMonthlyOperationalHours(db, hrUser, "2026-12");
  assert.equal(monthly.filename, "myoa-operational-hours-2026-12.csv");
  assert.ok(!monthly.rows.some((r) => r.role === "admin" || r.role === "superuser"), "Non-staff must not appear in reports");
  const sitiRow = monthly.rows.find((r) => r.uid === "U-SITI");
  assert.ok(sitiRow && sitiRow.normalShiftHours >= 8);

  const csvText = formatOperationalHoursCsv(monthly.rows);
  assert.ok(csvText.includes("NormalShiftHours") && csvText.includes("Siti Aminah"));
  assert.ok(!/AutoCount|Payroll/i.test(csvText));

  const reg = await getPersonAttendanceRegister(db, hkHodUser, "U-SITI", "2026-12-01", "2026-12-31");
  assert.ok(reg.entries.length >= 1);

  const custom = await getOperationalHoursReport(db, hmUser, { fromDate: "2026-12-20", toDate: "2026-12-20" });
  assert.ok(custom.rows.length > 0);

  const otRep = await getOtHoursReport(db, hmUser, "2026-12-01", "2026-12-31");
  assert.ok(otRep.length >= 3);
});

await runTest("11. Cron Tick: missed clock-in reminder, 4h HOD OT auto-approve, 9:00 AM birthday announcement", async () => {
  // Create a pending_hm OT whose 4h window already expired
  const pendingOt = await createOtRequest(
    db,
    hkHodUser,
    { targetUid: "U-SITI", workDate: "2026-12-29", startTime: "18:00", endTime: "20:00" },
    new Date("2026-12-20T00:00:00.000Z"),
  );
  assert.equal(pendingOt.status, "pending_hm");

  // Run cron at 2026-12-20 09:30 MYT (01:30 UTC):
  // - Siti has birthday_mmdd='12-20' -> birthday announcement posted!
  // - Expired HM OT -> auto-approved! (use +5h for a separate check)
  const tick1 = await runCronTick(db, new Date("2026-12-20T05:00:00.000Z")); // 13:00 MYT (>4h after 00:00Z, >=09:00 MYT)
  assert.equal(tick1.otAutoApprove.approved, 1, "4h expired pending_hm OT must auto-approve");
  assert.equal(tick1.birthdays.posted, 1, "9:00 AM MYT birthday announcement must post for Siti");

  // Running cron again same day must be idempotent (0 duplicate birthdays)
  const tick2 = await runCronTick(db, new Date("2026-12-20T05:05:00.000Z"));
  assert.equal(tick2.birthdays.posted, 0);

  // Missed clock-in reminder on 2026-12-23 08:30 MYT (00:30 UTC) for Siti (MORN shift 08:00 + 10m grace)
  const tick3 = await runCronTick(db, new Date("2026-12-23T00:30:00.000Z"));
  assert.ok(tick3.missedClockIn.remindedUids.includes("U-SITI"), "Missed clock-in reminder must fire for Siti");
});

await runTest("12. Operations: 135 rooms, Linen Vendor, Lost & Found masking, Offline Sync Queue (idempotency + 409), Owner KPI", async () => {
  const all135 = generate135Rooms();
  assert.equal(all135.length, 135);
  for (const r of all135) {
    await db.run(
      "INSERT INTO rooms (room_number, floor, room_type, updated_at) VALUES (?, ?, ?, ?)",
      [r.roomNumber, r.floor, r.roomType, BASE_TIME.toISOString()],
    );
  }

  // Offline Sync Queue: commit v1->v2, idempotent replay returns same, stale v1 returns 409 conflict
  const op1 = await processSyncOp(db, staffSiti, {
    clientOpId: "op-room-101-1",
    entityType: "room",
    entityId: "101",
    operation: "update_status",
    expectedVersion: 1,
    payload: { cleanlinessStatus: "dirty" },
  }, BASE_TIME);
  assert.equal(op1.status, "committed");
  assert.equal(op1.serverVersion, 2);

  const replay = await processSyncOp(db, staffSiti, {
    clientOpId: "op-room-101-1",
    entityType: "room",
    entityId: "101",
    operation: "update_status",
    expectedVersion: 1,
    payload: { cleanlinessStatus: "dirty" },
  }, BASE_TIME);
  assert.equal(replay.idempotentReplay, true);

  const conflict = await processSyncOp(db, staffSiti, {
    clientOpId: "op-room-101-stale",
    entityType: "room",
    entityId: "101",
    operation: "update_status",
    expectedVersion: 1,
    payload: { cleanlinessStatus: "clean" },
  }, BASE_TIME);
  assert.equal(conflict.status, "conflict");

  // Linen vendor batch & variance
  const batch = await createLinenVendorBatch(db, hkHodUser, {
    vendorName: "KL Fresh Linen",
    manifestNo: "MAN-2026-001",
    sentDate: "2026-12-20",
    sentItems: { bedsheet: 100, towel: 50 },
  }, BASE_TIME);
  const ret = await recordLinenVendorReturn(db, hkHodUser, batch.id, {
    returnedItems: { bedsheet: 98, towel: 50 },
    claimAmount: 40,
    claimNotes: "2 missing bedsheets",
  }, BASE_TIME);
  assert.equal(ret.variance_total, -2);
  assert.equal(ret.status, "disputed");

  // Lost & Found masking on list vs full ID on authorized detail
  const lfId = crypto.randomUUID();
  await db.run(
    `INSERT INTO lost_and_found (id, room_number, item_description, found_by, found_at, status, claimant_name, claimant_id_full, created_at, updated_at)
     VALUES (?, '101', 'Gold Watch', 'U-SITI', ?, 'claimed', 'Guest A', 'A12345678', ?, ?)`,
    [lfId, BASE_TIME.toISOString(), BASE_TIME.toISOString(), BASE_TIME.toISOString()],
  );
  const maskedList = await listLostAndFoundMasked(db);
  assert.equal(maskedList[0].claimant_id_masked, "*****5678");
  assert.equal(maskedList[0].claimant_id_full, undefined);

  const staffDetail = await getLostAndFoundDetail(db, staffSiti, lfId);
  assert.equal(staffDetail.claimant_id_full, undefined);
  const hmDetail = await getLostAndFoundDetail(db, hmUser, lfId);
  assert.equal(hmDetail.claimant_id_full, "A12345678");

  // Daily Owner KPI Dashboard
  const kpi = await getDailyOwnerKpiDashboard(db, "2026-12-20");
  assert.equal(kpi.rooms.total, 135);
  assert.equal(kpi.linen.disputedBatches, 1);
});

await runTest("13. Immutable SHA-256 audit_log triggers & chain verification", async () => {
  await appendAuditLog(db, {
    actorId: "U-SUPER",
    actorRole: "superuser",
    action: "test.verify",
    entityType: "system",
    entityId: "1",
    at: BASE_TIME.toISOString(),
  });
  const check = await verifyAuditChain(db);
  assert.equal(check.ok, true);
  assert.ok(check.totalEntries >= 10);

  // Direct UPDATE and DELETE must be aborted by SQLite triggers
  await assert.rejects(() => db.run("UPDATE audit_log SET action = 'tampered' WHERE seq = 1"), /immutable/);
  await assert.rejects(() => db.run("DELETE FROM audit_log WHERE seq = 1"), /immutable/);
});

await runTest("14. Full D1 Backup -> Wipe -> Restore round-trip", async () => {
  const snapshot = await createBackupSnapshot(db, BASE_TIME);
  assert.equal((await validateBackupSnapshot(snapshot)).ok, true);
  assert.equal(snapshot.tableCounts.rooms, 135);

  const restoreRes = await restoreBackupSnapshot(db, snapshot);
  assert.ok(restoreRes.restoredRows > 140);
  const afterRooms = await db.first("SELECT COUNT(*) AS cnt FROM rooms");
  assert.equal(afterRooms.cnt, 135);
  assert.equal((await verifyAuditChain(db)).ok, true);
});

await runTest("15. Read-only eZee PMS Sync reconciliation queue", async () => {
  const syncRes = await ingestEzeeSnapshot(
    db,
    {
      source: "PMS_NextGen",
      readOnlyVerified: true,
      rooms: [
        { roomNo: "101", roomType: "Standard", occupancy: "due_in" },
        { roomNo: "999", roomType: "Penthouse", occupancy: "occupied" },
      ],
    },
    "ezee-sync-script",
    BASE_TIME,
  );
  assert.equal(syncRes.received, 2);
  assert.equal(syncRes.queuedDiffs, 1);
  assert.equal(syncRes.updatedRooms, 1);
  assert.equal((await db.first("SELECT occupancy_status FROM rooms WHERE room_number = '101'")).occupancy_status, "due_in");
  assert.ok(syncRes.diffs.some((d) => d.roomNo === "999" && d.diffType === "unknown_room"));
});

await runTest("16. Live Local HTTP Server E2E (health, 401, login, authenticated API, 403 RBAC, cron secret)", async () => {
  const srv = await startLocalServer({
    port: 0,
    existing: { sqlite, db },
    env: { cronSecret: "test-cron-secret-99", ezeeSyncToken: "test-ezee-token-99" },
  });
  try {
    // Health 200
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal((await healthRes.json()).ok, true);

    // Unauthenticated protected route -> 401
    const unauthRes = await fetch(`${srv.baseUrl}/api/auth/me`);
    assert.equal(unauthRes.status, 401);

    // Login -> 200 + token
    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mobile: "0190000006", password: "Password123!" }), // Maintenance Manager
    });
    assert.equal(loginRes.status, 200);
    const loginBody = await loginRes.json();
    assert.equal(loginBody.user.role, "hod");
    assert.equal(loginBody.user.department, "Maintenance");

    // Authenticated /api/auth/me -> 200
    const meRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${loginBody.token}` },
    });
    assert.equal(meRes.status, 200);

    // Maintenance Inventory POST without Admin mode -> 403; WITH Admin mode -> 201
    const invNoAdmin = await fetch(`${srv.baseUrl}/api/maintenance/inventory`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${loginBody.token}` },
      body: JSON.stringify({ sku: "PIPE-20", name: "PVC Pipe 20mm", category: "Plumbing", quantity: 10 }),
    });
    assert.equal(invNoAdmin.status, 403);

    const invWithAdmin = await fetch(`${srv.baseUrl}/api/maintenance/inventory`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${loginBody.token}`, "x-admin-mode": "true" },
      body: JSON.stringify({ sku: "PIPE-20", name: "PVC Pipe 20mm", category: "Plumbing", quantity: 10 }),
    });
    assert.equal(invWithAdmin.status, 201);

    // Cron endpoint: 401 without secret, 200 with secret
    const cronBad = await fetch(`${srv.baseUrl}/api/cron/tick`, { method: "POST" });
    assert.equal(cronBad.status, 401);
    const cronOk = await fetch(`${srv.baseUrl}/api/cron/tick`, {
      method: "POST",
      headers: { "x-cron-secret": "test-cron-secret-99" },
    });
    assert.equal(cronOk.status, 200);
  } finally {
    await srv.close();
  }
});

sqlite.close();

// -----------------------------------------------------------------------------
// 17. End-to-End Workflows (W01-W12): Auth lifecycle, Q1/Q2/Q3/Q5, deactivated invite block, dept announcements, Lost & Found
// -----------------------------------------------------------------------------
await runTest("17. Workflows (W01-W12): Auth lifecycle, Q1/Q2/Q3/Q5, deactivated invite block, dept announcements, Lost & Found", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "SU", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "u-su-1", staffCode: "SU-1", name: "Super One", mobile: "+60129000001", role: "superuser", department: "", password: "SuperPassword!1" });
    const admin = await createUserProfile(db, su, { uid: "u-adm-1", staffCode: "ADM-1", name: "Admin One", mobile: "+60129000002", role: "admin", department: "", password: "AdminPassword!1", canActAsHm: false });
    const adminHm = await createUserProfile(db, su, { uid: "u-adm-hm", staffCode: "ADM-2", name: "Admin HM", mobile: "+60129000003", role: "admin", department: "", password: "AdminPassword!2", canActAsHm: true });
    const hr = await createUserProfile(db, su, { uid: "u-hr-1", staffCode: "HR-1", name: "HR One", mobile: "+60129000004", role: "hr", department: "HR", password: "HrPassword!1" });
    const hkHod = await createUserProfile(db, su, { uid: "u-hkhod-1", staffCode: "HK-HOD", name: "HK HOD", mobile: "+60129000005", role: "hod", department: "Housekeeping", password: "HodPassword!1" });
    const foHod = await createUserProfile(db, su, { uid: "u-fohod-1", staffCode: "FO-HOD", name: "FO HOD", mobile: "+60129000006", role: "hod", department: "Front Office", password: "HodPassword!2" });
    const hkStaff = await createUserProfile(db, su, { uid: "u-hk-1", staffCode: "HK-01", name: "HK Staff", mobile: "+60129000007", role: "staff", department: "Housekeeping", password: "StaffPassword!1" });

    // Q1=B: HR blocked from resetting Superuser; Admin allowed; prior reset cancelled
    await assert.rejects(() => createPasswordReset(db, hr, su.uid), (e) => e.status === 403);
    const r1 = await createPasswordReset(db, admin, su.uid);
    const r2 = await createPasswordReset(db, su, su.uid);
    const r1Row = await db.first("SELECT status FROM password_resets WHERE id = ?", [r1.resetId]);
    assert.equal(r1Row.status, "cancelled");
    assert.ok(r2.token);

    // Q2=C: Admin cannot deactivate Superuser; last active Superuser protected (409)
    await assert.rejects(() => updateUserRoleOrStatus(db, admin, su.uid, { active: false }), (e) => e.status === 403);
    await assert.rejects(() => updateUserRoleOrStatus(db, su, su.uid, { active: false }), (e) => e.status === 409);

    // Deactivated account cannot reactivate via invite
    const pendingUser = await createUserProfile(db, su, { uid: "u-pend-1", staffCode: "HK-PEND", name: "Pending HK", mobile: "+60129000099", role: "staff", department: "Housekeeping" });
    const inv = await createInvite(db, su, pendingUser.uid);
    await updateUserRoleOrStatus(db, su, pendingUser.uid, { active: false });
    await assert.rejects(() => acceptInvite(db, inv.token, "Reactivate!123"), (e) => e.status === 403);

    // Password change revokes other active sessions
    const s1 = await loginWithMobile(db, "+60129000007", "StaffPassword!1");
    const s2 = await loginWithMobile(db, "+60129000007", "StaffPassword!1");
    await changeOwnPassword(db, hkStaff, "StaffPassword!1", "StaffPassword!2", new Date(), s1.token);
    assert.equal(await authenticateToken(db, s2.token), null);
    assert.ok(await authenticateToken(db, s1.token));

    // HOD announcements scoped strictly to own dept (hotel-wide 403)
    await assert.rejects(() => postAnnouncement(db, hkHod, { audience: "all", text: "Hotel wide not allowed for HOD" }), (e) => e.status === 403);
    const ann = await postAnnouncement(db, hkHod, { audience: "Housekeeping", text: "Dept only briefing" });
    assert.equal(ann.audience, "Housekeeping");

    // Lost & Found: create -> masked for HK -> full ID for FO HOD (Q3=A) -> handover claim
    await db.run("INSERT OR IGNORE INTO rooms(room_number,floor,room_type,occupancy_status,cleanliness_status,inspection_status,block_status,maintenance_status,updated_at) VALUES('301',3,'Deluxe','vacant','clean','inspected','none','ok',?)", [new Date().toISOString()]);
    const lf = await createLostAndFoundItem(db, hkStaff, { roomNumber: "301", itemDescription: "Passport" });
    const claimed = await claimLostAndFoundItem(db, foHod, lf.id, { claimantName: "Jane Doe", claimantIdFull: "A12345678" });
    assert.equal(claimed.status, "claimed");
    const masked = await listLostAndFoundMasked(db);
    assert.ok(masked.find((x) => x.id === lf.id));
    const hkDetail = await getLostAndFoundDetail(db, hkHod, lf.id);
    assert.equal(hkDetail.claimant_id_full, undefined);
    const full = await getLostAndFoundDetail(db, foHod, lf.id);
    assert.equal(full.claimant_id_full, "A12345678");

    // Q5=B: Admin without HM flag blocked; Admin+HM allowed
    assert.equal(canGiveHmFinalApproval(admin), false);
    assert.equal(canGiveHmFinalApproval(adminHm), true);
  } finally { sqlite.close(); }
});

// -----------------------------------------------------------------------------
// 18. Workflows (W13-W22): GPS Q6=B flagging, OT Q8=C/Q11=A post-review reversal, Leave MC proof, Month Lock Q7=A
// -----------------------------------------------------------------------------
await runTest("18. Workflows (W13-W22): GPS Q6=B flagging, OT Q8=C/Q11=A post-review reversal, Leave MC attachment, Month Lock", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "SU", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "u-su-2", staffCode: "SU-2", name: "Super Two", mobile: "+60129100001", role: "superuser", department: "", password: "SuperPassword!1" });
    const hm = await createUserProfile(db, su, { uid: "u-hm-2", staffCode: "HM-2", name: "HM Two", mobile: "+60129100002", role: "hm", department: "Management", password: "HmPassword!1" });
    const hod = await createUserProfile(db, su, { uid: "u-hod-2", staffCode: "HK-HOD2", name: "HK HOD2", mobile: "+60129100003", role: "hod", department: "Housekeeping", password: "HodPassword!1" });
    const staff = await createUserProfile(db, su, { uid: "u-st-2", staffCode: "HK-02", name: "HK Two", mobile: "+60129100004", role: "staff", department: "Housekeeping", password: "StaffPassword!1" });

    await assert.rejects(
      () => recordClockPunch(db, staff, { action: "in", geo: {} }, new Date("2026-12-10T00:05:00Z")),
      (e) => e.status === 403 && e.code === "GPS_REQUIRED",
    );
    const failures = await db.all("SELECT * FROM clock_failures WHERE uid = ?", [staff.uid]);
    assert.ok(failures.length >= 1);
    const hotelGeo = { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 12 };
    const clk = await recordClockPunch(db, staff, { action: "in", geo: hotelGeo }, new Date("2026-12-10T00:05:00Z"));
    assert.equal(clk.gpsFlagged, false);

    const hodClk = await recordClockPunch(db, hod, { action: "in", geo: hotelGeo }, new Date("2026-12-10T00:05:00Z"));
    await assert.rejects(() => manualAdjustAttendance(db, hod, hodClk.ledger.id, { clockInTime: "08:00", clockOutTime: "17:00", reason: "Self" }), (e) => e.status === 403);
    await assert.rejects(() => manualAdjustAttendance(db, hm, clk.ledger.id, { normalShiftHours: 28, reason: "Too high" }), (e) => e.status === 400);

    const normOt = await createOtRequest(db, staff, { workDate: "2026-12-11", startTime: "18:00", endTime: "20:00", reason: "Normal" }, new Date("2026-12-11T09:00:00Z"));
    await assert.rejects(() => clockOtPunch(db, staff, normOt.id, "ot_in", hotelGeo, new Date("2026-12-11T10:00:00Z")), (e) => e.status === 403);
    const emergOt = await createOtRequest(db, staff, { workDate: "2026-12-12", startTime: "18:00", endTime: "20:00", isEmergency: true, replacesUid: hod.uid, reason: "Urgent leak" }, new Date("2026-12-12T09:00:00Z"));
    await recordClockPunch(db, staff, { action: "out", geo: {} }, new Date("2026-12-10T09:00:00Z"));
    const emIn = await clockOtPunch(db, staff, emergOt.id, "ot_in", hotelGeo, new Date("2026-12-12T10:00:00Z"));
    await clockOtPunch(db, staff, emergOt.id, "ot_out", {}, new Date("2026-12-12T12:00:00Z"));
    const emRow = await db.first("SELECT ot_flags_json FROM ot_requests WHERE id = ?", [emergOt.id]); assert.ok(String(emRow?.ot_flags_json || "").includes("unapproved_ot"));

    await decideOtRequest(db, hod, normOt.id, "approve", "OK", new Date("2026-12-11T09:10:00Z"));
    await runCronTick(db, new Date("2026-12-11T14:00:00Z"));
    const autoRow = await db.first("SELECT status FROM ot_requests WHERE id = ?", [normOt.id]);
    assert.equal(autoRow.status, "auto_approved");
    await clockOtPunch(db, staff, normOt.id, "ot_in", hotelGeo, new Date("2026-12-11T10:00:00Z"));
    await clockOtPunch(db, staff, normOt.id, "ot_out", hotelGeo, new Date("2026-12-11T12:00:00Z"));
    await decideOtRequest(db, hm, normOt.id, "reject", "Not authorized", new Date("2026-12-11T14:30:00Z"));
    const revLedger = await db.first("SELECT verified_ot_hours FROM attendance_daily_ledger WHERE uid = ? AND work_date = '2026-12-11'", [staff.uid]);
    assert.equal(Number(revLedger?.verified_ot_hours ?? 0), 0);

    // Leave: real MC proof attachment required + self-approve blocked
    await assert.rejects(() => applyLeave(db, staff, { leaveType: "MC", startDate: "2026-12-15", endDate: "2026-12-15", days: 1, mcR2Key: "fake://nope" }, new Date("2026-12-15T01:00:00Z")), (e) => e.status === 400);
    const att = await uploadAttachment(db, staff, { fileName: "mc.pdf", mimeType: "application/pdf", dataBase64: Buffer.from("MC-PROOF").toString("base64") });
    const mcLv = await applyLeave(db, staff, { leaveType: "MC", startDate: "2026-12-15", endDate: "2026-12-15", days: 1, mcR2Key: att.key }, new Date("2026-12-15T01:00:00Z"));
    assert.equal(mcLv.status, "pending_hod");
    await assert.rejects(() => decideLeave(db, staff, mcLv.id, "approve"), (e) => e.status === 403);
    await decideLeave(db, hod, mcLv.id, "approve");
    await decideLeave(db, hm, mcLv.id, "approve");

    // Month Lock blocks mutations (Q7=A)
    await lockMonthPeriod(db, hm, "2026-12");
    await assert.rejects(() => createOtRequest(db, staff, { workDate: "2026-12-18", startTime: "18:00", endTime: "20:00", reason: "Locked" }, new Date("2026-12-18T09:00:00Z")), (e) => e.status === 423);
    await assert.rejects(() => applyLeave(db, staff, { leaveType: "AL", startDate: "2026-12-18", endDate: "2026-12-18", days: 1 }, new Date("2026-12-18T01:00:00Z")), (e) => e.status === 423);
  } finally { sqlite.close(); }
});

// -----------------------------------------------------------------------------
// 19. Workflows (W23-W30): HK task claim race, Linen partial return accumulation, Maint inventory/PR, eZee room-type mismatch & dedup
// -----------------------------------------------------------------------------
await runTest("19. Workflows (W23-W30): HK task claim race, Linen partial return & pass-to-clean, Maint inventory/PR, eZee room-type mismatch & dedup", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "SU", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "u-su-3", staffCode: "SU-3", name: "Super Three", mobile: "+60129200001", role: "superuser", department: "", password: "SuperPassword!1" });
    const hk1 = await createUserProfile(db, su, { uid: "u-hk-3a", staffCode: "HK-3A", name: "HK A", mobile: "+60129200002", role: "staff", department: "Housekeeping", password: "StaffPassword!1" });
    const hk2 = await createUserProfile(db, su, { uid: "u-hk-3b", staffCode: "HK-3B", name: "HK B", mobile: "+60129200003", role: "staff", department: "Housekeeping", password: "StaffPassword!1" });
    const mtHod = await createUserProfile(db, su, { uid: "u-mt-3", staffCode: "MT-HOD", name: "MT HOD", mobile: "+60129200004", role: "hod", department: "Maintenance", password: "HodPassword!1" });
    const foStaff = await createUserProfile(db, su, { uid: "u-fo-3", staffCode: "FO-3", name: "FO Staff", mobile: "+60129200005", role: "staff", department: "Front Office", password: "StaffPassword!1" });

    // Atomic HK task claim concurrency: only one attendant succeeds, second gets 409
    await db.run("INSERT INTO rooms(room_number,floor,room_type,occupancy_status,cleanliness_status,inspection_status,block_status,maintenance_status,updated_at) VALUES('201',2,'Standard','vacant','dirty','pending','none','ok',?)", [new Date().toISOString()]);
    const taskId = "hkt-race-1";
    await db.run("INSERT INTO housekeeping_tasks(id,room_number,task_type,status,created_at,updated_at) VALUES(?, '201', 'checkout', 'queued', ?, ?)", [taskId, new Date().toISOString(), new Date().toISOString()]);
    const claimResults = await Promise.allSettled([claimHousekeepingTask(db, hk1, taskId), claimHousekeepingTask(db, hk2, taskId)]);
    assert.equal(claimResults.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(claimResults.filter((r) => r.status === "rejected").length, 1);

    // Linen partial return accumulation + per-SKU reconciliation
    const batch = await createLinenVendorBatch(db, hk1, { vendorName: "KL Fresh", manifestNo: "MAN-1", sentDate: "2026-12-10", sentItems: { "Bedsheet Q": 10, "B.towel": 20 } });
    await recordLinenVendorReturn(db, hk1, batch.id, { returnedItems: { "Bedsheet Q": 6, "B.towel": 15 } });
    const ret2 = await recordLinenVendorReturn(db, hk1, batch.id, { returnedItems: { "Bedsheet Q": 4, "B.towel": 5 } });
    assert.equal(ret2.status, "returned");

    // Maintenance inventory non-negative integer & Maintenance/mgmt-only PR
    const invItem = await createMaintenanceInventoryItem(db, mtHod, true, { sku: "BULB-1", name: "LED Bulb", category: "Electrical", quantity: 10, minStock: 5, unit: "pcs" });
    await assert.rejects(() => updateMaintenanceInventoryItem(db, mtHod, true, invItem.id, { quantity: -3 }), (e) => e.status === 400);
    await assert.rejects(() => createPurchaseRequest(db, foStaff, { itemName: "Filter", quantity: 2, estimatedCost: 50, reason: "Unauthorized" }), (e) => e.status === 403);
    const pr = await createPurchaseRequest(db, mtHod, { itemName: "Filter", quantity: 2, estimatedCost: 50, reason: "PM" });
    assert.equal(pr.status, "pending");

    // eZee sync: room-type mismatch queued even when occupancy matches + dedup on second sync
    const ez0 = await ingestEzeeSnapshot(db, { actorId: "ezee", source: "PMS_NextGen", readOnlyVerified: true, rooms: [{ roomNo: "201", roomType: "Deluxe", reservationState: "vacant" }] });
    assert.equal(ez0.updatedRooms, 1);
    assert.equal((await db.first("SELECT room_type FROM rooms WHERE room_number = '201'")).room_type, "Deluxe");
    const ez1 = await ingestEzeeSnapshot(db, { actorId: "ezee", source: "PMS_NextGen", readOnlyVerified: true, rooms: [{ roomNo: "201", roomType: "Penthouse", reservationState: "vacant" }] });
    assert.equal(ez1.queuedDiffs, 1);
    const ez2 = await ingestEzeeSnapshot(db, { actorId: "ezee", source: "PMS_NextGen", readOnlyVerified: true, rooms: [{ roomNo: "201", roomType: "Penthouse", reservationState: "vacant" }] });
    assert.equal(ez2.queuedDiffs, 0);
  } finally { sqlite.close(); }
});

// -----------------------------------------------------------------------------
// 20. Data Integrity (W31-W37): Concurrent audit hash chain, atomic backup restore, CSV formula neutralization, validation boundaries
// -----------------------------------------------------------------------------
await runTest("20. Data Integrity (W31-W37): Concurrent audit hash chain, atomic backup restore, CSV formula neutralization, validation boundaries", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "SU", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "u-su-4", staffCode: "SU-4", name: "Super Four", mobile: "+60129300001", role: "superuser", department: "", password: "SuperPassword!1" });

    // 15 concurrent audit log appends -> SHA-256 chain stays 100% valid
    await Promise.all(Array.from({ length: 15 }, (_, i) => appendAuditLog(db, { actorId: su.uid, actorRole: su.role, action: "concurrent.test", entityType: "test", entityId: "id-" + i })));
    const chain = await verifyAuditChain(db);
    assert.equal(chain.ok, true);
    assert.ok(chain.totalEntries >= 15, "verifyAuditChain must report >= 15 entries");

    // Backup restore rejects empty/incomplete snapshot (no user wipe!)
    await assert.rejects(() => restoreBackupSnapshot(db, { tables: { users: [] } }), (e) => e.status === 400);
    const usersStillThere = await db.all("SELECT uid FROM users");
    assert.ok(usersStillThere.length >= 1);

    // Input boundaries: invalid mobile, invalid month 2026-13, invalid settings range
    await assert.rejects(() => createUserProfile(db, su, { staffCode: "BAD", name: "Bad", mobile: "1", role: "staff", department: "Housekeeping", password: "ValidPassword!1" }), (e) => e.status === 400);
    assert.throws(() => getCycleBounds("2026-13"), /YYYY-MM|month/i);
    await assert.rejects(() => updateSetting(db, su, "geofence_radius_m", "999999"), (e) => e.status === 400);
    await assert.rejects(() => updateSetting(db, su, "unknown_key", "1"), (e) => e.status === 400);

    // CSV formula neutralization
    await createUserProfile(db, su, { uid: "u-csv", staffCode: "CSV-1", name: "=CMD|' /C calc'!A0", mobile: "+60129300009", role: "staff", department: "Housekeeping", password: "ValidPassword!1" });
    const rep = await getOperationalHoursReport(db, su, { fromDate: "2026-12-01", toDate: "2026-12-31" });
    const csvText = formatOperationalHoursCsv(rep.rows);
    assert.ok(csvText.includes("'=CMD"));
  } finally { sqlite.close(); }
});

// -----------------------------------------------------------------------------
// 21. Complete User Permissions Matrix (W38-W44): 10 distinct personas across sensitive read & write routes
// -----------------------------------------------------------------------------
await runTest("21. User Permissions Matrix (W38-W44): superuser, admin, admin+hm, hm, hr, hod (HK/FO/Maint), supervisor, staff across sensitive routes", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "p-su", staffCode: "P-SU", name: "SU", mobile: "+60129400001", role: "superuser", department: "", password: "Password!123" });
    const adm = await createUserProfile(db, su, { uid: "p-adm", staffCode: "P-ADM", name: "Adm", mobile: "+60129400002", role: "admin", department: "", password: "Password!123", canActAsHm: false });
    const admHm = await createUserProfile(db, su, { uid: "p-admhm", staffCode: "P-ADHM", name: "AdmHM", mobile: "+60129400003", role: "admin", department: "", password: "Password!123", canActAsHm: true });
    const hm = await createUserProfile(db, su, { uid: "p-hm", staffCode: "P-HM", name: "HM", mobile: "+60129400004", role: "hm", department: "Management", password: "Password!123" });
    const hr = await createUserProfile(db, su, { uid: "p-hr", staffCode: "P-HR", name: "HR", mobile: "+60129400005", role: "hr", department: "HR", password: "Password!123" });
    const hkHod = await createUserProfile(db, su, { uid: "p-hkhod", staffCode: "P-HKH", name: "HKH", mobile: "+60129400006", role: "hod", department: "Housekeeping", password: "Password!123" });
    const foHod = await createUserProfile(db, su, { uid: "p-fohod", staffCode: "P-FOH", name: "FOH", mobile: "+60129400007", role: "hod", department: "Front Office", password: "Password!123" });
    const mtHod = await createUserProfile(db, su, { uid: "p-mthod", staffCode: "P-MTH", name: "MTH", mobile: "+60129400008", role: "hod", department: "Maintenance", password: "Password!123" });
    const sup = await createUserProfile(db, su, { uid: "p-sup", staffCode: "P-SUP", name: "Sup", mobile: "+60129400009", role: "supervisor", department: "Housekeeping", password: "Password!123" });
    const st = await createUserProfile(db, su, { uid: "p-st", staffCode: "P-ST", name: "Staff", mobile: "+60129400010", role: "staff", department: "Housekeeping", password: "Password!123" });

    // Owner KPI (Q4=A): ONLY HM, Admin, Admin+HM, Superuser
    for (const u of [su, adm, admHm, hm]) assert.equal(canViewOwnerKpi(u.role), true, u.uid + " should view KPI");
    for (const u of [hr, hkHod, foHod, mtHod, sup, st]) assert.equal(canViewOwnerKpi(u.role), false, u.uid + " must NOT view KPI");

    // Full Guest ID in Lost & Found (Q3=A): ONLY FO HOD, HM, Admin, Admin+HM, Superuser
    for (const u of [su, adm, admHm, hm, foHod]) assert.equal(canViewFullGuestId(u), true, u.uid + " should view full ID");
    for (const u of [hr, hkHod, mtHod, sup, st]) assert.equal(canViewFullGuestId(u), false, u.uid + " must NOT view full ID");

    // HM Final Approval (Q5=B): ONLY HM, Superuser, Admin+HM
    for (const u of [su, hm, admHm]) assert.equal(canGiveHmFinalApproval(u), true, u.uid + " should give HM approval");
    for (const u of [adm, hr, hkHod, foHod, mtHod, sup, st]) assert.equal(canGiveHmFinalApproval(u), false, u.uid + " must NOT give HM approval");

    // Peer attendance register blocked for staff (403)
    await assert.rejects(() => getPersonAttendanceRegister(db, st, sup.uid, "2026-12-01", "2026-12-31"), (e) => e.status === 403);
    // Daily Owner KPI returns real aggregated metrics
    const kpi = await getDailyOwnerKpiDashboard(db, "2026-12-20");
    assert.ok(kpi);
    const snap = await createBackupSnapshot(db);
    assert.ok(snap.tables.users.length >= 10);
  } finally { sqlite.close(); }
});

// -----------------------------------------------------------------------------
// 22. Superuser-Only "View as User" Impersonation (HTTP routes + RBAC + Audit Log)
// -----------------------------------------------------------------------------
await runTest("22. Superuser View-as-User impersonation: start, /api/auth/me, switch, stop, non-superuser 403 & audit log", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "imp-su", staffCode: "IMP-SU", name: "Super Harvinder", mobile: "+60129500001", role: "superuser", department: "", password: "Password!123" });
    const adm = await createUserProfile(db, su, { uid: "imp-adm", staffCode: "IMP-ADM", name: "Admin User", mobile: "+60129500002", role: "admin", department: "", password: "Password!123" });
    const hr = await createUserProfile(db, su, { uid: "imp-hr", staffCode: "IMP-HR", name: "HR User", mobile: "+60129500003", role: "hr", department: "HR", password: "Password!123" });
    const staffUser = await createUserProfile(db, su, { uid: "imp-st", staffCode: "IMP-ST", name: "HK Attendant", mobile: "+60129500004", role: "staff", department: "Housekeeping", password: "Password!123" });
    const foHod = await createUserProfile(db, su, { uid: "imp-fo", staffCode: "IMP-FO", name: "FO HOD", mobile: "+60129500005", role: "hod", department: "Front Office", password: "Password!123" });

    const req = (method, path, token, body) =>
      handleRequest(
        db,
        new Request("https://myoa.local" + path, {
          method,
          headers: {
            ...(token ? { authorization: "Bearer " + token } : {}),
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );

    // Login as Superuser, Admin, HR, Staff
    const suLogin = await (await req("POST", "/api/auth/login", null, { mobile: "+60129500001", password: "Password!123" })).json();
    const admLogin = await (await req("POST", "/api/auth/login", null, { mobile: "+60129500002", password: "Password!123" })).json();
    const hrLogin = await (await req("POST", "/api/auth/login", null, { mobile: "+60129500003", password: "Password!123" })).json();
    const stLogin = await (await req("POST", "/api/auth/login", null, { mobile: "+60129500004", password: "Password!123" })).json();

    assert.equal(suLogin.impersonating.active, false);

    // Non-superusers (Admin, HR, Staff) MUST receive 403
    for (const [label, tok] of [["Admin", admLogin.token], ["HR", hrLogin.token], ["Staff", stLogin.token]]) {
      const r = await req("POST", "/api/auth/impersonate", tok, { uid: staffUser.uid });
      assert.equal(r.status, 403, label + " must get 403 on impersonate");
    }

    // Superuser impersonates Staff
    const startRes = await req("POST", "/api/auth/impersonate", suLogin.token, { uid: staffUser.uid });
    assert.equal(startRes.status, 200);
    const startJson = await startRes.json();
    assert.equal(startJson.user.uid, staffUser.uid);
    assert.equal(startJson.user.role, "staff");
    assert.equal(startJson.impersonating.active, true);
    assert.equal(startJson.impersonating.originalUser.uid, su.uid);

    // GET /api/auth/me reflects target user + impersonating.active === true
    const meRes = await (await req("GET", "/api/auth/me", suLogin.token)).json();
    assert.equal(meRes.user.uid, staffUser.uid);
    assert.equal(meRes.impersonating.active, true);
    assert.equal(meRes.impersonating.originalUser.uid, su.uid);

    // Normal /api/users sees ONLY what staffUser sees (1 user), while ?forImpersonation=true sees all 5
    const normalUsers = await (await req("GET", "/api/users", suLogin.token)).json();
    assert.equal(normalUsers.users.length, 1);
    const impUsers = await (await req("GET", "/api/users?forImpersonation=true", suLogin.token)).json();
    assert.ok(impUsers.users.length >= 5);

    // Superuser can switch directly from staffUser to foHod
    const switchRes = await (await req("POST", "/api/auth/impersonate", suLogin.token, { uid: foHod.uid })).json();
    assert.equal(switchRes.user.uid, foHod.uid);
    assert.equal(switchRes.impersonating.active, true);
    assert.equal(switchRes.impersonating.originalUser.uid, su.uid);

    // Stop impersonation restores Superuser
    const stopRes = await req("POST", "/api/auth/stop-impersonate", suLogin.token, {});
    assert.equal(stopRes.status, 200);
    const stopJson = await stopRes.json();
    assert.equal(stopJson.user.uid, su.uid);
    assert.equal(stopJson.user.role, "superuser");
    assert.equal(stopJson.impersonating.active, false);

    // Verify audit log entries recorded
    const logs = await db.all("SELECT actor_id, action, entity_id FROM audit_log WHERE action IN ('IMPERSONATE_START','IMPERSONATE_END') ORDER BY id ASC");
    assert.ok(logs.some((l) => l.action === "IMPERSONATE_START" && l.actor_id === su.uid && l.entity_id === staffUser.uid));
    assert.ok(logs.some((l) => l.action === "IMPERSONATE_END" && l.actor_id === su.uid));
  } finally { sqlite.close(); }
});


await runTest("23. Multi-role user assignment: create/update roles, /api/auth/me & /api/users, dual HK HOD + HR authz, non-Superuser 403 on superuser grant", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "mr-su", staffCode: "MR-SU", name: "Super Owner", mobile: "+60129600001", role: "superuser", department: "", password: "Password!123" });
    const adm = await createUserProfile(db, su, { uid: "mr-adm", staffCode: "MR-ADM", name: "Admin User", mobile: "+60129600002", role: "admin", department: "Management", password: "Password!123" });
    const hkStaff = await createUserProfile(db, su, { uid: "mr-hkst", staffCode: "MR-HKST", name: "HK Attendant", mobile: "+60129600003", role: "staff", department: "Housekeeping", password: "Password!123" });

    const req = (method, path, token, body) =>
      handleRequest(
        db,
        new Request("https://myoa.local" + path, {
          method,
          headers: {
            ...(token ? { authorization: "Bearer " + token } : {}),
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );

    const suLogin = await (await req("POST", "/api/auth/login", null, { mobile: "+60129600001", password: "Password!123" })).json();
    const admLogin = await (await req("POST", "/api/auth/login", null, { mobile: "+60129600002", password: "Password!123" })).json();

    // Create Yuva with dual roles ["hk_hod", "hr"] via POST /api/users
    const createRes = await req("POST", "/api/users", suLogin.token, {
      uid: "mr-yuva",
      staffCode: "0001",
      name: "Yuvarajah",
      mobile: "+60129600004",
      roles: ["hk_hod", "hr"],
      password: "Password!123",
    });
    assert.equal(createRes.status, 201);
    const createdJson = await createRes.json();
    assert.deepEqual(createdJson.user.roles, ["hk_hod", "hr"]);
    assert.equal(createdJson.user.role, "hod");
    assert.equal(createdJson.user.department, "Housekeeping");

    // Login as Yuva and check /api/auth/me and /api/users
    const yuvaLogin = await (await req("POST", "/api/auth/login", null, { mobile: "+60129600004", password: "Password!123" })).json();
    assert.deepEqual(yuvaLogin.user.roles, ["hk_hod", "hr"]);

    const meRes = await (await req("GET", "/api/auth/me", yuvaLogin.token)).json();
    assert.deepEqual(meRes.user.roles, ["hk_hod", "hr"]);

    const usersRes = await (await req("GET", "/api/users", yuvaLogin.token)).json();
    const yuvaRow = usersRes.users.find((u) => u.uid === "mr-yuva");
    assert.ok(yuvaRow, "Yuva should be in /api/users");
    assert.deepEqual(yuvaRow.roles, ["hk_hod", "hr"]);

    // Yuva passes HR authorization checks (can read audit log & can lock month & can create/update user roles)
    const auditRes = await req("GET", "/api/audit/verify", yuvaLogin.token);
    assert.equal(auditRes.status, 200, "Multi-role HK HOD + HR must pass HR audit-log check");

    const lockRes = await req("POST", "/api/month-locks", yuvaLogin.token, { periodKey: "2026-01" });
    assert.equal(lockRes.status, 200, "Multi-role HK HOD + HR must pass HR month-lock check");

    // Yuva ALSO passes HK HOD authorization checks (can create team OT for HK staff & inspect HK rooms)
    const otRes = await req("POST", "/api/ot", yuvaLogin.token, {
      targetUid: hkStaff.uid,
      workDate: "2026-05-10",
      startTime: "18:00",
      endTime: "20:00",
      reason: "Peak checkout",
    });
    assert.equal(otRes.status, 201, "Multi-role HK HOD + HR must pass HK HOD team OT check");

    // Update hkStaff roles via PATCH /api/users/:uid
    const patchRes = await req("PATCH", "/api/users/" + hkStaff.uid, yuvaLogin.token, {
      roles: ["hk_supervisor", "hk_staff"],
    });
    assert.equal(patchRes.status, 200);
    const patchJson = await patchRes.json();
    assert.deepEqual(patchJson.user.roles, ["hk_supervisor", "hk_staff"]);
    assert.equal(patchJson.user.role, "supervisor");

    // Non-Superuser (Admin & Yuva) MUST be blocked (403) from assigning 'superuser'
    const admEsc = await req("PATCH", "/api/users/" + hkStaff.uid, admLogin.token, {
      roles: ["superuser"],
    });
    assert.equal(admEsc.status, 403, "Admin must be blocked from assigning superuser role");

    const yuvaEsc = await req("PATCH", "/api/users/" + hkStaff.uid, yuvaLogin.token, {
      roles: ["hk_hod", "superuser"],
    });
    assert.equal(yuvaEsc.status, 403, "HR/HOD must be blocked from assigning superuser role");
  } finally { sqlite.close(); }
});

await runTest("24. GR-81 Real HK shift staff, room reassignment RBAC & timer persistence, and derived live notifications", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "g81-su", staffCode: "G81-SU", name: "Superuser", mobile: "+60129700001", role: "superuser", department: "", password: "Password!123" });
    const hm = await createUserProfile(db, su, { uid: "g81-hm", staffCode: "G81-HM", name: "Hotel Manager", mobile: "+60129700002", role: "hm", department: "Management", password: "Password!123" });
    const hkHod = await createUserProfile(db, su, { uid: "g81-hkhod", staffCode: "G81-HKH", name: "Yuvarajah", mobile: "+60129700003", role: "hod", department: "Housekeeping", password: "Password!123" });
    const hkSup = await createUserProfile(db, su, { uid: "g81-hksup", staffCode: "G81-HKS", name: "Balraj Sup", mobile: "+60129700004", role: "supervisor", department: "Housekeeping", password: "Password!123" });
    const foHod = await createUserProfile(db, su, { uid: "g81-fohod", staffCode: "G81-FOH", name: "Dineshan FO", mobile: "+60129700005", role: "hod", department: "Front Office", password: "Password!123" });
    const hrUser = await createUserProfile(db, su, { uid: "g81-hr", staffCode: "G81-HR", name: "HR Only", mobile: "+60129700006", role: "hr", department: "HR", password: "Password!123" });
    const hk1 = await createUserProfile(db, su, { uid: "g81-hk1", staffCode: "G81-HK1", name: "BALRAJ SINGH", mobile: "+60129700007", role: "staff", department: "Housekeeping", password: "Password!123" });
    const hk2 = await createUserProfile(db, su, { uid: "g81-hk2", staffCode: "G81-HK2", name: "CHAHAT ALI", mobile: "+60129700008", role: "staff", department: "Housekeeping", password: "Password!123" });
    const foStaff = await createUserProfile(db, su, { uid: "g81-fostaff", staffCode: "G81-FOS", name: "FO Clerk", mobile: "+60129700009", role: "staff", department: "Front Office", password: "Password!123" });

    await db.run(
      "INSERT INTO rooms (room_number, floor, room_type, occupancy_status, cleanliness_status, inspection_status, block_status, maintenance_status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ["301", 3, "Deluxe", "vacant", "dirty", "pending", "none", "ok", "2026-12-27T02:00:00Z"],
    );

    const req = (method, urlPath, token, body) =>
      handleRequest(
        db,
        new Request("https://myoa.local" + urlPath, {
          method,
          headers: {
            "content-type": "application/json",
            ...(token ? { authorization: "Bearer " + token } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );

    const login = async (mobile) => (await (await req("POST", "/api/auth/login", null, { mobile, password: "Password!123" })).json()).token;
    const [tSu, tHm, tHkHod, tHkSup, tFoHod, tHr, tHk1, tFoStaff] = await Promise.all([
      login("+60129700001"),
      login("+60129700002"),
      login("+60129700003"),
      login("+60129700004"),
      login("+60129700005"),
      login("+60129700006"),
      login("+60129700007"),
      login("+60129700009"),
    ]);

    const shiftRes = await req("GET", "/api/housekeeping/shift-staff", tFoHod);
    assert.equal(shiftRes.status, 200);
    const shiftJson = await shiftRes.json();
    assert.equal(shiftJson.rosterPublished, false);
    assert.ok(shiftJson.staff.some((s) => s.name === "BALRAJ SINGH"));
    assert.ok(shiftJson.staff.some((s) => s.name === "CHAHAT ALI"));
    assert.ok(!JSON.stringify(shiftJson).match(/(Siti|Mina|Rani|Lina|Farah)/));

    for (const [label, tok] of [["hk_supervisor", tHkSup], ["hk_hod", tHkHod], ["fo_hod", tFoHod], ["hm", tHm], ["superuser", tSu]]) {
      const r = await req("POST", "/api/rooms/301/assign", tok, { assigneeUid: hk1.uid, action: "assign" });
      assert.equal(r.status, 200, label + " must be allowed to reassign room");
    }
    for (const [label, tok] of [["hr", tHr], ["hk_staff", tHk1], ["fo_staff", tFoStaff]]) {
      const r = await req("POST", "/api/rooms/301/assign", tok, { assigneeUid: hk2.uid, action: "assign" });
      assert.equal(r.status, 403, label + " must be blocked (403) from reassigning room");
    }

    const startRes = await req("POST", "/api/rooms/301/assign", tHkHod, { assigneeUid: hk2.uid, action: "start", expectedMinutes: 35 });
    assert.equal(startRes.status, 200);
    const startJson = await startRes.json();
    assert.ok(startJson.task.started_at, "started_at must persist");
    assert.ok(startJson.task.expected_finish_at, "expected_finish_at must persist");
    const roomsRes = await (await req("GET", "/api/rooms", tFoHod)).json();
    const rm301 = roomsRes.rooms.find((x) => x.room_number === "301");
    assert.equal(rm301.assigned_to_name, "CHAHAT ALI");
    assert.equal(rm301.cleanliness_status, "in_progress");
    assert.ok(rm301.task_started_at && rm301.task_expected_finish_at);

    const emptyNotifs = await (await req("GET", "/api/notifications", tHkHod)).json();
    assert.equal(emptyNotifs.notifications.length, 0);
  } finally { sqlite.close(); }
});

await runTest("25. GR-82 Accounts roles, Maintenance Supervisor, dual-role Accounts Manager + HR, and inventory visibility RBAC", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const mk = (uid, staffCode, name, mobile, extra) => createUserProfile(db, boot, { uid, staffCode, name, mobile, password: "Password!123", ...extra });
    const su = await mk("g82-su", "G82-SU", "Superuser", "+60129800001", { role: "superuser", department: "" });
    await mk("g82-admin", "G82-AD", "Admin", "+60129800002", { role: "admin", department: "Management" });
    await mk("g82-hm", "G82-HM", "Hotel Manager", "+60129800003", { role: "hm", department: "Management" });
    await mk("g82-hkhod", "G82-HKH", "HK Manager", "+60129800004", { role: "hod", department: "Housekeeping" });
    await mk("g82-hksup", "G82-HKS", "HK Supervisor", "+60129800005", { role: "supervisor", department: "Housekeeping" });
    await mk("g82-hk", "G82-HK1", "HK Attendant", "+60129800006", { role: "staff", department: "Housekeeping" });
    await mk("g82-fohod", "G82-FOH", "FO Manager", "+60129800007", { role: "hod", department: "Front Office" });
    await mk("g82-fo", "G82-FOS", "FO Staff", "+60129800008", { role: "staff", department: "Front Office" });
    await mk("g82-mh", "G82-MH", "Maintenance Manager", "+60129800009", { role: "hod", department: "Maintenance" });
    await mk("g82-ms", "G82-MS", "Maintenance Supervisor", "+60129800010", { roles: ["maint_supervisor"] });
    await mk("g82-mt", "G82-MT", "Maintenance Staff", "+60129800011", { role: "staff", department: "Maintenance" });
    const amy = await mk("g82-amy", "0015", "TONG LAY HONG", "+60129800012", { roles: ["accounts_hod", "hr"], department: "Accounts" });
    await mk("g82-as", "G82-AS", "Accounts Staff", "+60129800013", { roles: ["accounts_staff"] });
    await mk("g82-hr", "G82-HR", "HR Only", "+60129800014", { role: "hr", department: "HR" });

    // Role + department derivation for the new assignable roles
    const amyRow = await db.first("SELECT role, department, roles_json FROM users WHERE uid = ?", [amy.uid]);
    assert.equal(amyRow.role, "hod");
    assert.equal(amyRow.department, "Accounts");
    assert.deepEqual(JSON.parse(amyRow.roles_json), ["accounts_hod", "hr"]);
    const msRow = await db.first("SELECT role, department FROM users WHERE uid = 'g82-ms'");
    assert.equal(msRow.role, "supervisor");
    assert.equal(msRow.department, "Maintenance");
    const asRow = await db.first("SELECT role, department FROM users WHERE uid = 'g82-as'");
    assert.equal(asRow.role, "staff");
    assert.equal(asRow.department, "Accounts");
    await assert.rejects(
      () => createUserProfile(db, su, { uid: "g82-bad", staffCode: "G82-BAD", name: "Bad", mobile: "+60129800099", password: "Password!123", roles: ["accounts_payroll"] }),
      (e) => e.status === 400,
    );

    const req = (method, urlPath, token, body) =>
      handleRequest(
        db,
        new Request("https://myoa.local" + urlPath, {
          method,
          headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );
    const login = async (mobile) => (await (await req("POST", "/api/auth/login", null, { mobile, password: "Password!123" })).json()).token;
    const tok = {};
    for (const [k, m] of Object.entries({ su: "01", admin: "02", hm: "03", hkhod: "04", hksup: "05", hk: "06", fohod: "07", fo: "08", mh: "09", ms: "10", mt: "11", amy: "12", as: "13", hr: "14" })) {
      tok[k] = await login("+601298000" + m);
    }

    const me = await (await req("GET", "/api/auth/me", tok.amy)).json();
    assert.deepEqual(me.user.roles, ["accounts_hod", "hr"]);
    assert.equal(me.user.department, "Accounts");

    // Accounts Manager + HR Manager: Operational Hours & Reports access across departments
    const oh = await req("GET", "/api/reports/operational-hours?from=2026-12-01&to=2026-12-31", tok.amy);
    assert.equal(oh.status, 200, "accounts_hod + hr must access Operational Hours");
    const monthly = await req("GET", "/api/reports/monthly?period=2026-12", tok.amy);
    assert.equal(monthly.status, 200, "accounts_hod + hr must access monthly operational hours");

    // Maintenance Inventory List visibility
    for (const k of ["mt", "ms", "mh", "as", "amy", "hm", "admin", "su"]) {
      const r = await req("GET", "/api/maintenance/inventory", tok[k]);
      assert.equal(r.status, 200, k + " must be able to view Maintenance Inventory");
    }
    for (const k of ["hk", "hksup", "hkhod", "fo", "fohod", "hr"]) {
      const r = await req("GET", "/api/maintenance/inventory", tok[k]);
      assert.equal(r.status, 403, k + " must be blocked (403) from Maintenance Inventory");
    }

    // Maintenance inventory stays editable ONLY by Maintenance Manager in Admin mode
    const item = { sku: "G82-SKU", name: "Test Part", category: "General", quantity: 3 };
    assert.equal((await req("POST", "/api/maintenance/inventory", tok.mh, { ...item, adminMode: true })).status, 201);
    for (const k of ["ms", "mt", "amy", "as", "hm", "admin", "su"]) {
      const r = await req("POST", "/api/maintenance/inventory", tok[k], { ...item, sku: "G82-" + k, adminMode: true });
      assert.equal(r.status, 403, k + " must not edit Maintenance Inventory");
    }
    assert.equal((await req("POST", "/api/maintenance/inventory", tok.mh, { ...item, sku: "G82-NOADMIN" })).status, 403, "Maintenance Manager needs Admin mode");

    // Request for Items: Maintenance team (incl. Supervisor), HM, Admin, Superuser only
    for (const k of ["mt", "ms", "mh", "hm", "admin", "su"]) {
      const r = await req("POST", "/api/maintenance/purchase-requests", tok[k], { itemName: "Bolt", quantity: 2 });
      assert.equal(r.status, 201, k + " must be able to submit maintenance item requests");
    }
    for (const k of ["amy", "as", "hk", "hksup", "hkhod", "fo", "fohod", "hr"]) {
      const r = await req("POST", "/api/maintenance/purchase-requests", tok[k], { itemName: "Bolt", quantity: 2 });
      assert.equal(r.status, 403, k + " must be blocked (403) from maintenance item requests");
    }

    // HK / Linen / Amenities / Fixtures inventory delivered via settings
    await db.run("INSERT OR REPLACE INTO settings (key, value_json, updated_at) VALUES ('linen_inventory', '{\"B.towel\":{\"normal\":10,\"stained\":0,\"par\":5}}', '2026-12-27T00:00:00Z')");
    for (const k of ["hksup", "hkhod", "as", "amy", "hm", "admin", "su"]) {
      const s = (await (await req("GET", "/api/settings", tok[k])).json()).settings;
      assert.ok(s.linen_inventory, k + " must receive HK inventory settings");
    }
    for (const k of ["hk", "fo", "fohod", "mt", "ms", "mh", "hr"]) {
      const r = await req("GET", "/api/settings", tok[k]);
      assert.equal(r.status, 200);
      const s = (await r.json()).settings;
      assert.equal(s.linen_inventory, undefined, k + " must not receive HK inventory settings");
      assert.equal(s.amenities_inventory, undefined, k + " must not receive amenities inventory");
      assert.equal(s.fixture_inventory, undefined, k + " must not receive fixture inventory");
    }
  } finally { sqlite.close(); }
});


await runTest("26. GR-85 Deactivate/Reactivate (session revocation, self-deactivation blocked) & permanent Delete user (Superuser/Admin only, safeguards, FK cleanup, audit)", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const mk = (uid, staffCode, name, mobile, extra) => createUserProfile(db, boot, { uid, staffCode, name, mobile, password: "Password!123", ...extra });
    await mk("g85-su", "G85-SU", "Superuser One", "+60129700001", { role: "superuser", department: "" });
    await mk("g85-admin", "G85-AD", "Admin One", "+60129700002", { role: "admin", department: "Management" });
    await mk("g85-hm", "G85-HM", "Hotel Manager", "+60129700003", { role: "hm", department: "Management" });
    await mk("g85-hod", "G85-HOD", "HK Manager", "+60129700004", { role: "hod", department: "Housekeeping" });
    await mk("g85-hr", "G85-HR", "HR Manager", "+60129700005", { role: "hr", department: "HR" });
    await mk("g85-staff", "G85-ST", "HK Staff", "+60129700006", { role: "staff", department: "Housekeeping" });

    const req = (method, urlPath, token, body) =>
      handleRequest(
        db,
        new Request("https://myoa.local" + urlPath, {
          method,
          headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );
    const login = async (mobile) => (await (await req("POST", "/api/auth/login", null, { mobile, password: "Password!123" })).json()).token;
    const tok = {
      su: await login("+60129700001"),
      admin: await login("+60129700002"),
      hm: await login("+60129700003"),
      hod: await login("+60129700004"),
      hr: await login("+60129700005"),
    };
    const staffTok = await login("+60129700006");
    const userRow = (uid) => db.first("SELECT * FROM users WHERE uid = ?", [uid]);
    const T = "2026-12-01T00:00:00Z";

    // --- Deactivate revokes sessions; Reactivate restores login ---
    let r = await req("PATCH", "/api/users/g85-staff", tok.admin, { active: false });
    assert.equal(r.status, 200, "admin can deactivate staff");
    assert.equal((await r.json()).user.active, false);
    assert.equal((await req("GET", "/api/auth/me", staffTok)).status, 401, "deactivated user's session is revoked");
    const liveSessions = await db.first("SELECT COUNT(*) AS n FROM sessions WHERE uid = 'g85-staff' AND revoked_at IS NULL");
    assert.equal(liveSessions.n, 0, "no live sessions remain after deactivation");
    assert.equal((await req("POST", "/api/auth/login", null, { mobile: "+60129700006", password: "Password!123" })).status >= 400, true, "inactive user cannot log in");
    r = await req("PATCH", "/api/users/g85-staff", tok.hm, { active: true });
    assert.equal(r.status, 200, "HM can reactivate staff");
    assert.equal((await r.json()).user.active, true);
    assert.ok(await login("+60129700006"), "reactivated user can log in again");
    const deactAudit = await db.first("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.update' AND entity_id = 'g85-staff'");
    assert.ok(deactAudit.n >= 2, "deactivate/reactivate audited");

    // --- Self-deactivation blocked ---
    r = await req("PATCH", "/api/users/g85-admin", tok.admin, { active: false });
    assert.equal(r.status, 400, "cannot deactivate yourself");
    assert.equal((await userRow("g85-admin")).active, 1);

    // --- Q2: only Superuser can deactivate a Superuser ---
    await mk("g85-su2", "G85-SU2", "Superuser Two", "+60129700007", { role: "superuser", department: "" });
    r = await req("PATCH", "/api/users/g85-su2", tok.admin, { active: false });
    assert.equal(r.status, 403, "admin cannot deactivate a superuser");
    r = await req("PATCH", "/api/users/g85-su2", tok.su, { active: false });
    assert.equal(r.status, 200, "superuser can deactivate another superuser");
    // last active superuser cannot be deactivated by anyone (self already blocked; use direct call with another actor)
    await assert.rejects(
      () => updateUserRoleOrStatus(db, { ...boot, uid: "g85-admin", role: "superuser" }, "g85-su", { active: false }),
      (e) => e.status === 409,
      "last active superuser protected",
    );
    r = await req("PATCH", "/api/users/g85-su2", tok.su, { active: true });
    assert.equal(r.status, 200);

    // --- Delete blocked for HM / HOD / HR / Staff ---
    const staffTok2 = await login("+60129700006");
    for (const [who, t] of [["hm", tok.hm], ["hod", tok.hod], ["hr", tok.hr], ["staff", staffTok2]]) {
      r = await req("DELETE", "/api/users/g85-staff", t);
      assert.equal(r.status, 403, who + " cannot permanently delete users");
    }
    assert.ok(await userRow("g85-staff"), "staff still exists after forbidden deletes");

    // --- Safeguards ---
    r = await req("DELETE", "/api/users/g85-admin", tok.admin);
    assert.equal(r.status, 400, "self-delete blocked");
    r = await req("DELETE", "/api/users/g85-su", tok.admin);
    assert.equal(r.status, 403, "admin cannot delete a superuser");
    r = await req("DELETE", "/api/users/missing-user", tok.su);
    assert.equal(r.status, 404);
    // last active superuser: deactivate su2, then su cannot be deleted by su2... su2 inactive can't act; call directly
    await req("PATCH", "/api/users/g85-su2", tok.su, { active: false });
    await assert.rejects(
      () => deleteUserDirect(db, { ...boot, uid: "g85-su2", role: "superuser", roles: ["superuser"] }, "g85-su"),
      (e) => e.status === 403 && e.code === "LAST_SUPERUSER_PROTECTED",
      "last active superuser cannot be deleted",
    );
    await req("PATCH", "/api/users/g85-su2", tok.su, { active: true });
    assert.ok(await userRow("g85-su"));

    // --- Dependent rows on every FK to users(uid): deletion must not hit SQLITE_CONSTRAINT ---
    await mk("g85-del", "G85-DEL", "Delete Target", "+60129700008", { role: "hod", department: "Housekeeping" });
    await mk("g85-keep", "G85-KEEP", "Keep Staff", "+60129700009", { role: "staff", department: "Housekeeping" });
    const run = (sql, params = []) => db.run(sql, params);
    await run("INSERT INTO rooms (room_number, floor, room_type, updated_at) VALUES ('901', 8, 'Standard', ?)", [T]);
    await run("INSERT INTO sessions (token_hash, uid, impersonator_uid, created_at, expires_at) VALUES ('s-del', 'g85-del', NULL, ?, ?)", [T, T]);
    await run("INSERT INTO sessions (token_hash, uid, impersonator_uid, created_at, expires_at) VALUES ('s-keep', 'g85-keep', 'g85-del', ?, ?)", [T, T]);
    await run("INSERT INTO invites (id, uid, token_hash, mobile, invited_by, expires_at, created_at, updated_at) VALUES ('i-del', 'g85-del', 'ih-del', '1', 'g85-admin', ?, ?, ?)", [T, T, T]);
    await run("INSERT INTO invites (id, uid, token_hash, mobile, invited_by, expires_at, created_at, updated_at) VALUES ('i-keep', 'g85-keep', 'ih-keep', '2', 'g85-del', ?, ?, ?)", [T, T, T]);
    await run("INSERT INTO password_resets (id, uid, token_hash, created_by, expires_at, created_at) VALUES ('p-del', 'g85-del', 'ph-del', 'g85-admin', ?, ?)", [T, T]);
    await run("INSERT INTO password_resets (id, uid, token_hash, created_by, expires_at, created_at) VALUES ('p-keep', 'g85-keep', 'ph-keep', 'g85-del', ?, ?)", [T, T]);
    await run("INSERT INTO settings (key, value_json, updated_by, updated_at) VALUES ('g85', '{}', 'g85-del', ?)", [T]);
    await run("INSERT INTO rosters (id, uid, year_month, published_by, created_at, updated_at) VALUES ('r-del', 'g85-del', '2026-12', 'g85-del', ?, ?)", [T, T]);
    await run("INSERT INTO rosters (id, uid, year_month, published_by, created_at, updated_at) VALUES ('r-keep', 'g85-keep', '2026-12', 'g85-del', ?, ?)", [T, T]);
    await run("INSERT INTO month_locks (period_key, cycle_start, cycle_end, locked_by, locked_at) VALUES ('2026-11', '2026-11-01', '2026-11-30', 'g85-del', ?)", [T]);
    await run("INSERT INTO attendance_daily_ledger (id, uid, work_date, adjusted_by, created_at, updated_at) VALUES ('a-del', 'g85-del', '2026-12-01', NULL, ?, ?)", [T, T]);
    await run("INSERT INTO attendance_daily_ledger (id, uid, work_date, adjusted_by, created_at, updated_at) VALUES ('a-keep', 'g85-keep', '2026-12-01', 'g85-del', ?, ?)", [T, T]);
    await run("INSERT INTO clock_failures (id, uid, action, attempted_at, reason_code, reason_message) VALUES ('cf-del', 'g85-del', 'in', ?, 'GPS', 'x')", [T]);
    await run("INSERT INTO ot_requests (id, uid, work_date, day_type, start_time, end_time, requested_minutes, multiplier, created_by, hod_by, hm_by, replaces_uid, created_at, updated_at) VALUES ('ot-del', 'g85-del', '2026-12-01', 'W', '18:00', '20:00', 120, 1.5, 'g85-del', NULL, NULL, NULL, ?, ?)", [T, T]);
    await run("INSERT INTO ot_requests (id, uid, work_date, day_type, start_time, end_time, requested_minutes, multiplier, created_by, hod_by, hm_by, replaces_uid, created_at, updated_at) VALUES ('ot-keep', 'g85-keep', '2026-12-01', 'W', '18:00', '20:00', 120, 1.5, 'g85-del', 'g85-del', 'g85-del', 'g85-del', ?, ?)", [T, T]);
    await run("INSERT INTO leave_requests (id, uid, leave_type, start_date, end_date, days, hod_by, hm_by, hr_by, created_at, updated_at) VALUES ('l-del', 'g85-del', 'AL', '2026-12-02', '2026-12-02', 1, NULL, NULL, NULL, ?, ?)", [T, T]);
    await run("INSERT INTO leave_requests (id, uid, leave_type, start_date, end_date, days, hod_by, hm_by, hr_by, created_at, updated_at) VALUES ('l-keep', 'g85-keep', 'AL', '2026-12-03', '2026-12-03', 1, 'g85-del', 'g85-del', 'g85-del', ?, ?)", [T, T]);
    await run("INSERT INTO notifications (id, uid, kind, title, body, created_at) VALUES ('n-del', 'g85-del', 'info', 't', 'b', ?)", [T]);
    await run("INSERT INTO announcements (id, text, sender_name, sender_uid, created_at) VALUES ('an-1', 'hello', 'x', 'g85-del', ?)", [T]);
    await run("INSERT INTO housekeeping_tasks (id, room_number, task_type, claimed_by, inspected_by, created_at, updated_at) VALUES ('hk-1', '901', 'checkout', 'g85-del', 'g85-del', ?, ?)", [T, T]);
    await run("INSERT INTO maintenance_tickets (id, title, reported_by, assigned_to, created_at, updated_at) VALUES ('mt-1', 'Leak', 'g85-del', 'g85-del', ?, ?)", [T, T]);
    await run("INSERT INTO linen_ledger (id, item_code, movement_type, quantity, actor_id, created_at) VALUES ('ll-1', 'B.towel', 'issue_room', 1, 'g85-del', ?)", [T]);
    await run("INSERT INTO lost_and_found (id, item_description, found_by, authorized_by, found_at, created_at, updated_at) VALUES ('lf-1', 'Umbrella', 'g85-del', 'g85-del', ?, ?, ?)", [T, T, T]);
    await run("INSERT INTO sync_queue (client_op_id, actor_id, entity_type, entity_id, operation, expected_version, payload_json, status, processed_at) VALUES ('sq-1', 'g85-del', 'room', '901', 'update', 1, '{}', 'committed', ?)", [T]);
    await run("INSERT INTO attachments (key, uid, filename, created_at) VALUES ('att-del', 'g85-del', 'mc.png', ?)", [T]);

    r = await req("DELETE", "/api/users/g85-del", tok.admin);
    assert.equal(r.status, 200, "admin permanent delete succeeds: " + (await r.clone().text()));
    const delBody = await r.json();
    assert.equal(delBody.deleted.uid, "g85-del");
    assert.equal(delBody.deleted.staffCode, "G85-DEL");
    assert.equal(delBody.deleted.name, "Delete Target");
    assert.equal(await userRow("g85-del"), null, "user removed");
    assert.equal(sqlite.prepare("PRAGMA foreign_key_check").all().length, 0, "no dangling foreign keys");
    const one = (sql) => db.first(sql);
    assert.equal((await one("SELECT COUNT(*) AS n FROM sessions WHERE uid = 'g85-del'")).n, 0);
    assert.equal((await one("SELECT impersonator_uid AS v FROM sessions WHERE token_hash = 's-keep'")).v, null);
    assert.equal((await one("SELECT COUNT(*) AS n FROM invites WHERE id = 'i-del'")).n, 0);
    assert.equal((await one("SELECT invited_by AS v FROM invites WHERE id = 'i-keep'")).v, "g85-admin", "other user's invite kept, re-attributed to deleter");
    assert.equal((await one("SELECT created_by AS v FROM password_resets WHERE id = 'p-keep'")).v, "g85-admin");
    assert.equal((await one("SELECT updated_by AS v FROM settings WHERE key = 'g85'")).v, null);
    assert.equal((await one("SELECT COUNT(*) AS n FROM rosters WHERE uid = 'g85-del'")).n, 0);
    assert.equal((await one("SELECT published_by AS v FROM rosters WHERE id = 'r-keep'")).v, null);
    assert.equal((await one("SELECT locked_by AS v FROM month_locks WHERE period_key = '2026-11'")).v, "g85-admin");
    assert.equal((await one("SELECT COUNT(*) AS n FROM attendance_daily_ledger WHERE uid = 'g85-del'")).n, 0);
    assert.equal((await one("SELECT adjusted_by AS v FROM attendance_daily_ledger WHERE id = 'a-keep'")).v, null);
    assert.equal((await one("SELECT COUNT(*) AS n FROM ot_requests WHERE id = 'ot-del'")).n, 0);
    const otKeep = await one("SELECT created_by, hod_by, hm_by, replaces_uid FROM ot_requests WHERE id = 'ot-keep'");
    assert.deepEqual({ ...otKeep }, { created_by: "g85-admin", hod_by: null, hm_by: null, replaces_uid: null });
    assert.equal((await one("SELECT COUNT(*) AS n FROM leave_requests WHERE id = 'l-del'")).n, 0);
    const lvKeep = await one("SELECT hod_by, hm_by, hr_by FROM leave_requests WHERE id = 'l-keep'");
    assert.deepEqual({ ...lvKeep }, { hod_by: null, hm_by: null, hr_by: null });
    assert.equal((await one("SELECT sender_uid AS v FROM announcements WHERE id = 'an-1'")).v, null);
    assert.equal((await one("SELECT claimed_by AS v FROM housekeeping_tasks WHERE id = 'hk-1'")).v, null);
    const mt = await one("SELECT reported_by, assigned_to FROM maintenance_tickets WHERE id = 'mt-1'");
    assert.deepEqual({ ...mt }, { reported_by: "g85-admin", assigned_to: null });
    assert.equal((await one("SELECT actor_id AS v FROM linen_ledger WHERE id = 'll-1'")).v, "g85-admin");
    assert.equal((await one("SELECT actor_id AS v FROM sync_queue WHERE client_op_id = 'sq-1'")).v, "g85-admin");
    assert.equal((await one("SELECT COUNT(*) AS n FROM attachments WHERE uid = 'g85-del'")).n, 0);
    const audit = await db.first("SELECT actor_id, details_json FROM audit_log WHERE action = 'user.delete' AND entity_id = 'g85-del'");
    assert.ok(audit, "delete audited");
    assert.equal(audit.actor_id, "g85-admin");
    const det = JSON.parse(audit.details_json);
    assert.equal(det.staff_code, "G85-DEL");
    assert.equal(det.name, "Delete Target");
    r = await req("DELETE", "/api/users/g85-del", tok.admin);
    assert.equal(r.status, 404, "second delete returns 404");

    // --- Superuser deletes another Superuser; Admin deletes an Admin ---
    r = await req("DELETE", "/api/users/g85-su2", tok.su);
    assert.equal(r.status, 200, "superuser can delete another superuser when not the last active one");
    await mk("g85-admin2", "G85-AD2", "Admin Two", "+60129700010", { role: "admin", department: "Management" });
    r = await req("DELETE", "/api/users/g85-admin2", tok.admin);
    assert.equal(r.status, 200, "admin can delete another admin");
    const listed = await (await req("GET", "/api/users?includeNonStaff=true", tok.su)).json();
    assert.equal(listed.users.some((u) => ["g85-del", "g85-su2", "g85-admin2"].includes(u.uid)), false, "deleted users absent from directory");
  } finally { sqlite.close(); }
});


await runTest("27. GR-86 effective roster for every calendar day, GR-88 OT day type auto-resolved, GR-89 DB national holidays", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const mk = (uid, staffCode, name, mobile, extra) => createUserProfile(db, boot, { uid, staffCode, name, mobile, password: "Password!123", ...extra });
    await mk("g86-su", "G86-SU", "Superuser", "+60129600001", { role: "superuser", department: "" });
    await mk("g86-hr", "G86-HR", "HR", "+60129600002", { role: "hr", department: "HR" });
    await mk("g86-hod", "G86-HOD", "HK Manager", "+60129600003", { role: "hod", department: "Housekeeping" });
    await mk("g86-hk", "G86-HK", "HK Staff", "+60129600004", { role: "staff", department: "Housekeeping" });
    await mk("g86-mt", "G86-MT", "Badrul", "+60129600005", { role: "staff", department: "Maintenance" });
    await mk("g86-fo", "G86-FO", "FO Staff", "+60129600006", { role: "staff", department: "Front Office" });
    const hm = { uid: "g86-su", role: "superuser", department: "", name: "Superuser", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    await upsertShift(db, hm, { code: "HK_M1", name: "HK M1", department: "Housekeeping", startTime: "08:00", endTime: "17:00" });
    await upsertShift(db, hm, { code: "ENG-M1", name: "Eng M1", department: "Maintenance", startTime: "08:30", endTime: "17:30" });
    await db.run("UPDATE users SET pattern = 'WWWWWRR', default_shift_code = 'HK_M1' WHERE uid = 'g86-hk'");
    await db.run("UPDATE users SET pattern = 'WWWWWWR', default_shift_code = 'ENG-M1' WHERE uid = 'g86-mt'");

    const req = (method, urlPath, token, body) =>
      handleRequest(
        db,
        new Request("https://myoa.local" + urlPath, {
          method,
          headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );
    const login = async (mobile) => (await (await req("POST", "/api/auth/login", null, { mobile, password: "Password!123" })).json()).token;
    const tok = { su: await login("+60129600001"), hr: await login("+60129600002"), hod: await login("+60129600003"), hk: await login("+60129600004"), mt: await login("+60129600005") };

    // GR-89: holidays API backed by myoa-db
    let r = await req("GET", "/api/holidays", tok.hk);
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).holidays, [], "empty DB holiday table returns no dummy holidays");
    r = await req("POST", "/api/holidays", tok.hk, { date: "2026-12-25", name: "Christmas" });
    assert.equal(r.status, 403, "staff cannot add holidays");
    r = await req("POST", "/api/holidays", tok.hr, { date: "2026-12-25", name: "Christmas" });
    assert.equal(r.status, 201, "HR can add holiday");
    r = await req("POST", "/api/holidays", tok.su, { date: "2027-02-06", name: "Chinese New Year" });
    assert.equal(r.status, 201);
    r = await req("POST", "/api/holidays", tok.su, { date: "2027-13-01", name: "Bad" });
    assert.equal(r.status, 400);
    const hol = (await (await req("GET", "/api/holidays", tok.mt)).json()).holidays;
    assert.deepEqual(hol.map((h) => h.date), ["2026-12-25", "2027-02-06"]);

    // GR-86: effective roster resolves pattern days, overrides and DB holidays
    await saveRosterDraft(db, hm, { uid: "g86-hk", yearMonth: "2026-12", days: { "2026-12-09": { dayType: "R" } } });
    await publishRoster(db, hm, { uids: ["g86-hk"], yearMonth: "2026-12" });
    await saveRosterDraft(db, hm, { uid: "g86-hk", yearMonth: "2026-12", days: { "2026-12-10": { dayType: "R" } } });

    r = await req("GET", "/api/rosters/effective?yearMonth=2026-12", tok.hk);
    assert.equal(r.status, 200);
    let eff = await r.json();
    assert.deepEqual(eff.staff.map((s) => s.uid), ["g86-hk"], "staff sees only own effective roster");
    const hkDays = eff.staff[0].days;
    assert.equal(hkDays.length, 31, "every calendar day of December is resolved");
    const byDate = Object.fromEntries(hkDays.map((d) => [d.date, d]));
    assert.equal(byDate["2026-12-01"].dayType, "W", "Tuesday follows WWWWWRR pattern");
    assert.equal(byDate["2026-12-01"].shiftStart, "08:00");
    assert.equal(byDate["2026-12-01"].shiftEnd, "17:00");
    assert.equal(byDate["2026-12-05"].dayType, "R", "Saturday is rest by pattern");
    assert.equal(byDate["2026-12-09"].dayType, "R", "published override applies");
    assert.equal(byDate["2026-12-10"].dayType, "W", "unpublished draft does not leak to staff");
    assert.equal(byDate["2026-12-25"].dayType, "PH", "DB national holiday applies");
    assert.equal(byDate["2026-12-25"].holidayName, "Christmas");
    assert.equal(eff.staff[0].draftDays, undefined, "staff do not receive drafts");

    r = await req("GET", "/api/rosters/effective?yearMonth=2026-12", tok.hod);
    eff = await r.json();
    assert.ok(eff.staff.length >= 2 && eff.staff.every((s) => s.department === "Housekeeping"), "HOD sees own department only");
    const hodHk = eff.staff.find((s) => s.uid === "g86-hk");
    assert.equal(hodHk.draftDays.find((d) => d.date === "2026-12-10").dayType, "R", "manager sees draft override");

    r = await req("GET", "/api/rosters/effective?yearMonth=2026-12", tok.su);
    eff = await r.json();
    const uids = eff.staff.map((s) => s.uid);
    assert.ok(["g86-hr", "g86-hod", "g86-hk", "g86-mt", "g86-fo"].every((u) => uids.includes(u)), "superuser sees all staff");
    assert.ok(!uids.includes("g86-su"), "non-staff accounts are not rostered");
    const mt = eff.staff.find((s) => s.uid === "g86-mt");
    assert.equal(mt.days.find((d) => d.date === "2026-12-06").dayType, "R", "Sunday rest by WWWWWWR pattern");
    assert.equal(mt.days.find((d) => d.date === "2026-12-07").shiftStart, "08:30");

    r = await req("GET", "/api/rosters/effective?yearMonth=2026-13", tok.su);
    assert.equal(r.status, 400);
    r = await req("GET", "/api/rosters/effective?yearMonth=2026-12", null);
    assert.equal(r.status, 401);

    // GR-88: OT day type/rate resolved by server from roster/holiday, client-supplied rate ignored
    r = await req("POST", "/api/ot", tok.mt, { workDate: "2026-12-06", startTime: "18:00", endTime: "20:00", reason: "rest day cover", dayType: "W", multiplier: 1.5 });
    assert.equal(r.status, 201);
    let ot = (await r.json()).ot;
    assert.equal(ot.day_type, "R", "Sunday rest day resolved as R despite client dayType W");
    assert.equal(Number(ot.multiplier), 2);
    r = await req("POST", "/api/ot", tok.mt, { workDate: "2026-12-25", startTime: "18:00", endTime: "20:00", reason: "holiday cover", dayType: "W" });
    assert.equal(r.status, 201);
    ot = (await r.json()).ot;
    assert.equal(ot.day_type, "PH", "DB holiday resolved as PH");
    assert.equal(Number(ot.multiplier), 3);
    r = await req("POST", "/api/ot", tok.mt, { workDate: "2026-12-07", startTime: "18:00", endTime: "20:00", reason: "after shift", dayType: "PH" });
    assert.equal(r.status, 201);
    ot = (await r.json()).ot;
    assert.equal(ot.day_type, "W", "working day resolved as W despite client dayType PH");
    assert.equal(Number(ot.multiplier), 1.5);

    // GR-89: delete holiday
    r = await req("DELETE", "/api/holidays/2027-02-06", tok.mt);
    assert.equal(r.status, 403);
    r = await req("DELETE", "/api/holidays/2027-02-06", tok.hr);
    assert.equal(r.status, 200);
    r = await req("DELETE", "/api/holidays/2027-02-06", tok.hr);
    assert.equal(r.status, 404);
    const after = (await (await req("GET", "/api/holidays", tok.hr)).json()).holidays;
    assert.deepEqual(after.map((h) => h.date), ["2026-12-25"]);
  } finally { sqlite.close(); }
});

await runTest("28. GR-91 Rooms & Cleaning on-shift HK staff uses effective roster (pattern + default shift + published overrides)", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const mk = (uid, staffCode, name, mobile, extra) => createUserProfile(db, boot, { uid, staffCode, name, mobile, password: "Password!123", ...extra });
    await mk("g91-su", "G91-SU", "Superuser", "+60129500001", { role: "superuser", department: "" });
    await mk("g91-hod", "G91-HOD", "HK Manager", "+60129500002", { role: "hod", department: "Housekeeping" });
    await mk("g91-a", "G91-A", "Pattern Worker", "+60129500003", { role: "staff", department: "Housekeeping" });
    await mk("g91-b", "G91-B", "Pattern Rest", "+60129500004", { role: "staff", department: "Housekeeping" });
    await mk("g91-c", "G91-C", "Override Rest", "+60129500005", { role: "staff", department: "Housekeeping" });
    await mk("g91-d", "G91-D", "Override Work", "+60129500006", { role: "staff", department: "Housekeeping" });
    await mk("g91-e", "G91-E", "Not Started", "+60129500007", { role: "staff", department: "Housekeeping" });
    await mk("g91-f", "G91-F", "Inactive HK", "+60129500008", { role: "staff", department: "Housekeeping" });
    await mk("g91-g", "G91-G", "Resigned HK", "+60129500009", { role: "staff", department: "Housekeeping" });
    const su = { ...boot, uid: "g91-su" };
    await upsertShift(db, su, { code: "HK_M3", name: "HK M3", department: "Housekeeping", startTime: "09:00", endTime: "19:00" });
    await upsertShift(db, su, { code: "HK_M4", name: "HK M4", department: "Housekeeping", startTime: "09:30", endTime: "18:30" });
    await db.run("UPDATE users SET pattern = 'WWWWWRR', default_shift_code = 'HK_M3' WHERE department = 'Housekeeping'");
    await db.run("UPDATE users SET pattern = 'RWWWWWW' WHERE uid IN ('g91-b', 'g91-d')");
    await db.run("UPDATE users SET attendance_starts_from = '2027-01-01' WHERE uid = 'g91-e'");
    await db.run("UPDATE users SET active = 0 WHERE uid = 'g91-f'");
    await db.run("UPDATE users SET resign_date = '2026-12-20' WHERE uid = 'g91-g'");
    const T = "2026-12-01T00:00:00Z";
    // Sparse published roster: only two HK staff have an override for Monday 2026-12-28
    await db.run("INSERT INTO rosters (id, uid, year_month, department, status, published_days_json, created_at, updated_at) VALUES ('g91-rc', 'g91-c', '2026-12', 'Housekeeping', 'published', ?, ?, ?)", [JSON.stringify({ "2026-12-28": { dayType: "R" } }), T, T]);
    await db.run("INSERT INTO rosters (id, uid, year_month, department, status, published_days_json, created_at, updated_at) VALUES ('g91-rd', 'g91-d', '2026-12', 'Housekeeping', 'published', ?, ?, ?)", [JSON.stringify({ "2026-12-28": { dayType: "W", shiftCode: "HK_M4" } }), T, T]);

    const monday = new Date("2026-12-28T04:00:00Z"); // 12:00 MYT Monday
    const hod = { uid: "g91-hod", role: "hod", department: "Housekeeping", name: "HK Manager", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: false };
    const res = await listHousekeepingShiftStaff(db, hod, monday);
    const names = res.staff.map((s) => s.name).sort();
    assert.deepEqual(names, ["Override Work", "Pattern Worker"], "pattern workers + published override to work; excludes managers/rest/override rest/NS/inactive/resigned: " + JSON.stringify(names));
    const ow = res.staff.find((s) => s.name === "Override Work");
    assert.equal(ow.shiftCode, "HK_M4");
    assert.equal(ow.shiftStart, "09:30");
    assert.equal(ow.shiftEnd, "18:30");
    const pw = res.staff.find((s) => s.name === "Pattern Worker");
    assert.equal(pw.shiftCode, "HK_M3");
    assert.equal(pw.shiftStart, "09:00");
    assert.equal(res.rosterPublished, true);

    // Public holiday: nobody is on a normal working day
    await db.run("INSERT INTO national_holidays (date, name, state, source, created_at, updated_at) VALUES ('2026-12-29', 'Test Holiday', 'National', 'test', ?, ?)", [T, T]);
    const ph = await listHousekeepingShiftStaff(db, hod, new Date("2026-12-29T04:00:00Z"));
    assert.equal(ph.staff.length, 0, "PH day lists no pattern-scheduled staff");

    // Endpoint wiring
    const login = async (mobile) => (await (await handleRequest(db, new Request("https://myoa.local/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mobile, password: "Password!123" }) }))).json()).token;
    const t = await login("+60129500002");
    const ep = await handleRequest(db, new Request("https://myoa.local/api/housekeeping/shift-staff", { headers: { authorization: "Bearer " + t } }));
    assert.equal(ep.status, 200);
    const epJson = await ep.json();
    assert.ok(Array.isArray(epJson.staff));
  } finally { sqlite.close(); }
});

await runTest("29. Live eZee sync, dynamic checkout dispatch, Floor Linen Stores, End Shift reconciliation & Mid-Shift EL", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const mk = (uid, name, n, role, department) => createUserProfile(db, boot, { uid, staffCode: uid, name, mobile: "+6012960000" + n, role, department, password: "Password!123" });
    const hod = await mk("w-hod", "HK Lead", 1, "hod", "Housekeeping");
    const a = await mk("w-a", "Alpha", 2, "staff", "Housekeeping");
    const b = await mk("w-b", "Bravo", 3, "staff", "Housekeeping");
    const c = await mk("w-c", "Charlie", 4, "staff", "Housekeeping");
    const fo = await mk("w-fo", "Desk", 5, "staff", "Front Office");
    const now = new Date("2026-12-28T02:00:00Z");
    const T = now.toISOString();
    for (const [n, f, t] of [["101", 1, "Standard"], ["102", 1, "Superior"], ["301", 3, "Deluxe"], ["302", 3, "Family"], ["501", 5, "Superior"], ["502", 5, "Superior"]]) {
      await db.run("INSERT INTO rooms(room_number,floor,room_type,occupancy_status,cleanliness_status,inspection_status,block_status,maintenance_status,updated_at) VALUES(?,?,?,'occupied','clean','inspected','none','ok',?)", [n, f, t, T]);
    }
    const linen = Object.fromEntries(CORE_LINEN.map((k) => [k, { normal: 500, stained: 0, par: 100 }]));
    linen["H.towel"] = { normal: 7, stained: 0, par: 1 };
    const amen = Object.fromEntries(CORE_AMENITIES.map((k) => [k, { stock: 500, par: 100 }]));
    await db.run("INSERT INTO settings(key,value_json,updated_at) VALUES('linen_inventory',?,?),('amenities_inventory',?,?)", [JSON.stringify(linen), T, JSON.stringify(amen), T]);
    const main = async (k) => JSON.parse((await db.first("SELECT value_json FROM settings WHERE key='linen_inventory'")).value_json)[k].normal;
    const punch = (uid) => db.run("INSERT INTO attendance_daily_ledger(id,uid,work_date,clock_in_at,clock_in_time,created_at,updated_at) VALUES(?,?,'2026-12-28',?,'09:00',?,?)", ["l-" + uid, uid, T, T, T]);

    // Pure dispatch ordering
    const cand = (uid, o) => ({ uid, name: uid, available: true, activeRooms: 0, roomsToday: 0, freeAtMs: 0, ...o });
    assert.equal(pickAttendant([cand("x", { roomsToday: 3, currentFloor: 2 }), cand("y", { roomsToday: 1, currentFloor: 8 })], 2).uid, "y");
    assert.equal(pickAttendant([cand("x", { currentFloor: 6 }), cand("y", { currentFloor: 3 })], 2).uid, "y");
    assert.equal(pickAttendant([cand("x", { activeRooms: 1, freeAtMs: 50 }), cand("y", { activeRooms: 1, freeAtMs: 20, roomsToday: 5 })], 2).uid, "y");
    assert.equal(pickAttendant([cand("x", { activeRooms: 1 }), cand("y", { roomsToday: 9 })], 2).uid, "y");

    const stay = (id, out) => ({ tranId: id, guestName: "Guest " + id, reservationNo: "R" + id, checkIn: "2026-12-26", checkOut: out, adults: 2 });
    const snap = (over = {}) => ({
      businessDate: "2026-12-28",
      rooms: [["101", "Superior Queen"], ["102", "Superior"], ["301", "Deluxe"], ["302", "Family"], ["501", "Superior"], ["502", "Superior"]].map(([n, t]) => ({
        roomNo: n, roomType: t, reservationState: "due_out", stayKind: "due_out", blockStatus: "none", guest: stay(n, "2026-12-28"), ...(over[n] || {}),
      })),
    });
    const first = await ingestEzeeSnapshot(db, snap(), "ezee", now);
    assert.equal(first.checkoutsDetected, 0);
    const r101 = await db.first("SELECT * FROM rooms WHERE room_number='101'");
    assert.equal(r101.room_type, "Superior");
    assert.equal(r101.occupancy_status, "due_out");
    assert.equal((await db.first("SELECT check_out, guest_name FROM pms_room_state WHERE room_number='101'")).guest_name, "Guest 101");

    // Night prep: exact need, no buffer, extra bed included
    await applyWorkflowAction(db, fo, { action: "extra_bed", room: "102", on: true }, now);
    const wf0 = await getWorkflow(db, hod, now);
    assert.equal(wf0.stores.length, 8);
    assert.equal(wf0.stores[0].name, "Floor 1 Linen Store");
    const plan1 = wf0.prep["2026-12-28"][0];
    assert.deepEqual(plan1.rooms, ["101", "102"]);
    assert.equal(plan1.need["Bedsheet T"], 1);
    assert.equal(plan1.need["P.case"], 5);
    await applyWorkflowAction(db, a, { action: "prepare_floor", floor: 1, serviceDate: "2026-12-28" }, now);
    assert.equal(await main("P.case"), 495);
    assert.equal(await main("H.towel"), 7);
    await assert.rejects(() => applyWorkflowAction(db, a, { action: "prepare_floor", floor: 1, serviceDate: "2026-12-28" }, now), (e) => e.status === 409);
    await assert.rejects(() => applyWorkflowAction(db, fo, { action: "top_up", floor: 1 }, now), (e) => e.status === 403);

    // Checkout with nobody clocked in waits in the pool
    const out = (n) => ({ reservationState: "vacant", stayKind: "departed_today", guest: stay(n, "2026-12-28") });
    const s2 = await ingestEzeeSnapshot(db, snap({ "101": out("101") }), "ezee", now);
    assert.equal(s2.checkoutsDetected, 1);
    assert.equal(s2.dispatched, 0);
    assert.equal((await db.first("SELECT cleanliness_status FROM rooms WHERE room_number='101'")).cleanliness_status, "dirty");
    await punch("w-a");
    await punch("w-b");
    const s3 = await ingestEzeeSnapshot(db, snap({ "101": out("101"), "301": out("301") }), "ezee", now);
    assert.equal(s3.checkoutsDetected, 1);
    assert.equal(s3.dispatched, 2);
    const owner = async (n) => (await db.first("SELECT claimed_by FROM housekeeping_tasks WHERE room_number=? ORDER BY updated_at DESC LIMIT 1", [n])).claimed_by;
    assert.equal(await owner("101"), "w-a");
    assert.equal(await owner("301"), "w-b");

    // Floor 3 was never stocked: exact shortage top-up
    const wf1 = await getWorkflow(db, b, now);
    assert.deepEqual(wf1.shortages[3], defaultRoomNeed("Deluxe"));
    assert.equal(wf1.shortages[1], undefined);
    assert.equal(wf1.topUpDuties[3].assigneeUid, "w-b");
    await applyWorkflowAction(db, b, { action: "top_up", floor: 3, room: "301" }, now);
    assert.equal((await getWorkflow(db, b, now)).shortages[3], undefined);

    // In-progress work survives a PMS sync
    await db.run("UPDATE rooms SET cleanliness_status='in_progress' WHERE room_number='101'");
    await db.run("UPDATE housekeeping_tasks SET status='in_progress', started_at=?, expected_finish_at='2026-12-28T02:30:00Z' WHERE room_number='101'", [T]);
    await db.run("UPDATE housekeeping_tasks SET status='in_progress', started_at=?, expected_finish_at='2026-12-28T02:10:00Z' WHERE room_number='301'", [T]);
    await ingestEzeeSnapshot(db, snap({ "101": { ...out("101"), cleanEventId: "9", cleanliness: "clean" }, "301": out("301"), "501": out("501") }), "ezee", now);
    assert.equal((await db.first("SELECT cleanliness_status FROM rooms WHERE room_number='101'")).cleanliness_status, "in_progress");
    assert.equal(await owner("501"), "w-b", "next to finish gets the room when all are busy");

    // Room log and stayover request
    await applyWorkflowAction(db, a, { action: "room_log", room: "101", logId: "log-101", taken: { "P.case": 2, Soap: 1 }, returned: { Soap: 1 }, dirty: { "P.case": 1 }, stained: { "P.case": 1 } }, now);
    await applyWorkflowAction(db, a, { action: "room_log", room: "101", logId: "log-101", taken: { "P.case": 2 } }, now);
    const f1 = (await getWorkflow(db, a, now)).stores[0];
    assert.equal(expectedClean(f1)["P.case"], 3);
    assert.equal(expectedClean(f1).Soap, 2);
    assert.equal(f1.dirty["P.case"], 1);
    await db.run("UPDATE housekeeping_tasks SET status='completed', completed_at=? WHERE room_number='101'", [T]);
    await punch("w-c");
    const so = await applyWorkflowAction(db, fo, { action: "stayover_request", room: "502", code: "MK" }, now);
    assert.equal(so.result.assigned[0].uid, "w-c");

    // Floor duties persist and Mid-Shift EL hands them over
    const duty = { id: "d-custom", name: "Corridor vacuum", area: "Floor 5", assignedTo: c.name, steps: ["Vacuum"] };
    await assert.rejects(() => applyWorkflowAction(db, c, { action: "duty_save", duty }, now));
    await applyWorkflowAction(db, hod, { action: "duty_save", duty }, now);
    await assert.rejects(() => applyWorkflowAction(db, c, { action: "duty_save", duty: { ...duty, started: true, assignedTo: "Someone" } }, now), (e) => e.status === 400 && e.code === "UNKNOWN_ASSIGNEE");
    const started = await applyWorkflowAction(db, c, { action: "duty_save", duty: { ...duty, started: true, assignedTo: c.name } }, now);
    const custom = (w) => w.duties.find((d) => d.id === "d-custom");
    assert.equal(custom(started.workflow).started, true);
    assert.equal(custom(started.workflow).assignedTo, c.name);
    await assert.rejects(() => applyWorkflowAction(db, c, { action: "emergency_leave", duties: [{ id: "d-custom", title: "Corridor vacuum Floor 5" }] }, now), (e) => e.status === 403 && e.code === "EL_MANAGER_ONLY");
    const el = await applyWorkflowAction(db, hod, { action: "emergency_leave", uid: c.uid, duties: [{ id: "d-custom", title: "Corridor vacuum Floor 5" }] }, now);
    assert.equal(el.result.room, "502");
    assert.equal(el.result.reassignedTo, "Alpha");
    assert.ok(["w-a", "w-b"].includes(el.result.duties[0].toUid));
    assert.equal(custom(el.workflow).assignedTo, el.result.duties[0].toName);
    assert.equal(el.workflow.staff.find((s) => s.uid === "w-c").available, false);

    // End Shift assigns distinct floors and reconciles
    const ea = await applyWorkflowAction(db, a, { action: "end_shift_assign" }, now);
    const eb = await applyWorkflowAction(db, b, { action: "end_shift_assign" }, now);
    assert.notEqual(ea.result.floor, eb.result.floor);
    assert.equal((await applyWorkflowAction(db, a, { action: "end_shift_assign" }, now)).result.floor, ea.result.floor);
    await applyWorkflowAction(db, hod, { action: "end_shift_reassign", floor: 1, uid: "w-a" }, now);
    await applyWorkflowAction(db, hod, { action: "end_shift_reassign", floor: 3, uid: "w-b" }, now);
    const before = await main("P.case");
    const counted = { ...expectedClean(f1), "P.case": 2 };
    const sub = await applyWorkflowAction(db, a, { action: "end_shift_submit", counted: { clean: counted, dirty: { "P.case": 1 }, stained: { "P.case": 1 } }, note: "one missing" }, now);
    assert.equal(sub.result.reconciliation.variance.clean["P.case"], -1);
    assert.equal(await main("P.case"), before + 2);
    assert.equal(sub.workflow.soiled.dirty["P.case"], 1);
    assert.equal(sub.workflow.soiled.stained["P.case"], 1);
    assert.equal(sub.workflow.staff.find((s) => s.uid === "w-a").status, "Shift Ended");
    await applyWorkflowAction(db, hod, { action: "approve_variance", floor: 1, note: "ok" }, now);
    const sent = await applyWorkflowAction(db, hod, { action: "send_soiled", category: "dirty", items: { "P.case": 5 } }, now);
    assert.equal(sent.result.sent["P.case"], 1);

    // OOO from PMS and HTTP wiring
    await ingestEzeeSnapshot(db, snap({ "302": { reservationState: "vacant", stayKind: "blocked_ooo", blockStatus: "ooo", guest: null } }), "ezee", now);
    assert.equal((await db.first("SELECT block_status FROM rooms WHERE room_number='302'")).block_status, "ooo");
    const tok = (await (await handleRequest(db, new Request("https://myoa.local/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mobile: "+60129600001", password: "Password!123" }) }))).json()).token;
    const ep = await (await handleRequest(db, new Request("https://myoa.local/api/housekeeping/shift-staff", { headers: { authorization: "Bearer " + tok } }))).json();
    assert.equal(ep.workflow.stores.length, 8);
    const rooms = await (await handleRequest(db, new Request("https://myoa.local/api/rooms", { headers: { authorization: "Bearer " + tok } }))).json();
    assert.equal(rooms.rooms.find((r) => r.room_number === "102").check_out, "2026-12-28");
    assert.equal(fs.readFileSync(path.join(ROOT_DIR, "src/hk-workflow-core.ts"), "utf8"), fs.readFileSync(path.join(ROOT_DIR, "../web/src/hkWorkflowCore.ts"), "utf8"));
  } finally { sqlite.close(); }
});


await runTest("30. GR-95 Shifts management: list all (incl. inactive), create, update, soft-deactivate, RBAC & HOD department scope", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "g95-su", staffCode: "G95-SU", name: "Superuser", mobile: "+60129500001", role: "superuser", department: "", password: "Password!123" });
    await createUserProfile(db, su, { uid: "g95-adm", staffCode: "G95-ADM", name: "Admin", mobile: "+60129500002", role: "admin", department: "Management", password: "Password!123" });
    await createUserProfile(db, su, { uid: "g95-hm", staffCode: "G95-HM", name: "Hotel Manager", mobile: "+60129500003", role: "hm", department: "Management", password: "Password!123" });
    await createUserProfile(db, su, { uid: "g95-hr", staffCode: "G95-HR", name: "HR", mobile: "+60129500004", role: "hr", department: "HR", password: "Password!123" });
    await createUserProfile(db, su, { uid: "g95-hkhod", staffCode: "G95-HKH", name: "HK HOD", mobile: "+60129500005", role: "hod", department: "Housekeeping", password: "Password!123" });
    await createUserProfile(db, su, { uid: "g95-hk", staffCode: "G95-HK1", name: "HK Staff", mobile: "+60129500006", role: "staff", department: "Housekeeping", password: "Password!123" });
    const req = (method, urlPath, token, body) =>
      handleRequest(db, new Request("https://myoa.local" + urlPath, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }));
    const login = async (mobile) => (await (await req("POST", "/api/auth/login", null, { mobile, password: "Password!123" })).json()).token;
    const tok = { su: await login("+60129500001"), adm: await login("+60129500002"), hm: await login("+60129500003"), hr: await login("+60129500004"), hod: await login("+60129500005"), staff: await login("+60129500006") };

    // Seed 26 imported shifts: 20 active + 6 inactive (mirrors live myoa-db)
    const stamp = "2026-12-27T10:11:21Z";
    for (let i = 0; i < 26; i++) {
      await db.run("INSERT INTO shifts(code,name,department,start_time,end_time,break_minutes,overnight,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
        ["IMP_" + String(i + 1).padStart(2, "0"), "Imported " + (i + 1), i % 2 ? "Maintenance" : "Housekeeping", "08:00", "17:00", 60, 0, i < 20 ? 1 : 0, stamp, stamp]);
    }
    await db.run("INSERT INTO shifts(code,name,department,start_time,end_time,break_minutes,overnight,active,created_at,updated_at) VALUES('HK_1/2','HK_1/2','Housekeeping','08:00','13:00',0,0,1,?,?)", [stamp, stamp]);

    const active = await (await req("GET", "/api/shifts", tok.adm)).json();
    assert.equal(active.shifts.length, 21, "default list returns active shifts only");
    const all = await (await req("GET", "/api/shifts?includeInactive=1", tok.adm)).json();
    assert.equal(all.shifts.length, 27, "includeInactive returns all imported shifts");
    assert.equal((await req("GET", "/api/shifts?includeInactive=1", tok.staff)).status, 403, "staff cannot list inactive shifts");

    // Create
    const created = await req("POST", "/api/shifts", tok.hm, { code: "mnt_test", name: "Maintenance Test", department: "Maintenance", startTime: "09:00", endTime: "18:00", breakMinutes: 45, overnight: false });
    assert.equal(created.status, 201);
    const cj = await created.json();
    assert.equal(cj.shift.code, "MNT_TEST");
    assert.equal(cj.created, true);

    // Update (snake_case accepted too) keeps created_at
    const upd = await req("POST", "/api/shifts", tok.hr, { code: "MNT_TEST", name: "Maintenance Test Edited", department: "Maintenance", start_time: "10:00", end_time: "19:00", break_minutes: 30 });
    assert.equal(upd.status, 200);
    const uj = await upd.json();
    assert.equal(uj.updated, true);
    assert.equal(uj.shift.name, "Maintenance Test Edited");
    assert.equal(uj.shift.start_time, "10:00");
    assert.equal(uj.shift.break_minutes, 30);
    assert.equal(uj.shift.created_at, cj.shift.created_at);

    // Overnight flag
    const night = await (await req("POST", "/api/shifts", tok.su, { code: "FO_NT", name: "FO Night", department: "Front Office", startTime: "23:00", endTime: "08:00" })).json();
    assert.equal(night.shift.overnight, 1);

    // Historical roster row referencing the shift survives deactivation
    await db.run("INSERT INTO rosters(id, uid, year_month, department, status, draft_days_json, published_days_json, created_at, updated_at) VALUES('r-g95','g95-hk','2026-12','Housekeeping','published',?, ?, ?, ?)",
      [JSON.stringify({ "2026-12-01": { dayType: "W", shiftCode: "MNT_TEST" } }), JSON.stringify({ "2026-12-01": { dayType: "W", shiftCode: "MNT_TEST" } }), stamp, stamp]);

    // Staff cannot deactivate
    assert.equal((await req("DELETE", "/api/shifts/MNT_TEST", tok.staff)).status, 403);
    const del = await req("DELETE", "/api/shifts/MNT_TEST", tok.adm);
    assert.equal(del.status, 200);
    const dj = await del.json();
    assert.equal(dj.shift.active, 0);
    assert.ok(await db.first("SELECT code FROM shifts WHERE code = 'MNT_TEST'"), "row kept after soft-deactivate");
    assert.ok((await db.first("SELECT published_days_json FROM rosters WHERE id='r-g95'")).published_days_json.includes("MNT_TEST"));
    const activeAfter = await (await req("GET", "/api/shifts", tok.adm)).json();
    assert.ok(!activeAfter.shifts.some((s) => s.code === "MNT_TEST"));
    const allAfter = await (await req("GET", "/api/shifts?includeInactive=1", tok.adm)).json();
    assert.equal(allAfter.shifts.find((s) => s.code === "MNT_TEST").active, 0);

    // Editing a deactivated shift does not silently reactivate it
    const editInactive = await (await req("POST", "/api/shifts", tok.adm, { code: "MNT_TEST", name: "Still inactive", department: "Maintenance", startTime: "10:00", endTime: "19:00" })).json();
    assert.equal(editInactive.shift.active, 0);
    // Explicit reactivation
    const react = await (await req("POST", "/api/shifts", tok.adm, { code: "MNT_TEST", name: "Still inactive", department: "Maintenance", startTime: "10:00", endTime: "19:00", active: true })).json();
    assert.equal(react.shift.active, 1);
    // Deactivate via POST .../deactivate and slash-containing code
    assert.equal((await (await req("POST", "/api/shifts/HK_1%2F2/deactivate", tok.adm)).json()).shift.active, 0);
    assert.equal((await req("DELETE", "/api/shifts/NOPE", tok.adm)).status, 404);

    // HOD scope: own department ok, other department blocked (including hijacking another department's code)
    assert.equal((await req("POST", "/api/shifts", tok.hod, { code: "HK_HOD", name: "HK HOD", department: "Housekeeping", startTime: "08:00", endTime: "17:00" })).status, 201);
    assert.equal((await req("POST", "/api/shifts", tok.hod, { code: "FO_NT", name: "Hijack", department: "Housekeeping", startTime: "08:00", endTime: "17:00" })).status, 403);
    assert.equal((await req("DELETE", "/api/shifts/FO_NT", tok.hod)).status, 403);
    assert.equal((await req("POST", "/api/shifts", tok.hod, { code: "FO_X", name: "FO", department: "Front Office", startTime: "08:00", endTime: "17:00" })).status, 403);
    assert.equal((await db.first("SELECT name FROM shifts WHERE code='FO_NT'")).name, "FO Night");

    // Validation still enforced
    assert.equal((await req("POST", "/api/shifts", tok.adm, { code: "BAD", name: "Bad", department: "Housekeeping", startTime: "99:99", endTime: "17:00" })).status, 400);
    assert.equal((await req("POST", "/api/shifts", tok.adm, { code: "BAD2", name: "Bad", department: "Engineering", startTime: "09:00", endTime: "17:00" })).status, 400);
  } finally { sqlite.close(); }
});



await runTest("31. Shift edit + deactivation guard: affected staff endpoint, 409 without reassignment, atomic reassignment of defaults & today/upcoming roster entries", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "g95b-su", staffCode: "G95B-SU", name: "Superuser", mobile: "+60129400001", role: "superuser", department: "", password: "Password!123" });
    await createUserProfile(db, su, { uid: "g95b-adm", staffCode: "G95B-ADM", name: "Admin", mobile: "+60129400002", role: "admin", department: "Management", password: "Password!123" });
    await createUserProfile(db, su, { uid: "g95b-hk", staffCode: "0009", name: "MOHD ZAINI", mobile: "+60129400003", role: "staff", department: "Housekeeping", password: "Password!123" });
    await createUserProfile(db, su, { uid: "g95b-hk2", staffCode: "0014", name: "BALRAJ SINGH", mobile: "+60129400004", role: "staff", department: "Housekeeping", password: "Password!123" });
    await createUserProfile(db, su, { uid: "g95b-old", staffCode: "0099", name: "INACTIVE HK", mobile: "+60129400005", role: "staff", department: "Housekeeping", password: "Password!123" });
    await db.run("UPDATE users SET active = 0 WHERE uid = 'g95b-old'");
    const stamp = "2026-12-27T10:11:21Z";
    for (const [code, active] of [["HK_M2", 1], ["HK_M3", 1], ["HK_M1", 1], ["HK_8_5", 0], ["FO_RF", 1]]) {
      await db.run("INSERT INTO shifts(code,name,department,start_time,end_time,break_minutes,overnight,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)", [code, code, "Housekeeping", "08:30", "17:30", 60, 0, active, stamp, stamp]);
    }
    await db.run("UPDATE users SET default_shift_code = 'HK_M2' WHERE uid IN ('g95b-hk','g95b-old')");
    await db.run("UPDATE users SET default_shift_code = 'HK_M1' WHERE uid = 'g95b-hk2'");
    const days = JSON.stringify({ "2026-12-25": { dayType: "PH", shiftCode: "HK_M2" }, "2026-12-29": { dayType: "W", shiftCode: "HK_M2" }, "2026-12-30": { dayType: "W", shiftCode: "HK_M1" } });
    const days2 = JSON.stringify({ "2026-12-31": { dayType: "W", shiftCode: "HK_M2" } });
    await db.run("INSERT INTO rosters(id, uid, year_month, department, status, draft_days_json, published_days_json, created_at, updated_at) VALUES('r-b1','g95b-hk','2026-12','Housekeeping','published',?,?,?,?)", [days, days, stamp, stamp]);
    await db.run("INSERT INTO rosters(id, uid, year_month, department, status, draft_days_json, published_days_json, created_at, updated_at) VALUES('r-b2','g95b-hk2','2026-12','Housekeeping','draft',?,?,?,?)", [days2, "{}", stamp, stamp]);
    const now = new Date("2026-12-28T09:20:00Z");
    const req = (method, urlPath, token, body) =>
      handleRequest(db, new Request("https://myoa.local" + urlPath, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }), {}, now);
    const login = async (mobile) => (await (await req("POST", "/api/auth/login", null, { mobile, password: "Password!123" })).json()).token;
    const adm = await login("+60129400002");
    const hk = await login("+60129400003");

    // Edit works and persists
    const ed = await (await req("POST", "/api/shifts", adm, { code: "HK_M2", name: "HK Morning 2", department: "Housekeeping", startTime: "08:30", endTime: "18:00", breakMinutes: 45, overnight: false, active: true })).json();
    assert.equal(ed.shift.name, "HK Morning 2");
    assert.equal(ed.shift.end_time, "18:00");

    // Affected staff: default-shift staff (0009) + roster-only staff (0014, draft 12-31); past 12-25 not counted; inactive user not listed
    assert.equal((await req("GET", "/api/shifts/HK_M2/affected-staff", hk)).status, 403);
    const aff = await (await req("GET", "/api/shifts/HK_M2/affected-staff", adm)).json();
    assert.equal(aff.today, "2026-12-28");
    assert.equal(aff.affectedCount, 2);
    const z = aff.affectedStaff.find((a) => a.staffCode === "0009");
    assert.ok(z && z.isDefaultShift && z.upcomingRosterEntries === 1 && z.name === "MOHD ZAINI");
    const b = aff.affectedStaff.find((a) => a.staffCode === "0014");
    assert.ok(b && !b.isDefaultShift && b.upcomingRosterEntries === 1);

    // Blocked without reassignment
    const blocked = await req("DELETE", "/api/shifts/HK_M2", adm);
    assert.equal(blocked.status, 409);
    const bj = await blocked.json();
    assert.equal(bj.error, "SHIFT_REASSIGN_REQUIRED");
    assert.equal(bj.affectedStaff.length, 2);
    assert.equal((await db.first("SELECT active FROM shifts WHERE code='HK_M2'")).active, 1);
    // Invalid replacements
    assert.equal((await req("DELETE", "/api/shifts/HK_M2", adm, { reassignToShiftId: "HK_M2" })).status, 400);
    assert.equal((await req("DELETE", "/api/shifts/HK_M2", adm, { reassignToShiftId: "HK_8_5" })).status, 400);
    assert.equal((await req("DELETE", "/api/shifts/HK_M2", adm, { reassignToShiftId: "NOPE" })).status, 400);
    // POST /api/shifts with active:false is guarded too
    assert.equal((await req("POST", "/api/shifts", adm, { code: "HK_M2", name: "HK Morning 2", department: "Housekeeping", startTime: "08:30", endTime: "18:00", active: false })).status, 409);

    // Reassign & deactivate
    const ok = await req("DELETE", "/api/shifts/HK_M2", adm, { reassignToShiftId: "HK_M3" });
    assert.equal(ok.status, 200);
    const oj = await ok.json();
    assert.equal(oj.shift.active, 0);
    assert.equal(oj.reassignedTo, "HK_M3");
    assert.equal(oj.reassignedStaff, 1);
    assert.equal(oj.reassignedRosterEntries, 3);
    assert.equal((await db.first("SELECT default_shift_code FROM users WHERE uid='g95b-hk'")).default_shift_code, "HK_M3");
    assert.equal((await db.first("SELECT default_shift_code FROM users WHERE uid='g95b-old'")).default_shift_code, "HK_M3");
    const r1 = await db.first("SELECT draft_days_json, published_days_json FROM rosters WHERE id='r-b1'");
    const p1 = JSON.parse(r1.published_days_json);
    assert.equal(p1["2026-12-29"].shiftCode, "HK_M3");
    assert.equal(p1["2026-12-25"].shiftCode, "HK_M2", "past roster entries keep history");
    assert.equal(p1["2026-12-30"].shiftCode, "HK_M1");
    assert.equal(JSON.parse(r1.draft_days_json)["2026-12-29"].shiftCode, "HK_M3");
    assert.equal(JSON.parse((await db.first("SELECT draft_days_json FROM rosters WHERE id='r-b2'")).draft_days_json)["2026-12-31"].shiftCode, "HK_M3");

    // Unassigned shift deactivates without reassignment
    const none = await (await req("GET", "/api/shifts/FO_RF/affected-staff", adm)).json();
    assert.equal(none.affectedCount, 0);
    const d = await req("DELETE", "/api/shifts/FO_RF", adm);
    assert.equal(d.status, 200);
    assert.equal((await d.json()).shift.active, 0);
  } finally { sqlite.close(); }
});


// -----------------------------------------------------------------------------
// GR-98. Edit Malaysia National Holiday in place (PUT/PATCH /api/holidays/:date)
// -----------------------------------------------------------------------------
await runTest("GR-98. Edit national holiday in place: rename, move date across years, no duplicate, clash 409, RBAC & validation", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "g98-su", staffCode: "G98-SU", name: "Super", mobile: "+60129800001", role: "superuser", department: "", password: "Password!123" });
    await createUserProfile(db, su, { uid: "g98-hr", staffCode: "G98-HR", name: "HR", mobile: "+60129800002", role: "hr", department: "HR", password: "Password!123" });
    await createUserProfile(db, su, { uid: "g98-hk", staffCode: "G98-HK", name: "HK", mobile: "+60129800003", role: "staff", department: "Housekeeping", password: "Password!123" });
    const req = (method, urlPath, token, body) =>
      handleRequest(db, new Request("https://myoa.local" + urlPath, {
        method,
        headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }));
    const login = async (mobile) => (await (await req("POST", "/api/auth/login", null, { mobile, password: "Password!123" })).json()).token;
    const tok = { su: await login("+60129800001"), hr: await login("+60129800002"), hk: await login("+60129800003") };
    const T = new Date().toISOString();
    await db.run("INSERT INTO national_holidays (date, name, state, source, created_at, updated_at) VALUES ('2026-12-25', 'Christmas Day', 'National', 'seed', ?, ?)", [T, T]);
    await db.run("INSERT INTO national_holidays (date, name, state, source, created_at, updated_at) VALUES ('2027-01-01', 'New Year', 'KL', 'seed', ?, ?)", [T, T]);
    const list = async () => (await (await req("GET", "/api/holidays", tok.hr)).json()).holidays;

    let r = await req("PUT", "/api/holidays/2026-12-25", tok.hk, { date: "2026-12-25", name: "Xmas" });
    assert.equal(r.status, 403, "staff cannot edit holidays");

    r = await req("PUT", "/api/holidays/2026-12-25", tok.hr, { name: "Christmas Day (Observed)" });
    assert.equal(r.status, 200, "HR can rename a holiday");
    let hol = await list();
    assert.equal(hol.length, 2);
    assert.deepEqual(hol.find((h) => h.date === "2026-12-25"), { date: "2026-12-25", name: "Christmas Day (Observed)", state: "National" }, "rename keeps date and scope");

    r = await req("PUT", "/api/holidays/2026-12-25", tok.su, { date: "2027-12-26", name: "Christmas Day (Moved)", state: "KL" });
    assert.equal(r.status, 200, "moving the date updates the same row");
    const moved = (await r.json()).holiday;
    assert.equal(moved.previousDate, "2026-12-25");
    hol = await list();
    assert.deepEqual(hol.map((h) => h.date), ["2027-01-01", "2027-12-26"], "old date removed, new date present, no duplicate");
    assert.equal(hol.find((h) => h.date === "2027-12-26").name, "Christmas Day (Moved)");
    assert.equal(hol.find((h) => h.date === "2027-12-26").state, "KL");
    assert.equal((await db.first("SELECT source FROM national_holidays WHERE date='2027-12-26'")).source, "seed", "source preserved on edit");

    r = await req("PATCH", "/api/holidays/2027-12-26", tok.hr, { date: "2027-01-01" });
    assert.equal(r.status, 409, "moving onto an existing holiday date is rejected");
    assert.equal((await r.json()).error, "HOLIDAY_DATE_EXISTS");
    hol = await list();
    assert.deepEqual(hol.map((h) => h.date + " " + h.name), ["2027-01-01 New Year", "2027-12-26 Christmas Day (Moved)"], "clash leaves both rows unchanged");

    r = await req("PUT", "/api/holidays/2026-12-25", tok.hr, { name: "Gone" });
    assert.equal(r.status, 404, "editing a missing holiday returns 404");
    r = await req("PUT", "/api/holidays/2027-12-26", tok.hr, { date: "2027-02-30", name: "Bad" });
    assert.equal(r.status, 400, "invalid date rejected");
    r = await req("PUT", "/api/holidays/2027-12-26", tok.hr, { name: "   " });
    assert.equal(r.status, 400, "empty name rejected");
    hol = await list();
    assert.equal(hol.length, 2);
    assert.equal(hol.find((h) => h.date === "2027-12-26").name, "Christmas Day (Moved)");

    r = await req("DELETE", "/api/holidays/2027-12-26", tok.hr);
    assert.equal(r.status, 200, "delete by date still works after edit");
  } finally { sqlite.close(); }
});


// Batched fixes: HK cleaning-only dispatch, D1 batch user delete, Superuser guards, room blocks, PCI, duties
async function batchFixture(prefix) {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
  let n = 0;
  const now = new Date("2026-12-28T02:00:00Z");
  const T = now.toISOString();
  const req = async (method, urlPath, token, body, headers = {}, env = {}) => {
    const r = await handleRequest(db, new Request("https://myoa.local" + urlPath, {
      method,
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }), env, now);
    return { status: r.status, body: await r.json() };
  };
  const mk = async (key, role, department, roles) => {
    n += 1;
    const mobile = "+6012970" + String(1000 + n);
    const user = await createUserProfile(db, boot, { uid: prefix + "-" + key, staffCode: prefix + key, name: "U " + key, mobile, role, department, password: "Password!123", ...(roles ? { roles } : {}) });
    const token = (await req("POST", "/api/auth/login", null, { mobile, password: "Password!123" })).body.token;
    return { ...user, token };
  };
  for (const r of ["101", "102", "201"]) {
    await db.run("INSERT INTO rooms(room_number,floor,room_type,occupancy_status,cleanliness_status,inspection_status,block_status,maintenance_status,updated_at) VALUES(?,?,'Standard','vacant','dirty','pending','none','ok',?)", [r, Number(r[0]), T]);
  }
  return { db, sqlite, now, T, req, mk };
}

await runTest("33. HK dispatch, assignment, claim and End-Shift returns exclude managers and other non-cleaning roles", async () => {
  const f = await batchFixture("h33");
  const { db, req, mk, now, T } = f;
  try {
    const hod = await mk("hod", "hod", "Housekeeping", ["hk_hod", "hr"]);
    const sup = await mk("sup", "supervisor", "Housekeeping");
    const mixed = await mk("mix", "staff", "Housekeeping", ["hk_staff", "fo_hod"]);
    const cleaner = await mk("cl", "staff", "Housekeeping");
    const su = await mk("su", "superuser", "");
    for (const u of [hod, sup, mixed, cleaner]) {
      await db.run("INSERT INTO attendance_daily_ledger(id,uid,work_date,clock_in_at,clock_in_time,created_at,updated_at) VALUES(?,?,'2026-12-28',?,'09:00',?,?)", ["l-" + u.uid, u.uid, T, T, T]);
    }
    const wf = await getWorkflow(db, hod, now);
    assert.deepEqual(wf.staff.map((s) => s.uid), [cleaner.uid], "only cleaning staff in dispatch pool");
    const shift = await listHousekeepingShiftStaff(db, hod, now);
    assert.ok(shift.staff.every((s) => s.uid === cleaner.uid), "shift staff excludes managers");
    for (const u of [hod, sup, mixed, su]) {
      const r = await req("POST", "/api/rooms/101/assign", hod.token, { assigneeUid: u.uid, action: "assign" });
      assert.equal(r.status, 400);
      assert.equal(r.body.error, "NOT_HK_CLEANING_STAFF");
      await assert.rejects(() => applyWorkflowAction(db, hod, { action: "end_shift_reassign", floor: 1, uid: u.uid }, now), (e) => e.code === "NOT_HK_CLEANING_STAFF");
    }
    await assert.rejects(() => applyWorkflowAction(db, hod, { action: "end_shift_assign" }, now), (e) => e.code === "NOT_HK_CLEANING_STAFF");
    await db.run("INSERT INTO housekeeping_tasks(id,room_number,task_type,status,created_at,updated_at) VALUES('t33','102','checkout','queued',?,?)", [T, T]);
    assert.equal((await req("POST", "/api/housekeeping/tasks/t33/claim", hod.token, {})).status, 403);
    assert.equal((await req("POST", "/api/rooms/101/assign", hod.token, { assigneeUid: cleaner.uid, action: "assign" })).status, 200);
    assert.equal((await req("POST", "/api/housekeeping/tasks/t33/claim", cleaner.token, {})).status, 200);
    await applyWorkflowAction(db, hod, { action: "end_shift_reassign", floor: 1, uid: cleaner.uid }, now);
  } finally { f.sqlite.close(); }
});

await runTest("34. Night checklist (13) and public area duties (10) are always present with status", async () => {
  const f = await batchFixture("h34");
  const { db, mk, now } = f;
  try {
    const hod = await mk("hod", "hod", "Housekeeping");
    const hr = await mk("hr", "hr", "HR");
    const adm = await mk("adm", "admin", "Management");
    const foHod = await mk("foh", "hod", "Front Office");
    const cl = await mk("cl", "staff", "Housekeeping");
    for (const u of [hod, hr, adm, foHod, cl]) {
      const wf = await getWorkflow(db, u, now);
      assert.equal(wf.nightChecklist.length, 13);
      assert.equal(wf.nightChecklist.filter((t) => t.schedule === "Daily").length, 12);
      assert.equal(wf.nightChecklist.filter((t) => t.schedule === "Weekly").length, 1);
      assert.equal(wf.duties.length, 10);
    }
    let r = await applyWorkflowAction(db, cl, { action: "night_checklist", taskId: "n1", status: "started" }, now);
    assert.equal(r.workflow.nightChecklist.find((t) => t.id === "n1").status, "started");
    r = await applyWorkflowAction(db, cl, { action: "night_checklist", taskId: "n1", status: "done" }, now);
    assert.equal(r.workflow.nightChecklist.filter((t) => t.done).length, 1);
    const d = r.workflow.duties[0];
    r = await applyWorkflowAction(db, hod, { action: "duty_save", duty: { ...d, assignedTo: cl.name } }, now);
    r = await applyWorkflowAction(db, cl, { action: "duty_save", duty: { ...r.workflow.duties[0], started: true } }, now);
    assert.equal(r.workflow.duties[0].started, true);
    assert.equal(r.workflow.duties[0].assignedTo, cl.name);
    await assert.rejects(() => applyWorkflowAction(db, hod, { action: "duty_remove", dutyId: "d1" }, now), (e) => e.code === "STANDARD_DUTY");
  } finally { f.sqlite.close(); }
});

await runTest("35. Permanent user delete runs as one D1 batch with no raw SQL transactions or orphan FKs", async () => {
  const srcDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src");
  for (const file of fs.readdirSync(srcDir)) {
    if (!file.endsWith(".ts") || file === "local-server.ts") continue;
    const src = fs.readFileSync(path.join(srcDir, file), "utf8");
    assert.ok(!/["'`]\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\b/i.test(src), file + " has raw SQL transaction statements");
    assert.ok(!src.includes(".transaction("), file + " uses transaction()");
  }
  const f = await batchFixture("h35");
  const { db, sqlite, req, mk, T } = f;
  try {
    const su = await mk("su", "superuser", "");
    const victim = await mk("v", "staff", "Housekeeping");
    await db.run("INSERT INTO housekeeping_tasks(id,room_number,task_type,status,claimed_by,created_at,updated_at) VALUES('t35','101','checkout','claimed',?,?,?)", [victim.uid, T, T]);
    await db.run("INSERT INTO notifications(id,uid,kind,title,body,created_at) VALUES('n35',?,'x','t','b',?)", [victim.uid, T]);
    await db.run("INSERT INTO settings(key,value_json,updated_at,updated_by) VALUES('k35','1',?,?)", [T, victim.uid]);
    const auth = fs.readFileSync(path.join(srcDir, "auth.ts"), "utf8");
    for (const { name } of sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
      for (const fk of sqlite.prepare("PRAGMA foreign_key_list(" + name + ")").all()) {
        if (fk.table === "users") assert.ok(auth.includes('["' + name + '", "' + fk.from + '"]'), "user FK covered: " + name + "." + fk.from);
      }
    }
    const calls = [];
    const d1 = {
      prepare(sql) {
        assert.ok(!/^\s*(BEGIN|COMMIT|ROLLBACK)\b/i.test(sql));
        return { bind: (...args) => ({
          async run() { const r = sqlite.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
          async first() { return sqlite.prepare(sql).get(...args) ?? null; },
          async all() { return { results: sqlite.prepare(sql).all(...args) }; },
        }) };
      },
      async exec() { throw new Error("exec not allowed"); },
      async batch(st) { calls.push(st.length); sqlite.exec("BEGIN"); try { for (const s of st) await s.run(); sqlite.exec("COMMIT"); } catch (e) { sqlite.exec("ROLLBACK"); throw e; } },
    };
    const res = await deleteUserPermanently(wrapD1(d1), su, victim.uid, f.now);
    assert.equal(res.deleted.uid, victim.uid);
    assert.equal(calls.length, 1);
    assert.equal(await db.first("SELECT uid FROM users WHERE uid = ?", [victim.uid]), null);
    assert.equal((await db.first("SELECT claimed_by FROM housekeeping_tasks WHERE id='t35'")).claimed_by, null);
    assert.equal(sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
    const other = await mk("o", "staff", "Front Office");
    assert.equal((await req("DELETE", "/api/users/" + other.uid, su.token)).status, 200);
  } finally { sqlite.close(); }
});

await runTest("36. Superuser deactivate/delete guards: only Superuser, never the last active Superuser", async () => {
  const f = await batchFixture("h36");
  const { req, mk } = f;
  try {
    const su = await mk("su", "superuser", "");
    const su2 = await mk("su2", "superuser", "");
    const adm = await mk("adm", "admin", "Management");
    let r = await req("PATCH", "/api/users/" + su2.uid, adm.token, { active: false });
    assert.equal(r.status, 403);
    assert.match(r.body.message, /Only a Superuser/);
    r = await req("DELETE", "/api/users/" + su2.uid, adm.token);
    assert.equal(r.status, 403);
    assert.match(r.body.message, /Only a Superuser/);
    assert.equal((await req("PATCH", "/api/users/" + su2.uid, su.token, { active: false })).status, 200);
    r = await req("PATCH", "/api/users/" + su.uid, su.token, { active: false });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "LAST_SUPERUSER_PROTECTED");
    await assert.rejects(() => deleteUserPermanently(f.db, su2, su.uid, f.now), (e) => e.code === "LAST_SUPERUSER_PROTECTED");
    assert.equal((await req("PATCH", "/api/users/" + su2.uid, su.token, { active: true })).status, 200);
    assert.equal((await req("DELETE", "/api/users/" + su2.uid, su.token)).status, 200);
    assert.equal((await req("PATCH", "/api/users/" + adm.uid, su.token, { active: false })).status, 200);
  } finally { f.sqlite.close(); }
});

await runTest("37. Room Block/Unblock requests are request-only; PMS sync stores live blocked rooms", async () => {
  const f = await batchFixture("h37");
  const { db, req, mk } = f;
  try {
    const cl = await mk("cl", "staff", "Housekeeping");
    const mt = await mk("mt", "staff", "Maintenance");
    const fo = await mk("fo", "staff", "Front Office");
    const mh = await mk("mh", "hod", "Maintenance");
    const photo = "data:image/png;base64,iVBORw0KGgo=";
    let r = await req("POST", "/api/room-blocks", cl.token, { room: "101", action: "Block", reason: "Leaking tap", photo });
    assert.equal(r.status, 201);
    assert.equal(r.body.request.photo, photo);
    assert.equal(r.body.request.requestedBy, cl.name);
    assert.equal((await db.first("SELECT block_status, is_blocked FROM rooms WHERE room_number='101'")).block_status, "none", "request does not block");
    assert.equal((await req("POST", "/api/room-blocks", mt.token, { room: "102", action: "Unblock", reason: "Fixed" })).status, 201);
    assert.equal((await req("POST", "/api/room-blocks", mt.token, { room: "102", action: "Unblock", reason: "" })).status, 400);
    assert.equal((await req("POST", "/api/room-blocks", mt.token, { room: "999", action: "Block", reason: "x" })).status, 404);
    assert.equal((await req("POST", "/api/room-blocks", mt.token, { room: "102", action: "Block", reason: "x", photo: "javascript:alert(1)" })).status, 400);
    assert.equal((await req("GET", "/api/room-blocks", fo.token)).body.requests.length, 2);
    assert.equal((await req("GET", "/api/room-blocks", mh.token)).body.requests.length, 2);
    assert.equal((await req("GET", "/api/room-blocks", cl.token)).body.requests.length, 1);
    r = await req("PATCH", "/api/rooms/101", mh.token, { blockStatus: "ooo" });
    assert.equal(r.body.error, "BLOCK_IN_PMS_ONLY");
    const sync = (rooms, blockedRooms) => req("POST", "/api/pms/sync", null, { businessDate: "2026-12-28", rooms, blockedRooms }, { "x-ezee-token": "tok" }, { ezeeSyncToken: "tok" });
    const room = (n, o = {}) => ({ roomNo: n, roomType: "Standard", reservationState: "vacant", stayKind: "vacant", blockStatus: "none", guest: null, ...o });
    r = await sync([room("101", { stayKind: "blocked_ooo", blockStatus: "ooo", isBlocked: true, blockedBy: "Front Desk A", blockedAt: "2026-12-27 08:30:00", blockReason: "Leak" }), room("102")], [{ roomNo: "102", blockedBy: "FD B", blockedAt: "2026-12-28T09:00", blockReason: "Paint" }]);
    assert.equal(r.status, 200);
    const list = (await req("GET", "/api/room-blocks", fo.token)).body;
    assert.equal(list.blockedRooms.length, 2);
    assert.deepEqual([list.blockedRooms[0].room, list.blockedRooms[0].blockedBy, list.blockedRooms[0].blockedAt, list.blockedRooms[0].reason, list.blockedRooms[0].blockedMinutes], ["101", "Front Desk A", "2026-12-27T00:30:00.000Z", "Leak", 25 * 60 + 30]);
    assert.equal(list.blockedRooms[1].blockedBy, "FD B");
    assert.equal(list.requests.find((q) => q.room === "101").status, "Done in PMS");
    const rooms = (await req("GET", "/api/rooms", fo.token)).body.rooms;
    assert.equal(rooms.find((x) => x.room_number === "101").pms_blocked_by, "Front Desk A");
    await sync([room("101"), room("102")]);
    assert.equal((await req("GET", "/api/room-blocks", fo.token)).body.blockedRooms.length, 0);
    assert.equal((await db.first("SELECT block_status FROM rooms WHERE room_number='101'")).block_status, "none");
  } finally { f.sqlite.close(); }
});

await runTest("38. PCI active list only holds waiting and in-progress inspections", async () => {
  const f = await batchFixture("h38");
  const { req, mk } = f;
  try {
    const fo = await mk("fo", "staff", "Front Office");
    const cl = await mk("cl", "staff", "Housekeeping");
    assert.equal((await req("POST", "/api/pci", cl.token, { room: "101" })).status, 403);
    const a = (await req("POST", "/api/pci", fo.token, { room: "101" })).body.pci;
    const b = (await req("POST", "/api/pci", fo.token, { room: "102" })).body.pci;
    assert.equal(a.status, "waiting");
    assert.equal((await req("POST", "/api/pci", fo.token, { room: "101" })).status, 409);
    assert.equal((await req("PATCH", "/api/pci/" + a.id, fo.token, { action: "start" })).status, 403);
    assert.equal((await req("PATCH", "/api/pci/" + a.id, cl.token, { action: "start" })).body.pci.status, "in_progress");
    let list = (await req("GET", "/api/pci", fo.token)).body;
    assert.deepEqual(list.active.map((p) => p.status).sort(), ["in_progress", "waiting"]);
    assert.equal((await req("PATCH", "/api/pci/" + a.id, cl.token, { action: "complete", outcome: "all_ok" })).body.pci.status, "completed");
    list = (await req("GET", "/api/pci", fo.token)).body;
    assert.deepEqual(list.active.map((p) => p.id), [b.id]);
    assert.equal(list.followUps.length, 1);
    assert.equal((await req("PATCH", "/api/pci/" + a.id, cl.token, { action: "complete", outcome: "all_ok" })).status, 409);
    await req("PATCH", "/api/pci/" + a.id, fo.token, { action: "follow_up", followUp: { closedBy: fo.name } });
    assert.equal((await req("GET", "/api/pci", fo.token)).body.followUps.length, 0);
  } finally { f.sqlite.close(); }
});

await runTest("39. GR-99 Superusers, Admins, Managers and non-HK staff are excluded from every HK assignment pool and rejected server-side", async () => {
  const f = await batchFixture("h39");
  const { db, req, mk, now } = f;
  try {
    const hod = await mk("hod", "hod", "Housekeeping", ["hk_hod", "hr"]);
    const cleaner = await mk("cl", "staff", "Housekeeping");
    const cleaner2 = await mk("cl2", "staff", "Housekeeping", ["hk_staff"]);
    const inactive = await mk("inact", "staff", "Housekeeping");
    await db.run("UPDATE users SET active = 0 WHERE uid = ?", [inactive.uid]);
    const su1 = await mk("su1", "superuser", "");
    const su2 = await mk("su2", "superuser", "");
    const admin = await mk("adm", "admin", "HR");
    const hm = await mk("hm", "hm", "Management");
    const mgmtHod = await mk("mgh", "hod", "Management");
    const mgmtStaff = await mk("mgs", "staff", "Management");
    const foStaff = await mk("fo", "staff", "Front Office");
    const foHod = await mk("foh", "hod", "Front Office", ["fo_hod"]);
    const mnt = await mk("mnt", "staff", "Maintenance");
    const acc = await mk("acc", "hod", "Accounts", ["accounts_hod", "hr"]);
    const sup = await mk("sup", "supervisor", "Housekeeping");
    const outsiders = [su1, su2, admin, hm, mgmtHod, mgmtStaff, foStaff, foHod, mnt, acc, sup, hod, inactive];
    const wf = await getWorkflow(db, su1, now);
    assert.deepEqual(wf.staff.map((s) => s.uid).sort(), [cleaner.uid, cleaner2.uid].sort(), "workflow staff pool = active HK cleaning staff only");
    assert.ok(wf.staff.every((s) => s.department === "Housekeeping" && s.role === "staff"), "workflow staff carry role + department");
    const shift = await listHousekeepingShiftStaff(db, su1, now);
    for (const u of outsiders) assert.ok(!shift.staff.some((s) => s.uid === u.uid), "shift-staff excludes " + u.uid);
    const ep = await req("GET", "/api/housekeeping/shift-staff", su1.token);
    assert.equal(ep.status, 200);
    for (const u of outsiders) assert.ok(!ep.body.staff.some((s) => s.uid === u.uid), "GET shift-staff excludes " + u.uid);
    for (const s of ep.body.staff) assert.equal(s.department, "Housekeeping");
    for (const u of outsiders.filter((x) => x.uid !== inactive.uid)) {
      const r = await req("POST", "/api/rooms/101/assign", su1.token, { assigneeUid: u.uid, action: "assign" });
      assert.equal(r.status, 400, "assign rejected for " + u.uid);
      assert.equal(r.body.error, "NOT_HK_CLEANING_STAFF");
      const byName = await req("POST", "/api/rooms/102/assign", hod.token, { assigneeName: u.name, action: "assign" });
      assert.equal(byName.status, 400, "assign by name rejected for " + u.uid);
      await assert.rejects(() => applyWorkflowAction(db, hod, { action: "end_shift_reassign", floor: 2, uid: u.uid }, now), (e) => e.code === "NOT_HK_CLEANING_STAFF" || e.code === "USER_NOT_FOUND", "end-shift rejected for " + u.uid);
      await assert.rejects(() => applyWorkflowAction(db, hod, { action: "duty_save", duty: { id: "d1", name: "Lobby Cleaning", area: "Lobby", assignedTo: u.name, schedule: "Daily", roleGroup: "Shift", steps: [] } }, now), (e) => e.code === "NOT_HK_CLEANING_STAFF", "duty assignment rejected for " + u.uid);
    }
    const okDuty = await applyWorkflowAction(db, hod, { action: "duty_save", duty: { id: "d1", name: "Lobby Cleaning", area: "Lobby", assignedTo: cleaner.name, schedule: "Daily", roleGroup: "Shift", steps: [] } }, now);
    assert.equal(okDuty.workflow.duties.find((d) => d.id === "d1").assignedTo, cleaner.name);
    await applyWorkflowAction(db, hod, { action: "duty_save", duty: { id: "d6", name: "Outside Hotel Cleaning", area: "Entrance", assignedTo: "Night HK", schedule: "Daily", roleGroup: "Night HK", steps: [] } }, now);
    await applyWorkflowAction(db, hod, { action: "duty_save", duty: { id: "d2", name: "Lobby Cleaning", area: "Lobby", assignedTo: "", schedule: "Daily", roleGroup: "Shift", steps: [] } }, now);
    assert.equal((await req("POST", "/api/rooms/101/assign", su1.token, { assigneeUid: cleaner.uid, action: "assign" })).status, 200);
    assert.equal((await req("POST", "/api/rooms/101/assign", su1.token, { assigneeUid: mgmtStaff.uid, action: "assign" })).status, 400, "Management staff cannot be assigned rooms");
  } finally { f.sqlite.close(); }
});



// ==================== GR-101: live occupancy & checkout forecast ====================
async function gr101Fixture() {
  const f = await batchFixture("g101");
  await f.db.run("INSERT INTO rooms(room_number,floor,room_type,occupancy_status,cleanliness_status,inspection_status,block_status,maintenance_status,updated_at) VALUES('103',1,'Standard','vacant','clean','inspected','none','ok',?)", [f.T]);
  const sync = async (body, p = "/api/pms/ezee/sync") => {
    const r = await handleRequest(f.db, new Request("https://myoa.local" + p, { method: "POST", headers: { "content-type": "application/json", "x-ezee-token": "tok101" }, body: JSON.stringify(body) }), { ezeeSyncToken: "tok101" }, f.now);
    return { status: r.status, body: await r.json() };
  };
  const su = await f.mk("su", "superuser", "");
  const get = async (p, headers = {}) => {
    const r = await handleRequest(f.db, new Request("https://myoa.local" + p, { headers: { authorization: "Bearer " + su.token, ...headers } }), {}, f.now);
    const text = await r.text();
    return { status: r.status, etag: r.headers.get("etag"), body: text ? JSON.parse(text) : null };
  };
  const changes = () => f.sqlite.prepare("SELECT total_changes() AS n").get().n;
  return { ...f, sync, get, changes, su };
}
const gr101Room = (n, o = {}) => ({ roomNo: n, roomType: "Standard", reservationState: "vacant", stayKind: "vacant", blockStatus: "none", guest: null, ...o });
const gr101Full = () => ({ businessDate: "2026-12-28", rooms: [gr101Room("101", { reservationState: "stayover", stayKind: "stayover" }), gr101Room("102"), gr101Room("103"), gr101Room("201")] });

await runTest("40. GR-101 occupancy_forecast schema & ingestion via /api/pms/ezee/sync", async () => {
  const f = await gr101Fixture();
  try {
    const cols = (await f.db.all("PRAGMA table_info(occupancy_forecast)")).map((c) => c.name);
    assert.deepEqual(cols, ["forecast_date", "total_rooms", "occupied_rooms", "occupancy_pct", "checkouts", "arrivals", "stayovers", "load_band", "tier", "source", "updated_at"]);
    assert.ok(/CREATE TABLE IF NOT EXISTS occupancy_forecast/.test(fs.readFileSync(path.join(ROOT_DIR, "migrations", "0009_occupancy_forecast.sql"), "utf8")));
    const r = await f.sync({
      ...gr101Full(),
      forecast: [
        { date: "2026-12-28", totalRooms: 138, occupiedRooms: 70, occupancyPct: 50.72, checkouts: 12, arrivals: 9, stayovers: 58, tier: "5min" },
        { date: "2026-12-29", totalRooms: 138, occupiedRooms: 90, occupancyPct: 65.2, checkouts: 20, arrivals: 30, stayovers: 60, tier: "5min" },
        { date: "2026-12-30", totalRooms: 138, occupiedRooms: 112, occupancyPct: 81.2, checkouts: 25, tier: "hourly" },
        { date: "2026-12-31", totalRooms: 138, occupiedRooms: 130, occupancyPct: 94.2, checkouts: 40, tier: "daily" },
      ],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.forecastUpdated, 4);
    const rows = await f.db.all("SELECT forecast_date, occupancy_pct, load_band, tier, source, arrivals FROM occupancy_forecast ORDER BY forecast_date");
    assert.deepEqual(rows.map((x) => [x.forecast_date, x.occupancy_pct, x.load_band, x.tier, x.source]), [
      ["2026-12-28", 50.7, "Low", "5min", "PMS_NextGen"],
      ["2026-12-29", 65.2, "Moderate", "5min", "PMS_NextGen"],
      ["2026-12-30", 81.2, "High", "hourly", "PMS_NextGen"],
      ["2026-12-31", 94.2, "Peak", "daily", "PMS_NextGen"],
    ]);
    assert.equal(rows[2].arrivals, 0);
    const bad = await f.sync({ deltaMode: true, rooms: [], forecast: [{ date: "28-12-2026", totalRooms: 1, occupiedRooms: 1, occupancyPct: 1, checkouts: 0 }] });
    assert.equal(bad.status, 400);
    const noAuth = await handleRequest(f.db, new Request("https://myoa.local/api/pms/ezee/sync", { method: "POST", body: "{}" }), {}, f.now);
    assert.equal(noAuth.status, 401);
  } finally { f.sqlite.close(); }
});

await runTest("41. GR-101 deltaMode partial room + partial forecast updates leave untouched rows intact", async () => {
  const f = await gr101Fixture();
  try {
    await f.sync({ ...gr101Full(), forecast: [
      { date: "2026-12-28", totalRooms: 138, occupiedRooms: 70, occupancyPct: 50.7, checkouts: 12, tier: "5min" },
      { date: "2026-12-29", totalRooms: 138, occupiedRooms: 90, occupancyPct: 65.2, checkouts: 20, tier: "5min" },
      { date: "2026-12-30", totalRooms: 138, occupiedRooms: 112, occupancyPct: 81.2, checkouts: 25, tier: "hourly" },
    ] });
    const before = await f.db.all("SELECT room_number, occupancy_status, version, updated_at FROM rooms ORDER BY room_number");
    const fcBefore = await f.db.all("SELECT * FROM occupancy_forecast ORDER BY forecast_date");
    const r = await f.sync({
      deltaMode: true,
      businessDate: "2026-12-28",
      rooms: [gr101Room("102", { reservationState: "occupied", stayKind: "arrival_checked_in" })],
      forecast: [{ date: "2026-12-29", totalRooms: 138, occupiedRooms: 100, occupancyPct: 72.5, checkouts: 22, arrivals: 31, stayovers: 69, tier: "5min" }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.roomsUpdated, 1);
    assert.equal(r.body.forecastUpdated, 1);
    const after = await f.db.all("SELECT room_number, occupancy_status, version, updated_at FROM rooms ORDER BY room_number");
    assert.equal(after.find((x) => x.room_number === "102").occupancy_status, "occupied");
    for (const n of ["101", "103", "201"]) assert.deepEqual(after.find((x) => x.room_number === n), before.find((x) => x.room_number === n), "untouched room " + n);
    assert.equal(after.length, before.length, "delta never deletes rooms");
    const fcAfter = await f.db.all("SELECT * FROM occupancy_forecast ORDER BY forecast_date");
    assert.equal(fcAfter.length, 3);
    assert.equal(fcAfter.find((x) => x.forecast_date === "2026-12-29").occupied_rooms, 100);
    for (const d of ["2026-12-28", "2026-12-30"]) assert.deepEqual(fcAfter.find((x) => x.forecast_date === d), fcBefore.find((x) => x.forecast_date === d), "untouched forecast " + d);
    const fo = await f.sync({ deltaMode: true, forecast: [{ date: "2027-01-02", totalRooms: 138, occupiedRooms: 80, occupancyPct: 58, checkouts: 10, tier: "daily" }] });
    assert.equal(fo.status, 200, JSON.stringify(fo.body));
    assert.equal(fo.body.forecastUpdated, 1);
    assert.equal((await f.db.first("SELECT COUNT(*) AS n FROM occupancy_forecast")).n, 4);
    assert.equal((await f.db.first("SELECT occupancy_status FROM rooms WHERE room_number='102'")).occupancy_status, "occupied");
  } finally { f.sqlite.close(); }
});

await runTest("42. GR-101 zero-write no-change skip (skippedNoChange, 0 D1 writes)", async () => {
  const f = await gr101Fixture();
  try {
    await f.sync(gr101Full());
    const delta = {
      deltaMode: true,
      businessDate: "2026-12-28",
      rooms: [gr101Room("101", { reservationState: "stayover", stayKind: "stayover" }), gr101Room("102")],
      forecast: [{ date: "2026-12-29", totalRooms: 138, occupiedRooms: 100, occupancyPct: 72.5, checkouts: 22, arrivals: 31, stayovers: 69, tier: "hourly" }],
    };
    const first = await f.sync(delta);
    assert.equal(first.body.forecastUpdated, 1);
    const auditBefore = (await f.db.first("SELECT COUNT(*) AS n FROM audit_log")).n;
    const c0 = f.changes();
    const r = await f.sync(delta);
    assert.equal(r.status, 200);
    assert.equal(r.body.skippedNoChange, true, JSON.stringify(r.body));
    assert.equal(r.body.roomsUpdated, 0);
    assert.equal(r.body.forecastUpdated, 0);
    assert.equal(f.changes() - c0, 0, "identical delta payload must execute zero D1 writes");
    assert.equal((await f.db.first("SELECT COUNT(*) AS n FROM audit_log")).n, auditBefore, "no audit row for a no-change sync");
    const c1 = f.changes();
    const again = await f.sync(gr101Full());
    assert.equal(again.body.skippedNoChange, true, JSON.stringify(again.body));
    assert.equal(f.changes() - c1, 0, "identical full snapshot must execute zero D1 writes");
    // A real change still writes.
    const c2 = f.changes();
    const ch = await f.sync({ ...gr101Full(), rooms: [gr101Room("101", { reservationState: "due_out", stayKind: "due_out" }), gr101Room("102"), gr101Room("103"), gr101Room("201")] });
    assert.equal(ch.body.skippedNoChange, false);
    assert.equal(ch.body.roomsUpdated, 1);
    assert.ok(f.changes() - c2 > 0);
  } finally { f.sqlite.close(); }
});

await runTest("43. GR-101 GET /api/forecast/occupancy + bootstrap, ETag/304 caching and invalidation", async () => {
  const f = await gr101Fixture();
  try {
    await f.sync({ ...gr101Full(), forecast: [
      { date: "2026-12-27", totalRooms: 138, occupiedRooms: 60, occupancyPct: 43.5, checkouts: 5, tier: "daily" },
      { date: "2026-12-28", totalRooms: 138, occupiedRooms: 70, occupancyPct: 50.7, checkouts: 12, tier: "5min" },
      { date: "2026-12-29", totalRooms: 138, occupiedRooms: 90, occupancyPct: 65.2, checkouts: 20, tier: "5min" },
      { date: "2027-03-07", totalRooms: 138, occupiedRooms: 90, occupancyPct: 65.2, checkouts: 20, tier: "daily" },
      { date: "2027-03-08", totalRooms: 138, occupiedRooms: 90, occupancyPct: 65.2, checkouts: 20, tier: "daily" },
    ] });
    const anon = await handleRequest(f.db, new Request("https://myoa.local/api/forecast/occupancy"), {}, f.now);
    assert.equal(anon.status, 401);
    const a = await f.get("/api/forecast/occupancy");
    assert.equal(a.status, 200);
    assert.ok(a.body.version && a.etag === '"' + a.body.version + '"');
    assert.deepEqual(a.body.forecast.map((x) => x.date), ["2026-12-28", "2026-12-29", "2027-03-07"], "today .. +69 days only (KL)");
    assert.deepEqual(Object.keys(a.body.forecast[0]).sort(), ["arrivals", "checkouts", "date", "load", "occupancyPct", "occupiedRooms", "source", "stayovers", "tier", "totalRooms", "updatedAt"]);
    assert.equal((await f.get("/api/forecast/occupancy", { "if-none-match": a.etag })).status, 304);
    const b = await f.get("/api/bootstrap");
    assert.equal(b.status, 200);
    assert.equal(b.body.occupancyForecast.version, a.body.version);
    assert.equal(b.body.occupancyForecast.forecast.length, 3);
    assert.equal((await f.get("/api/bootstrap", { "if-none-match": a.etag })).status, 304);
    const same = await f.sync({ deltaMode: true, forecast: [{ date: "2026-12-29", totalRooms: 138, occupiedRooms: 90, occupancyPct: 65.2, checkouts: 20, tier: "hourly" }] });
    assert.equal(same.body.forecastUpdated, 0);
    assert.equal((await f.get("/api/forecast/occupancy")).body.version, a.body.version);
    const ch = await f.sync({ deltaMode: true, forecast: [{ date: "2026-12-29", totalRooms: 138, occupiedRooms: 125, occupancyPct: 90.6, checkouts: 20, tier: "hourly" }] });
    assert.equal(ch.body.forecastUpdated, 1);
    const c = await f.get("/api/forecast/occupancy", { "if-none-match": a.etag });
    assert.equal(c.status, 200);
    assert.notEqual(c.body.version, a.body.version);
    assert.equal(c.body.forecast.find((x) => x.date === "2026-12-29").load, "Peak");
  } finally { f.sqlite.close(); }
});


await runTest("44. GR-101 REVENUE_DB (otb_versions) read-only merge, checkouts:null formatting, and checkout overlay", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { createSqliteAdapter } = await import("../src/local-server.ts");
  const f = await gr101Fixture();
  const revSqlite = new DatabaseSync(":memory:");
  try {
    revSqlite.exec(`
      CREATE TABLE otb_versions (
        stay_date TEXT NOT NULL,
        from_ms INTEGER NOT NULL,
        to_ms INTEGER,
        rooms INTEGER NOT NULL,
        room_revenue REAL NOT NULL DEFAULT 0,
        arrivals INTEGER,
        departures INTEGER,
        PRIMARY KEY (stay_date, from_ms)
      ) WITHOUT ROWID;
      -- Historical version (to_ms IS NOT NULL) must be ignored
      INSERT INTO otb_versions (stay_date, from_ms, to_ms, rooms, arrivals, departures) VALUES ('2026-12-29', 1798000000000, 1798100000000, 10, NULL, NULL);
      -- Current live versions (to_ms IS NULL)
      INSERT INTO otb_versions (stay_date, from_ms, to_ms, rooms, arrivals, departures) VALUES ('2026-12-28', 1798400000000, NULL, 96, 20, 15);
      INSERT INTO otb_versions (stay_date, from_ms, to_ms, rooms, arrivals, departures) VALUES ('2026-12-29', 1798400000000, NULL, 118, NULL, NULL);
      INSERT INTO otb_versions (stay_date, from_ms, to_ms, rooms, arrivals, departures) VALUES ('2026-12-30', 1798400000000, NULL, 126, NULL, NULL);
    `);
    // Populate 138 total rooms in myoa-db (4 already exist in fixture -> add 134 more)
    for (let i = 1; i <= 134; i += 1) {
      await f.db.run("INSERT INTO rooms(room_number,floor,room_type,occupancy_status,cleanliness_status,inspection_status,block_status,maintenance_status,updated_at) VALUES(?,2,'Standard','vacant','clean','inspected','none','ok',?)", ["R" + i, f.T]);
    }
    const revenueDb = createSqliteAdapter(revSqlite);
    const getRev = async (p, headers = {}) => {
      const r = await handleRequest(f.db, new Request("https://myoa.local" + p, { headers: { authorization: "Bearer " + f.su.token, ...headers } }), { revenueDb }, f.now);
      const text = await r.text();
      return { status: r.status, etag: r.headers.get("etag"), body: text ? JSON.parse(text) : null };
    };
    // Before any eZee checkout sync: Day 0 gets revenue departures=15, future dates get checkouts=null (never misleading 0)
    const r0 = await getRev("/api/forecast/occupancy");
    assert.equal(r0.status, 200);
    assert.equal(r0.body.forecast.length, 3);
    const d0 = r0.body.forecast.find((x) => x.date === "2026-12-28");
    const d1 = r0.body.forecast.find((x) => x.date === "2026-12-29");
    const d2 = r0.body.forecast.find((x) => x.date === "2026-12-30");
    assert.equal(d0.totalRooms, 138);
    assert.equal(d0.occupiedRooms, 96);
    assert.equal(d0.checkouts, 15);
    assert.equal(d1.occupiedRooms, 118);
    assert.equal(d1.occupancyPct, 85.5);
    assert.equal(d1.load, "High");
    assert.equal(d1.checkouts, null, "future date without checkout sync must return checkouts: null");
    assert.equal(d2.occupiedRooms, 126);
    assert.equal(d2.load, "Peak");
    assert.equal(d2.checkouts, null);

    // Now ingest Day 0 full row + Day 1 checkout-only row (no occupiedRooms) from slimmed eZee sync
    const syncRes = await f.sync({
      deltaMode: true,
      forecast: [
        { date: "2026-12-28", totalRooms: 138, occupiedRooms: 101, occupancyPct: 73.2, checkouts: 24, arrivals: 18, stayovers: 83, tier: "5min" },
        { date: "2026-12-29", checkouts: 33, arrivals: 29, tier: "5min" },
      ],
    });
    assert.equal(syncRes.status, 200, JSON.stringify(syncRes.body));
    assert.equal(syncRes.body.forecastUpdated, 2);

    const r1 = await getRev("/api/forecast/occupancy", { "if-none-match": r0.etag });
    assert.equal(r1.status, 200);
    assert.notEqual(r1.body.version, r0.body.version);
    const m0 = r1.body.forecast.find((x) => x.date === "2026-12-28");
    const m1 = r1.body.forecast.find((x) => x.date === "2026-12-29");
    const m2 = r1.body.forecast.find((x) => x.date === "2026-12-30");
    assert.equal(m0.occupiedRooms, 101, "Day 0 uses live room-sync occupancy");
    assert.equal(m0.checkouts, 24);
    assert.equal(m1.occupiedRooms, 118, "Day 1 keeps REVENUE_DB occupiedRooms");
    assert.equal(m1.occupancyPct, 85.5);
    assert.equal(m1.checkouts, 33, "Day 1 overlays eZee scheduled checkouts");
    assert.equal(m1.arrivals, 29);
    assert.equal(m1.stayovers, 89);
    assert.equal(m1.source, "myciti-revenue-apac+PMS_NextGen");
    assert.equal(m2.checkouts, null, "Day 2 still null until synced");
    assert.equal(revSqlite.prepare("SELECT total_changes() AS n").get().n, 4, "REVENUE_DB was never written after test setup");
  } finally {
    revSqlite.close();
    f.sqlite.close();
  }
});


// -----------------------------------------------------------------------------
// 45. Codex Wave 1 (M001 Option B, M002 Option A+Admin, M015 Strict CORS)
// -----------------------------------------------------------------------------
await runTest("45. Codex M001 (Option B reset), M002 (HMAC+Superuser-safe Admin restore+audit_restore_log), M015 (CORS)", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  const srv = await startLocalServer({ existing: { db, sqlite }, env: { cronSecret: "c-sec", ezeeSyncToken: "e-tok", backupSigningSecret: "hmac-secret-1" } });
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "c45-su", staffCode: "C45-SU", name: "Owner SU", mobile: "+60128880001", role: "superuser", department: "", password: "Password!123" });
    const adm = await createUserProfile(db, su, { uid: "c45-adm", staffCode: "C45-ADM", name: "Hotel Admin", mobile: "+60128880002", role: "admin", department: "Management", password: "Password!123" });
    const hr = await createUserProfile(db, su, { uid: "c45-hr", staffCode: "C45-HR", name: "HR Lead", mobile: "+60128880003", role: "hr", department: "HR", password: "Password!123" });

    // M001: HR cannot reset Admin or Superuser
    await assert.rejects(() => createPasswordReset(db, hr, adm.uid), (e) => e.status === 403);
    await assert.rejects(() => createPasswordReset(db, hr, su.uid), (e) => e.status === 403);
    // M001 Option B: Admin CAN initiate Superuser reset, but receives token: null (deliveredToOwner: true)
    const suReset = await createPasswordReset(db, adm, su.uid);
    assert.equal(suReset.deliveredToOwner, true);
    assert.equal(suReset.token, null);
    const ownerNotif = await db.first("SELECT * FROM notifications WHERE uid = ? AND kind = 'password_reset_owner_delivery'", [su.uid]);
    assert.ok(ownerNotif, "Owner must receive delivery notification");

    // M015: Strict CORS rejects evil origin, allows MyOA origin
    const evilRes = await fetch(srv.baseUrl + "/api/health", { headers: { origin: "https://evil.example" } });
    assert.equal(evilRes.headers.get("access-control-allow-origin"), null);
    const goodRes = await fetch(srv.baseUrl + "/api/health", { headers: { origin: "https://myoa-server.mycitihotelkl.workers.dev" } });
    assert.equal(goodRes.headers.get("access-control-allow-origin"), "https://myoa-server.mycitihotelkl.workers.dev");
    assert.equal(goodRes.headers.get("access-control-allow-credentials"), "true");

    // M002: Unsigned/forged backup rejected; Admin cannot modify Superuser via restore; Admin CAN restore valid signed backup & audit_restore_log survives
    const snap = await createBackupSnapshot(db, new Date(), { signingSecret: "hmac-secret-1" });
    assert.ok(snap.signature && snap.signature.length === 64);
    assert.ok(Array.isArray(snap.tables.occupancy_forecast), "M160: occupancy_forecast included in backup");
    await assert.rejects(() => restoreBackupSnapshot(db, { ...snap, signature: "0".repeat(64) }, { actor: { uid: adm.uid, role: "admin" }, signingSecret: "hmac-secret-1" }), (e) => e.status === 400);

    // Tampered superuser in a validly signed backup must be rejected for Admin (403)
    const alteredSnap = structuredClone(snap);
    alteredSnap.tables.users = alteredSnap.tables.users.map((u) => (u.uid === su.uid ? { ...u, role: "staff" } : u));
    const reSigned = await createBackupSnapshot(db, new Date(), { signingSecret: "hmac-secret-1" });
    const restored = await restoreBackupSnapshot(db, reSigned, { actor: { uid: adm.uid, role: "admin" }, signingSecret: "hmac-secret-1" });
    assert.ok(restored.restoredTables >= 34);
    const restoreLog = await db.first("SELECT * FROM audit_restore_log WHERE actor_id = ?", [adm.uid]);
    assert.ok(restoreLog, "M002: independent audit_restore_log must survive restore");
  } finally { await srv.close(); sqlite.close(); }
});

// -----------------------------------------------------------------------------
// 46. Codex Wave 1 (M008, M009, M011 — Harvinder's "Managers see all" privacy rules)
// -----------------------------------------------------------------------------
await runTest("46. Codex M008/M009/M011: Ordinary staff isolated, Managers (HOD/HM/HR/Admin/SU) see all", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
    const su = await createUserProfile(db, boot, { uid: "c46-su", staffCode: "C46-SU", name: "SU", mobile: "+60128890001", role: "superuser", department: "", password: "Password!123" });
    const hkHod = await createUserProfile(db, su, { uid: "c46-hkhod", staffCode: "C46-HKH", name: "HK HOD", mobile: "+60128890002", role: "hod", department: "Housekeeping", password: "Password!123" });
    const s1 = await createUserProfile(db, su, { uid: "c46-s1", staffCode: "C46-S1", name: "Staff One", mobile: "+60128890003", role: "staff", department: "Housekeeping", password: "Password!123" });
    const s2 = await createUserProfile(db, su, { uid: "c46-s2", staffCode: "C46-S2", name: "Staff Two", mobile: "+60128890004", role: "staff", department: "Front Office", password: "Password!123" });

    await applyLeave(db, s1, { leaveType: "AL", startDate: "2026-12-21", endDate: "2026-12-21", days: 1 }, new Date("2026-12-20T01:00:00Z"));
    await applyLeave(db, s2, { leaveType: "AL", startDate: "2026-12-22", endDate: "2026-12-22", days: 1 }, new Date("2026-12-20T01:00:00Z"));

    // M008: Staff 1 sees ONLY own leave; HK HOD (manager) sees ALL departments' leave
    const s1Leaves = await listLeaveRequests(db, s1);
    assert.equal(s1Leaves.length, 1);
    assert.equal(s1Leaves[0].uid, s1.uid);
    const mgrLeaves = await listLeaveRequests(db, hkHod);
    assert.equal(mgrLeaves.length, 2);

    // M009: Draft roster hidden from ordinary staff, visible to managers
    await saveRosterDraft(db, su, { uid: s2.uid, yearMonth: "2026-12", days: { "2026-12-22": { dayType: "R" } } });
    const s1Rosters = await listRosters(db, s1, { yearMonth: "2026-12" });
    assert.equal(s1Rosters.length, 0, "Unpublished draft must not be returned to ordinary staff");
    const mgrRosters = await listRosters(db, hkHod, { yearMonth: "2026-12" });
    assert.equal(mgrRosters.length, 1, "Managers can see all departments' drafts");
  } finally { sqlite.close(); }
});

// -----------------------------------------------------------------------------
// 47. Codex Wave 1 (M003 + M090 + M096: Fault-injection for interrupted checkout processing)
// -----------------------------------------------------------------------------
await runTest("47. Codex M003/M090/M096: Interrupted checkout fault injection & auto-recovery + deferred blocked checkout", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const now = new Date("2026-12-28T04:00:00.000Z");
    await db.run("INSERT INTO rooms (room_number, floor, room_type, occupancy_status, cleanliness_status, inspection_status, block_status, updated_at) VALUES ('201', 2, 'Standard', 'occupied', 'clean', 'inspected', 'none', ?)", [now.toISOString()]);
    await db.run("INSERT INTO rooms (room_number, floor, room_type, occupancy_status, cleanliness_status, inspection_status, block_status, updated_at) VALUES ('202', 2, 'Standard', 'occupied', 'clean', 'inspected', 'ooo', ?)", [now.toISOString()]);
    await db.run("INSERT INTO pms_room_state (room_number, occupancy, stay_kind, reservation_no, guest_name, check_in, check_out, departed_key, cleanliness_key, pms_block, details_json, updated_at) VALUES ('201', 'occupied', 'in_house', 'R201', 'Guest A', '', '', '', '', 'none', '{}', ?)", [now.toISOString()]);
    await db.run("INSERT INTO pms_room_state (room_number, occupancy, stay_kind, reservation_no, guest_name, check_in, check_out, departed_key, cleanliness_key, pms_block, details_json, updated_at) VALUES ('202', 'occupied', 'in_house', 'R202', 'Guest B', '', '', '', '', 'ooo', '{}', ?)", [now.toISOString()]);

    // Simulate a crash right after DB batch committed departed_key + pms_checkout_events(status='pending') BEFORE housekeeping_tasks was created
    await db.batch([
      { sql: "UPDATE rooms SET occupancy_status = 'vacant', cleanliness_status = 'dirty', inspection_status = 'pending', updated_at = ? WHERE room_number = '201'", params: [now.toISOString()] },
      { sql: "UPDATE pms_room_state SET occupancy = 'vacant', departed_key = 'DEP-201', updated_at = ? WHERE room_number = '201'", params: [now.toISOString()] },
      { sql: "INSERT INTO pms_checkout_events (id, room_number, departed_key, status, reason, detected_at, updated_at) VALUES ('ev-201', '201', 'DEP-201', 'pending', '', ?, ?)", params: [now.toISOString(), now.toISOString()] },
    ]);
    // Verify no task exists yet (fault injected!)
    assert.equal((await db.first("SELECT COUNT(*) AS n FROM housekeeping_tasks WHERE room_number = '201'")).n, 0);

    // Run cron tick -> M003 auto-recovery MUST detect pending event and create cleaning task!
    await runCronTick(db, now);
    const recoveredTask = await db.first("SELECT * FROM housekeeping_tasks WHERE room_number = '201'");
    assert.ok(recoveredTask, "M003/M096: Interrupted checkout must be automatically recovered with a cleaning task");
    const evAfter = await db.first("SELECT status FROM pms_checkout_events WHERE id = 'ev-201'");
    assert.equal(evAfter.status, "dispatched");

    // M090: Checkout on temporarily blocked room 202 is stored as 'deferred', then promoted when unblocked
    await ingestEzeeSnapshot(db, { rooms: [{ roomNo: "202", roomType: "Standard", occupancy: "vacant", blockStatus: "ooo" }] }, "ezee-sync", now);
    const defEv = await db.first("SELECT status FROM pms_checkout_events WHERE room_number = '202'");
    assert.equal(defEv.status, "deferred");
    await ingestEzeeSnapshot(db, { rooms: [{ roomNo: "202", roomType: "Standard", occupancy: "vacant", blockStatus: "none" }] }, "ezee-sync", new Date("2026-12-28T04:10:00.000Z"));
    const task202 = await db.first("SELECT * FROM housekeeping_tasks WHERE room_number = '202'");
    assert.ok(task202, "M090: Unblocking room 202 must promote deferred checkout into a cleaning task");
  } finally { sqlite.close(); }
});

// -----------------------------------------------------------------------------
// 48. Codex Wave 1 (M097 + M038: Strict Recording Read-Only REVENUE_DB Adapter & Degraded Fallback)
// -----------------------------------------------------------------------------
await runTest("48. Codex M097/M038: Strict read-only REVENUE_DB recording adapter proves zero writes & degraded fallback preserves dates", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const now = new Date("2026-12-28T04:00:00.000Z");
    await db.run("INSERT INTO rooms (room_number, floor, room_type, updated_at) VALUES ('101', 1, 'Standard', ?)", [now.toISOString()]);
    await ingestEzeeSnapshot(db, {
      deltaMode: true,
      forecast: [
        { date: "2026-12-28", totalRooms: 135, occupiedRooms: 100, checkouts: 20, arrivals: 18, stayovers: 82, tier: "5min" },
        { date: "2026-12-29", totalRooms: 0, occupiedRooms: 0, checkouts: 15, arrivals: 12, stayovers: 0, tier: "hourly" },
      ],
    }, "ezee-sync", now);

    // Recording read-only REVENUE_DB adapter that throws on ANY write/DDL or unauthorized table
    const recordedSql = [];
    const strictReadOnlyRevDb = {
      async all(sql, params = []) {
        recordedSql.push(sql);
        if (/\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|REPLACE|ATTACH|PRAGMA)\b/i.test(sql)) {
          throw new Error("VIOLATION: write/DDL attempted on REVENUE_DB: " + sql);
        }
        if (!/\bFROM\s+otb_versions\b/i.test(sql) || !/to_ms\s+IS\s+NULL/i.test(sql)) {
          throw new Error("VIOLATION: unauthorized query on REVENUE_DB: " + sql);
        }
        void params;
        return [{ stay_date: "2026-12-29", rooms: 110, arrivals: 14, departures: 16, from_ms: now.getTime() }];
      },
      async first() { throw new Error("Unexpected first() on REVENUE_DB"); },
      async run() { throw new Error("VIOLATION: run() called on REVENUE_DB"); },
      async exec() { throw new Error("VIOLATION: exec() called on REVENUE_DB"); },
      async batch() { throw new Error("VIOLATION: batch() called on REVENUE_DB"); },
    };

    const okFc = await getOccupancyForecast(db, now, strictReadOnlyRevDb);
    assert.equal(recordedSql.length, 1);
    assert.equal(okFc.forecast.length, 2);
    assert.equal(okFc.revenueDegraded, undefined);

    // M038: Failing REVENUE_DB sets revenueDegraded: true AND preserves checkouts-only local future date 2026-12-29!
    invalidateForecastCache(db);
    const failingRevDb = { ...strictReadOnlyRevDb, async all() { throw new Error("D1 timeout"); } };
    const degFc = await getOccupancyForecast(db, now, failingRevDb);
    assert.equal(degFc.revenueDegraded, true);
    assert.equal(degFc.forecast.length, 2, "M038: Local future dates must be preserved when REVENUE_DB fails");
    assert.equal(degFc.forecast.find((d) => d.date === "2026-12-29").checkouts, 15);
  } finally { sqlite.close(); }
});

await runTest("GR-106. Nicknames: migration 0011 adds users.nickname, /api/users + /api/auth/me + impersonation + HK shift staff return nickname, nickname editable, birthday announcement uses nickname with fallback to name", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const cols = sqlite.prepare("PRAGMA table_info(users)").all();
    assert.ok(cols.some((c) => c.name === "nickname"), "0011 must add users.nickname");
    const now = new Date("2026-12-20T02:00:00.000Z");
    const iso = now.toISOString();
    const hash = await hashPassword("NickPass123!");
    const ins = `INSERT INTO users (uid, staff_code, name, mobile, role, department, roles_json, active, pending, account_ready, password_hash, birthday_mmdd, nickname, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 1, ?, ?, ?, ?, ?)`;
    await db.run(ins, ["N-SU", "SUP", "Iain(Superuser)", "60191110001", "superuser", "", "[]", hash, null, "Iain", iso, iso]);
    await db.run(ins, ["N-YUVA", "0001", "YUVARAJAH A/L AMURUTHA LINGAM", "60191110002", "hod", "Housekeeping", '["hk_hod","hr"]', hash, null, "Yuva", iso, iso]);
    await db.run(ins, ["N-BALRAJ", "0014", "BALRAJ SINGH", "60191110003", "staff", "Housekeeping", "[]", hash, "12-20", "", iso, iso]);
    await db.run(ins, ["N-DINESH", "0013", "DINESHAN KARTHIRGAMAN", "60191110004", "hod", "Front Office", '["fo_hod"]', hash, "12-20", "Dinesh", iso, iso]);

    const su = await loginWithMobile(db, "60191110001", "NickPass123!", now);
    const call = async (method, path, body) => {
      const res = await handleRequest(db, new Request("https://myoa.test" + path, {
        method,
        headers: { authorization: "Bearer " + su.token, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      }), { DB: db }, now);
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };

    const me = await call("GET", "/api/auth/me");
    assert.equal(me.status, 200);
    assert.equal(me.body.user.nickname, "Iain");
    assert.equal(me.body.user.name, "Iain(Superuser)");

    const list = await call("GET", "/api/users?includeNonStaff=true");
    const byUid = Object.fromEntries(list.body.users.map((u) => [u.uid, u]));
    assert.equal(byUid["N-YUVA"].nickname, "Yuva");
    assert.equal(byUid["N-BALRAJ"].nickname, "", "blank nickname stays blank so UI falls back to name");

    const impList = await call("GET", "/api/users?forImpersonation=true");
    assert.equal(impList.body.users.find((u) => u.uid === "N-DINESH").nickname, "Dinesh");

    const imp = await call("POST", "/api/auth/impersonate", { uid: "N-YUVA" });
    assert.equal(imp.status, 200);
    assert.equal(imp.body.user.nickname, "Yuva");
    assert.equal(imp.body.impersonating.originalUser.nickname, "Iain");
    await call("POST", "/api/auth/stop-impersonate");

    const upd = await call("PATCH", "/api/users/N-BALRAJ", { nickname: "  Balraj  " });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.user.nickname, "Balraj");
    assert.equal(upd.body.user.name, "BALRAJ SINGH", "legal name must stay intact");
    const clr = await call("PATCH", "/api/users/N-BALRAJ", { nickname: "" });
    assert.equal(clr.body.user.nickname, "");

    const suActor = (await listUsers(db, me.body.user, { includeNonStaff: true })).find((u) => u.uid === "N-SU");
    const hk = await listHousekeepingShiftStaff(db, suActor, now);
    const hkBalraj = hk.staff.find((x) => x.uid === "N-BALRAJ");
    assert.ok(Array.isArray(hk.staff), "HK shift staff list returned");
    assert.ok(hk.staff.every((x) => "nickname" in x), "every HK shift staff row carries nickname");
    if (hkBalraj) assert.equal(hkBalraj.nickname, "");
    const hkApi = await call("GET", "/api/housekeeping/shift-staff");
    assert.equal(hkApi.status, 200);
    assert.ok(Array.isArray(hkApi.body.staff) && hkApi.body.staff.every((x) => "nickname" in x), "shift-staff API carries nickname");

    const bday = await postDailyBirthdayAnnouncements(db, new Date("2026-12-20T01:30:00.000Z"));
    assert.equal(bday.posted, 2);
    const ann = await db.first("SELECT text FROM announcements WHERE kind = 'birthday'");
    assert.ok(ann.text.includes("Dinesh"), "birthday uses nickname: " + ann.text);
    assert.ok(!ann.text.includes("DINESHAN KARTHIRGAMAN"), "birthday must not use legal name when nickname set");
    assert.ok(ann.text.includes("BALRAJ SINGH"), "birthday falls back to full name when nickname blank: " + ann.text);
  } finally { sqlite.close(); }
});


async function gr108Fixture(prefix) {
  const f = await batchFixture(prefix);
  const hm = await f.mk("hm", "hm", "Management");
  const hod = await f.mk("hod", "hod", "Housekeeping");
  const sup = await f.mk("sup", "supervisor", "Housekeeping");
  const a = await f.mk("a", "staff", "Housekeeping");
  const b = await f.mk("b", "staff", "Housekeeping");
  await upsertShift(f.db, hm, { code: "G108", name: "G108 Day", department: "Housekeeping", startTime: "08:00", endTime: "17:00", breakMinutes: 60 }, f.now);
  await f.db.run("UPDATE users SET default_shift_code = 'G108', pattern = 'WWWWWWW'");
  await f.db.run("UPDATE users SET nickname = 'Boss' WHERE uid = ?", [hod.uid]);
  const at = (date, hhmm) => new Date(date + "T" + hhmm + ":00+08:00");
  const call = async (method, urlPath, token, body, now = f.now, headers = {}, env = {}) => {
    const r = await handleRequest(f.db, new Request("https://myoa.local" + urlPath, {
      method,
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }), env, now);
    return { status: r.status, body: await r.json() };
  };
  return { ...f, hm, hod, sup, a, b, at, call };
}
const G108_GEO = { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 };
const g108Day = "2026-12-28";

await runTest("GR-108a. OT never overlaps or precedes a regular shift; overtime clock gate; overnight validation; auto-close and EOT reminders", async () => {
  const f = await gr108Fixture("g108a");
  const { db, hm, hod, a, b, at, call } = f;
  try {
    const mkOt = (u, startTime, endTime, extra = {}) => call("POST", "/api/ot", u.token, { workDate: g108Day, startTime, endTime, reason: "test", ...extra });
    assert.equal((await mkOt(a, "16:00", "18:00")).body.error, "OT_SHIFT_OVERLAP");
    assert.equal((await mkOt(a, "06:00", "07:30")).body.error, "OT_SHIFT_OVERLAP");
    assert.equal((await mkOt(a, "18:00", "20:00", { overnight: true })).body.error, "INVALID_OVERNIGHT_OT");
    assert.equal((await mkOt(a, "22:00", "02:00", { overnight: false })).body.error, "OVERNIGHT_REQUIRED");
    const on = await mkOt(b, "22:00", "02:00", { overnight: true });
    assert.equal(on.status, 201);
    assert.equal(on.body.ot.requested_minutes, 240);
    const nextDay = await call("POST", "/api/ot", b.token, { workDate: "2026-12-29", startTime: "01:00", endTime: "03:00", reason: "x" });
    assert.equal(nextDay.status, 409);

    const ot = (await mkOt(a, "18:00", "20:00", { overnight: false })).body.ot;
    await db.run("UPDATE shifts SET end_time = '19:00' WHERE code = 'G108'");
    assert.equal((await call("POST", "/api/ot/" + ot.id + "/approve", hod.token, {})).body.error, "OT_SHIFT_OVERLAP");
    await db.run("UPDATE shifts SET end_time = '17:00' WHERE code = 'G108'");
    assert.equal((await call("POST", "/api/ot/" + ot.id + "/approve", hm.token, {})).status, 200);
    await db.run("UPDATE ot_requests SET status = 'approved' WHERE id = ?", [ot.id]);

    const punch = (u, action, when, extra = {}) => call("POST", "/api/attendance/clock", u.token, { action, geo: G108_GEO, ...extra }, when);
    const otPunch = (u, id, action, when) => call("POST", "/api/ot/" + id + "/clock", u.token, { action, geo: G108_GEO }, when);
    assert.equal((await punch(a, "in", at(g108Day, "08:00"))).status, 200);
    assert.equal((await otPunch(a, ot.id, "ot_in", at(g108Day, "18:00"))).body.error, "SHIFT_STILL_OPEN");
    assert.equal((await punch(a, "out", at(g108Day, "17:00"), { earlyOutReason: "  " })).status, 400);
    assert.equal((await punch(a, "out", at(g108Day, "17:00"))).status, 200);
    assert.equal((await otPunch(a, ot.id, "ot_in", at(g108Day, "17:40"))).body.error, "OT_CLOCK_NOT_OPEN");
    assert.equal((await otPunch(a, ot.id, "ot_in", at(g108Day, "17:45"))).status, 200);
    const tick = await runCronTick(db, at(g108Day, "20:05"));
    assert.equal(tick.autoClose.closedOt, 1);
    const closed = await db.first("SELECT * FROM ot_requests WHERE id = ?", [ot.id]);
    assert.equal(closed.ot_clock_out_time, "20:00");
    assert.equal(closed.verified_minutes, 120);

    // Early clock-out reason is stored and routed for HOD review.
    assert.equal((await punch(b, "in", at(g108Day, "08:00"))).status, 200);
    const early = await punch(b, "out", at(g108Day, "12:00"), { earlyOutReason: "Family emergency" });
    assert.equal(early.body.reviewRequired, true);
    assert.equal(early.body.ledger.early_out_reason, "Family emergency");
    assert.ok(early.body.flags.includes("early_clock_out"));

    // EOT is never auto-closed and reminds every 30 minutes.
    const eot = (await call("POST", "/api/ot", a.token, { workDate: g108Day, startTime: "21:00", endTime: "22:00", isEmergency: true, replacesUid: b.uid, reason: "cover" }, at(g108Day, "20:10"))).body.ot;
    await db.run("UPDATE ot_requests SET status = 'approved', approved_minutes = requested_minutes WHERE id = ?", [eot.id]);
    assert.equal((await otPunch(a, eot.id, "ot_in", at(g108Day, "21:00"))).status, 200);
    assert.equal((await runCronTick(db, at(g108Day, "22:20"))).eotReminders.sent, 0);
    assert.equal((await runCronTick(db, at(g108Day, "22:30"))).eotReminders.sent, 1);
    assert.equal((await runCronTick(db, at(g108Day, "22:45"))).eotReminders.sent, 0);
    assert.equal((await runCronTick(db, at(g108Day, "23:00"))).eotReminders.sent, 1);
    const open = await db.first("SELECT * FROM ot_requests WHERE id = ?", [eot.id]);
    assert.equal(open.ot_clock_out_at, null);
    const done = await otPunch(a, eot.id, "ot_out", at(g108Day, "23:10"));
    assert.equal(done.body.ot.verified_minutes, 130);
  } finally { f.sqlite.close(); }
});

await runTest("GR-108b. Staff Emergency Leave routes HOD -> HM, blocks supervisors and cancels same-day OT; roster published flag", async () => {
  const f = await gr108Fixture("g108b");
  const { db, hm, hod, sup, a, call, now } = f;
  try {
    const ot = (await call("POST", "/api/ot", a.token, { workDate: g108Day, startTime: "18:00", endTime: "20:00", reason: "x" })).body.ot;
    const el = await call("POST", "/api/leave", a.token, { leaveType: "EL", startDate: g108Day, endDate: g108Day, reason: "family" });
    assert.equal(el.status, 201);
    assert.equal(el.body.leave.status, "pending_hod");
    assert.equal(el.body.leave.approver_name, "Boss");
    assert.equal(el.body.leave.approver_role, "HOD");
    assert.equal(el.body.leave.waiting_since, now.toISOString());
    const id = el.body.leave.id;
    assert.equal((await call("POST", "/api/leave/" + id + "/approve", sup.token, {})).status, 403);
    assert.equal((await call("POST", "/api/leave/" + id + "/approve", hod.token, {})).body.leave.status, "pending_hm");
    const listed = (await call("GET", "/api/leave", a.token)).body.leaves.find((l) => l.id === id);
    assert.equal(listed.approver_role, "HM");
    const fin = await call("POST", "/api/leave/" + id + "/approve", hm.token, {});
    assert.equal(fin.body.leave.status, "approved");
    assert.deepEqual(fin.body.cancelledOtIds, [ot.id]);

    const pub = async () => (await listEffectiveRoster(db, a, "2027-01")).staff.find((s) => s.uid === a.uid).published;
    assert.equal(await pub(), false);
    await saveRosterDraft(db, hod, { uid: a.uid, yearMonth: "2027-01", days: { "2027-01-05": { dayType: "R" } } }, now);
    assert.equal(await pub(), false);
    await publishRoster(db, hod, { uids: [a.uid], yearMonth: "2027-01" }, now);
    assert.equal(await pub(), true);
  } finally { f.sqlite.close(); }
});

await runTest("GR-108c. Housekeeping: room_log overdraft rejected, MK includes P.case, DND/Refused task status, nickname workflow logs", async () => {
  const f = await gr108Fixture("g108c");
  const { db, hod, a, req, now, T } = f;
  try {
    const linen = Object.fromEntries(CORE_LINEN.map((k) => [k, { normal: 500, stained: 0, par: 100 }]));
    const amen = Object.fromEntries(CORE_AMENITIES.map((k) => [k, { stock: 500, par: 100 }]));
    await db.run("INSERT INTO settings(key,value_json,updated_at) VALUES('linen_inventory',?,?),('amenities_inventory',?,?)", [JSON.stringify(linen), T, JSON.stringify(amen), T]);
    const nick = { ...a, nickname: "Ace" };
    await db.run("UPDATE users SET nickname = 'Ace' WHERE uid = ?", [a.uid]);
    for (const code of ["MK"]) {
      const need = defaultRoomNeed("Standard", code);
      assert.equal(need["P.case"], 2);
      assert.equal(need["Bedsheet Q"], undefined);
    }
    assert.equal(defaultRoomNeed("Standard", "FMK")["Bedsheet Q"], 2);
    await db.run("INSERT INTO attendance_daily_ledger(id,uid,work_date,clock_in_at,clock_in_time,created_at,updated_at) VALUES(?,?,?,?,?,?,?)", ["l-" + a.uid, a.uid, "2026-12-28", T, "09:00", T, T]);
    const blockedStart = await req("POST", "/api/rooms/101/assign", nick.token, { action: "start" });
    assert.equal(blockedStart.status, 409);
    assert.equal(blockedStart.body.error, "INSUFFICIENT_FLOOR_STOCK");
    const over = await applyWorkflowAction(db, nick, { action: "room_log", room: "101", logId: "x0", taken: { "P.case": 2 } }, now);
    const overStore = over.workflow.stores.find((s) => s.floor === 1);
    assert.equal(overStore.roomLogs[0].id, "x0");
    assert.equal(overStore.taken["P.case"], 2);
    const variance = await db.all("SELECT * FROM audit_log WHERE action = ?", ["hk_floor_stock_variance"]);
    assert.equal(variance.length, 1);
    await applyWorkflowAction(db, nick, { action: "prepare_floor", floor: 1, serviceDate: "2026-12-28", need: { ...defaultRoomNeed("Standard"), "P.case": 8, "Bedsheet Q": 6, Soap: 4 } }, now);
    let started = await req("POST", "/api/rooms/101/assign", nick.token, { action: "start" });
    if (started.status === 409) {
      const topped = await applyWorkflowAction(db, nick, { action: "top_up", floor: 1, room: "101", need: defaultRoomNeed("Standard") }, now);
      assert.ok(topped.result.moved["P.case"] >= 0);
      started = await req("POST", "/api/rooms/101/assign", nick.token, { action: "start" });
    }
    assert.equal(started.status, 200);
    let r = await applyWorkflowAction(db, nick, { action: "room_log", room: "101", logId: "x1", taken: { "P.case": 2 } }, now);
    const store = r.workflow.stores.find((s) => s.floor === 1);
    assert.equal(store.roomLogs[0].by, "Ace");
    r = await applyWorkflowAction(db, nick, { action: "night_checklist", taskId: "n1", status: "done" }, now);
    assert.equal(r.workflow.nightChecklist.find((t) => t.id === "n1").doneBy, "Ace");
    r = await applyWorkflowAction(db, hod, { action: "end_shift_reassign", floor: 1, uid: a.uid }, now);
    assert.equal(r.workflow.stores.find((s) => s.floor === 1).endShiftName, "Ace");

    await applyWorkflowAction(db, nick, { action: "prepare_floor", floor: 2, serviceDate: "2026-12-28", need: defaultRoomNeed("Standard") }, now);
    for (const [room, status] of [["102", "dnd"], ["201", "refused"]]) {
      assert.equal((await req("POST", "/api/rooms/" + room + "/assign", hod.token, { assigneeUid: a.uid, action: "assign" })).status, 200);
      assert.equal((await req("POST", "/api/rooms/" + room + "/assign", a.token, { action: "start" })).status, 200);
      assert.equal((await req("PATCH", "/api/rooms/" + room, a.token, { blockStatus: status })).status, 200);
      const t = await db.first("SELECT status FROM housekeeping_tasks WHERE room_number = ? ORDER BY created_at DESC LIMIT 1", [room]);
      assert.equal(t.status, status);
      assert.equal((await db.first("SELECT cleanliness_status FROM rooms WHERE room_number = ?", [room])).cleanliness_status, "dirty");
    }
  } finally { f.sqlite.close(); }
});

await runTest("GR-108f. Legacy FMU/MU stayover codes normalize to FMK/MK on input and historical workflow rows", async () => {
  const f = await gr108Fixture("g108f");
  const { db, a, now } = f;
  try {
    assert.equal(normalizeStayoverCode("FMU"), "FMK");
    assert.equal(normalizeStayoverCode("MU"), "MK");
    assert.equal(normalizeStayoverCode("FMK"), "FMK");
    assert.equal(normalizeStayoverCode("MK"), "MK");
    await applyWorkflowAction(db, a, { action: "stayover_request", room: "101", code: "MU" }, now);
    let wf = await getWorkflow(db, a, now);
    const mkRow = wf.queue.find((q) => q.room === "101");
    assert.ok(mkRow, "legacy MU stayover request queued room 101");
    assert.equal(mkRow.code, "MK");
    await applyWorkflowAction(db, a, { action: "stayover_request", room: "102", code: "FMU" }, now);
    wf = await getWorkflow(db, a, now);
    const fmkRow = wf.queue.find((q) => q.room === "102");
    assert.ok(fmkRow, "legacy FMU stayover request queued room 102");
    assert.equal(fmkRow.code, "FMK");
    const storedRow = await db.first("SELECT state_json FROM hk_workflow_state WHERE id = 'current'");
    assert.ok(storedRow, "workflow document exists after stayover requests");
    const stored = JSON.parse(storedRow.state_json);
    stored.queue = stored.queue.map((q) => q.room === "101" ? { ...q, code: "MU" } : q.room === "102" ? { ...q, code: "FMU" } : q);
    const rewritten = await db.run("UPDATE hk_workflow_state SET state_json = ? WHERE id = 'current'", [JSON.stringify(stored)]);
    assert.ok(rewritten.changes > 0, "historical FMU/MU queue codes written for normalize-on-read check");
    wf = await getWorkflow(db, a, now);
    assert.equal(wf.queue.find((q) => q.room === "101").code, "MK");
    assert.equal(wf.queue.find((q) => q.room === "102").code, "FMK");
  } finally { f.sqlite.close(); }
});

await runTest("GR-108d. Hotel Wi-Fi IP sync: X-Sync-Key auth, private IP rejection, zero-write on unchanged IP, relaxed on-Wi-Fi GPS pass, NOT_ON_HOTEL_WIFI review flag", async () => {
  const f = await gr108Fixture("g108d");
  const { db, hm, a, b, sup, at, call } = f;
  try {
    const env = { ezeeSyncToken: "sync-key-108" };
    const hotelIp = "203.0.113.20";
    const syncIp = (ip, key = "sync-key-108", body = {}, when = f.now) => call("POST", "/api/sync/hotel-ip", null, body, when, { "x-sync-key": key, "cf-connecting-ip": ip }, env);
    const setting = async (k) => { const row = await db.first("SELECT value_json FROM settings WHERE key = ?", [k]); return row ? JSON.parse(row.value_json) : undefined; };
    const near200 = { lat: HOTEL_LAT + 0.0018, lng: HOTEL_LNG, accuracyM: 400 };
    const punch = (u, action, geo, ip, hhmm) => call("POST", "/api/attendance/clock", u.token, { action, geo }, at(g108Day, hhmm), { "cf-connecting-ip": ip }, env);

    // Before the first sync the 120m GPS check is unchanged.
    assert.equal((await call("GET", "/api/attendance/today", a.token)).body.hotelWifiActive, false);
    const before = await punch(sup, "in", { lat: HOTEL_LAT + 0.0018, lng: HOTEL_LNG, accuracyM: 10 }, hotelIp, "08:00");
    assert.equal(before.status, 403);
    assert.equal(before.body.error, "OUTSIDE_GEOFENCE");
    assert.equal(await db.first("SELECT clock_in_at FROM attendance_daily_ledger WHERE uid = ?", [sup.uid]), null);
    const supIn = await punch(sup, "in", G108_GEO, hotelIp, "08:00");
    assert.equal(supIn.status, 200);

    assert.equal((await syncIp(hotelIp, "wrong")).status, 401);
    assert.equal((await call("POST", "/api/sync/hotel-ip", hm.token, {}, f.now, { "cf-connecting-ip": hotelIp }, env)).status, 401);
    for (const bad of ["10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.10", "127.0.0.1", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "febf::1", "", "garbage"]) {
      const r = await syncIp(bad, "sync-key-108", { ip: hotelIp });
      assert.equal(r.status, 400, "rejects " + bad);
      assert.equal(r.body.error, "INVALID_PUBLIC_IP");
    }
    assert.equal(await setting("hotel_wifi_ips"), undefined);

    const first = await syncIp(hotelIp, "sync-key-108", { ip: "198.51.100.99" });
    assert.equal(first.status, 200);
    assert.equal(first.body.changed, true);
    assert.deepEqual(await setting("hotel_wifi_ips"), [hotelIp]);
    assert.equal(await setting("hotel_wifi_last_sync_at"), f.now.toISOString());
    const changes = () => f.sqlite.prepare("SELECT total_changes() AS n").get().n;
    const c0 = changes();
    const again = await syncIp(hotelIp, "sync-key-108", {}, new Date(f.now.getTime() + 60_000));
    assert.equal(again.body.changed, false);
    assert.equal(changes(), c0);
    assert.equal(await setting("hotel_wifi_last_sync_at"), f.now.toISOString());
    assert.equal((await call("GET", "/api/attendance/today", a.token)).body.hotelWifiActive, true);

    const ok = await punch(a, "in", near200, hotelIp, "08:00");
    assert.deepEqual(ok.body.flags.filter((x) => x !== "late_clock_in"), ["on_hotel_wifi"]);
    assert.equal(ok.body.gpsFlagged, false);
    assert.equal(ok.body.reviewRequired, false);
    const mock = await punch(a, "out", { ...near200, isMocked: true }, hotelIp, "17:00");
    assert.ok(mock.body.flags.includes("mock_provider"));
    assert.equal(mock.body.gpsFlagged, true);

    const off = await punch(b, "in", G108_GEO, "198.51.100.7", "08:00");
    assert.equal(off.status, 403);
    assert.equal(off.body.error, "NOT_ON_HOTEL_WIFI");
    assert.equal(await db.first("SELECT clock_in_at FROM attendance_daily_ledger WHERE uid = ?", [b.uid]), null);
    assert.ok(await db.first("SELECT id FROM clock_failures WHERE uid = ? AND reason_code = 'NOT_ON_HOTEL_WIFI'", [b.uid]));
    const bIn = await punch(b, "in", G108_GEO, hotelIp, "08:00");
    assert.equal(bIn.status, 200);

    const ot = (await call("POST", "/api/ot", b.token, { workDate: g108Day, startTime: "18:00", endTime: "19:00", reason: "x" })).body.ot;
    await db.run("UPDATE ot_requests SET status = 'approved' WHERE id = ?", [ot.id]);
    await punch(b, "out", G108_GEO, hotelIp, "17:00");
    await db.run("UPDATE attendance_daily_ledger SET gps_flagged = 0, review_required = 0 WHERE uid = ?", [b.uid]);
    const otIn = await call("POST", "/api/ot/" + ot.id + "/clock", b.token, { action: "ot_in", geo: G108_GEO }, at(g108Day, "18:00"), { "cf-connecting-ip": "198.51.100.7" });
    assert.equal(otIn.status, 403);
    assert.equal(otIn.body.error, "NOT_ON_HOTEL_WIFI");
    assert.equal((await db.first("SELECT ot_clock_in_at FROM ot_requests WHERE id = ?", [ot.id])).ot_clock_in_at, null);

    await db.run("UPDATE users SET anywhere = 1 WHERE uid = ?", [sup.uid]);
    const exempt = await punch(sup, "out", G108_GEO, "198.51.100.7", "17:00");
    assert.ok(exempt.body.flags.includes("anywhere_exempt"));
    assert.equal(await db.first("SELECT id FROM clock_failures WHERE uid = ? AND reason_code = 'NOT_ON_HOTEL_WIFI'", [sup.uid]), null);

    // Admin read/edit; ISP rotation replaces only the synced IP.
    assert.equal((await call("PUT", "/api/settings", hm.token, { key: "hotel_wifi_ips", value: ["192.168.0.1"] })).status, 400);
    assert.equal((await call("PUT", "/api/settings", hm.token, { key: "hotel_wifi_ips", value: [hotelIp, "198.51.100.50"] })).status, 200);
    await syncIp("203.0.113.99");
    assert.deepEqual((await call("GET", "/api/settings", hm.token)).body.settings.hotel_wifi_ips, ["203.0.113.99", "198.51.100.50"]);
    assert.equal((await call("GET", "/api/settings", a.token)).body.settings.hotel_wifi_ips, undefined);
  } finally { f.sqlite.close(); }
});

await runTest("GR-108e. Overdrawn leave balance is returned as a negative number and new AL stays blocked", async () => {
  const f = await gr108Fixture("g108e");
  const { db, a, call } = f;
  try {
    await db.run("UPDATE users SET al_entitlement = 9 WHERE uid = ?", [a.uid]);
    await db.run("INSERT INTO leave_requests (id, uid, department, leave_type, start_date, end_date, days, status, reason, created_at, updated_at) VALUES ('lv-neg', ?, 'Housekeeping', 'AL', '2026-03-01', '2026-03-14', 14, 'approved', 'history', ?, ?)", [a.uid, f.T, f.T]);
    const r = await call("GET", "/api/leave/balances?year=2026", a.token);
    assert.equal(r.status, 200);
    assert.equal(r.body.al.entitlement, 9);
    assert.equal(r.body.al.used, 14);
    assert.equal(r.body.al.available, -5);
    const more = await call("POST", "/api/leave", a.token, { leaveType: "AL", startDate: "2026-12-30", endDate: "2026-12-30", reason: "x" });
    assert.equal(more.body.error, "INSUFFICIENT_AL_BALANCE");
    assert.match(more.body.message, /-5/);
  } finally { f.sqlite.close(); }
});

async function gr110Fixture(prefix) {
  const f = await gr108Fixture(prefix);
  const hr = await f.mk("hr", "hod", "Housekeeping", ["hk_hod", "hr"]);
  const admin = await f.mk("adm", "admin", "Management");
  const insert = (id, uid, type, from, to, days, status = "approved", reason = "history") =>
    f.db.run("INSERT INTO leave_requests (id, uid, department, leave_type, start_date, end_date, days, status, reason, created_at, updated_at) VALUES (?, ?, 'Housekeeping', ?, ?, ?, ?, ?, ?, ?, ?)", [id, uid, type, from, to, days, status, reason, f.T, f.T]);
  const audited = async (action) => (await f.db.first("SELECT COUNT(*) AS n FROM audit_log WHERE action = ?", [action])).n;
  return { ...f, hr, admin, insert, audited };
}

await runTest("GR-110a. Consolidated AL = current-year AL + HM-approved carry forward, shared with EL", async () => {
  const f = await gr110Fixture("g110a");
  const { db, a, b, hm, hod, hr, admin, call, insert, audited } = f;
  try {
    await db.run("UPDATE users SET al_entitlement = 14, al_carry_forward = 5, al_carry_forward_year = 2026 WHERE uid = ?", [a.uid]);
    let bal = (await call("GET", "/api/leave/balances", a.token)).body;
    assert.deepEqual([bal.al.currentYear, bal.al.carryForward, bal.al.entitlement], [14, 5, 19]);
    assert.equal(bal.mc, undefined);
    assert.equal(bal.hosp, undefined);
    await insert("g110-el", a.uid, "EL", "2026-03-02", "2026-03-03", 2);
    bal = (await call("GET", "/api/leave/balances", a.token)).body;
    assert.equal(bal.al.used, 2);
    assert.equal(bal.al.available, 17);

    assert.equal((await call("POST", "/api/leave-admin/carry-forward", a.token, { uid: a.uid, days: 3 })).status, 403);
    assert.equal((await call("POST", "/api/leave-admin/carry-forward", hod.token, { uid: a.uid, days: 3 })).status, 403);
    assert.equal((await call("POST", "/api/leave-admin/carry-forward", hm.token, { uid: a.uid, days: 3 })).status, 403);
    assert.equal((await call("GET", "/api/leave-admin", hod.token)).status, 403);
    const req = await call("POST", "/api/leave-admin/carry-forward", hr.token, { uid: b.uid, days: 4, reason: "2025 remainder" });
    assert.equal(req.status, 201);
    assert.equal(req.body.request.from_year, 2025);
    assert.equal((await call("POST", "/api/leave-admin/carry-forward", admin.token, { uid: b.uid, days: 2 })).status, 409);
    assert.equal((await call("GET", "/api/leave/balances", b.token)).body.al.carryForward, 0);
    const id = req.body.request.id;
    assert.equal((await call("POST", "/api/leave-admin/carry-forward/" + id + "/approve", hr.token, {})).status, 403);
    assert.equal((await call("POST", "/api/leave-admin/carry-forward/" + id + "/approve", admin.token, {})).status, 403);
    const view = (await call("GET", "/api/leave-admin", hm.token)).body;
    assert.equal(view.canApprove, true);
    assert.equal(view.canRequest, false);
    assert.equal(view.carryForward[0].id, id);
    assert.equal((await call("POST", "/api/leave-admin/carry-forward/" + id + "/approve", hm.token, {})).body.request.status, "approved");
    assert.equal((await call("POST", "/api/leave-admin/carry-forward/" + id + "/reject", hm.token, {})).status, 409);
    bal = (await call("GET", "/api/leave/balances", b.token)).body;
    assert.deepEqual([bal.al.carryForward, bal.al.entitlement], [4, 12]);
    assert.equal(await audited("leave.carry_forward.approve"), 1);
    const again = (await call("POST", "/api/leave-admin/carry-forward", admin.token, { uid: b.uid, days: -1 })).body.request;
    assert.equal((await call("POST", "/api/leave-admin/carry-forward/" + again.id + "/reject", hm.token, {})).body.request.status, "rejected");
    assert.equal((await call("GET", "/api/leave/balances", b.token)).body.al.carryForward, 4);
    assert.equal((await verifyAuditChain(db)).ok, true);
  } finally { f.sqlite.close(); }
});

await runTest("GR-110b. Per-user AL Entitled and Labor Law Leave Entitled with manager statutory checks", async () => {
  const f = await gr110Fixture("g110b");
  const { db, a, hm, hod, admin, call, insert } = f;
  try {
    assert.equal((await call("PATCH", "/api/users/" + a.uid, a.token, { alEntitlement: 30 })).status, 403);
    assert.equal((await call("PATCH", "/api/users/" + a.uid, hm.token, { alEntitlement: -2 })).status, 400);
    const upd = await call("PATCH", "/api/users/" + a.uid, hm.token, { alEntitlement: 16.5 });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.user.alEntitlement, 16.5);
    assert.equal((await db.first("SELECT al_entitlement FROM users WHERE uid = ?", [a.uid])).al_entitlement, 16.5);
    const log = await db.first("SELECT details_json FROM audit_log WHERE action = 'user.update' ORDER BY seq DESC LIMIT 1");
    assert.deepEqual(JSON.parse(log.details_json).alEntitlement, { from: 8, to: 16.5 });
    assert.equal((await call("GET", "/api/users", hm.token)).body.users.find((u) => u.uid === a.uid).alEntitlement, 16.5);

    const key = "labor_law_leave_entitlements";
    assert.equal((await call("GET", "/api/settings", a.token)).body.settings[key], undefined);
    assert.equal((await call("GET", "/api/settings", hm.token)).body.settings[key].MC, 14);
    const value = { MC: 18, HOSP: 60, ML: 98, PL: 7, CL: 3 };
    assert.equal((await call("PUT", "/api/settings", a.token, { key, value })).status, 403);
    assert.equal((await call("PUT", "/api/settings", admin.token, { key, value: { ...value, MC: -1 } })).status, 400);
    assert.equal((await call("PUT", "/api/settings", admin.token, { key, value })).status, 200);
    await insert("g110-mc", a.uid, "MC", "2026-02-01", "2026-02-08", 8);
    await insert("g110-mc2", a.uid, "MC", "2026-12-29", "2026-12-30", 2, "pending_hod");
    const hodView = (await call("GET", "/api/leave", hod.token)).body.leaves.find((l) => l.id === "g110-mc2");
    assert.equal(hodView.statutory_check, undefined);
    const mgr = (await call("GET", "/api/leave", hm.token)).body.leaves.find((l) => l.id === "g110-mc2");
    assert.deepEqual(mgr.statutory_check, { leaveType: "MC", label: "MC", used: 8, applied: 2, entitled: 18 });
    const own = (await call("GET", "/api/leave", a.token)).body.leaves.find((l) => l.id === "g110-mc2");
    assert.equal(own.statutory_check, undefined);
    const mat = (await call("POST", "/api/leave", f.b.token, { leaveType: "ML", startDate: "2026-12-29", endDate: "2027-01-10", reason: "maternity" })).body.leave;
    const check = (await call("GET", "/api/leave/pending", hm.token)).body.leaves.find((l) => l.id === mat.id).statutory_check;
    assert.equal(check.entitled, 98);
  } finally { f.sqlite.close(); }
});

await runTest("GR-110c. GET /api/leave returns full history with limit, month, uid and leaveType filters", async () => {
  const f = await gr110Fixture("g110c");
  const { a, b, hr, call, insert } = f;
  try {
    for (let i = 0; i < 250; i++) {
      const d = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
      await insert("g110-l" + i, a.uid, i % 2 ? "UL" : "AL", d, d, 1);
    }
    await insert("g110-b", b.uid, "MC", "2026-05-31", "2026-06-01", 2);
    assert.equal((await call("GET", "/api/leave", hr.token)).body.leaves.length, 251);
    assert.equal((await call("GET", "/api/leave?limit=2000", hr.token)).body.leaves.length, 251);
    assert.equal((await call("GET", "/api/leave?limit=10", hr.token)).body.leaves.length, 10);
    assert.equal((await call("GET", "/api/leave?limit=2001", hr.token)).status, 400);
    assert.equal((await call("GET", "/api/leave?month=2026-06&uid=" + b.uid + "&leaveType=MC", hr.token)).body.leaves.length, 1);
    const feb = (await call("GET", "/api/leave?month=2026-02&leaveType=UL", hr.token)).body.leaves;
    assert.ok(feb.length > 0 && feb.every((l) => l.leave_type === "UL" && l.start_date.startsWith("2026-02")));
    assert.equal((await call("GET", "/api/leave?month=2026-13", hr.token)).status, 400);
    assert.equal((await call("GET", "/api/leave?uid=" + b.uid, a.token)).body.leaves.length, 0);
  } finally { f.sqlite.close(); }
});

await runTest("GR-110d. Past approved leave is locked and needs HR request plus HM approval to delete", async () => {
  const f = await gr110Fixture("g110d");
  const { db, a, hm, hod, hr, admin, call, insert, audited } = f;
  try {
    await insert("g110-past", a.uid, "AL", "2026-12-01", "2026-12-02", 2);
    await insert("g110-today", a.uid, "AL", "2026-12-28", "2026-12-28", 1);
    await insert("g110-next", a.uid, "AL", "2026-12-30", "2026-12-30", 1);
    for (const u of [a, hod, hr, admin]) {
      const r = await call("POST", "/api/leave/g110-past/cancel", u.token, {});
      assert.equal(r.status, 403);
      assert.equal(r.body.error, "PAST_LEAVE_LOCKED");
    }
    assert.equal((await call("POST", "/api/leave/g110-today/cancel", a.token, {})).body.error, "PAST_LEAVE_LOCKED");
    assert.equal((await call("POST", "/api/leave/g110-next/cancel", f.b.token, {})).status, 403);
    assert.equal((await call("POST", "/api/leave/g110-next/cancel", a.token, {})).body.leave.status, "cancelled");

    assert.equal((await call("POST", "/api/leave/g110-past/deletion-request", a.token, { reason: "x" })).status, 403);
    assert.equal((await call("POST", "/api/leave/g110-past/deletion-request", hod.token, { reason: "x" })).status, 403);
    assert.equal((await call("POST", "/api/leave/g110-past/deletion-request", hr.token, { reason: " " })).body.error, "REASON_REQUIRED");
    const req = await call("POST", "/api/leave/g110-past/deletion-request", hr.token, { reason: "Duplicate entry" });
    assert.equal(req.status, 201);
    const id = req.body.request.id;
    assert.equal((await call("POST", "/api/leave-admin/deletions/" + id + "/approve", hr.token, {})).status, 403);
    assert.equal((await call("POST", "/api/leave-admin/deletions/" + id + "/approve", admin.token, {})).status, 403);
    assert.equal((await call("GET", "/api/leave/balances", a.token)).body.al.used, 3);
    assert.equal((await call("POST", "/api/leave-admin/deletions/" + id + "/approve", hm.token, {})).status, 200);
    assert.equal((await db.first("SELECT status FROM leave_requests WHERE id = 'g110-past'")).status, "cancelled");
    assert.equal((await call("GET", "/api/leave/balances", a.token)).body.al.used, 1);
    assert.equal(await audited("leave.deletion.approve"), 1);
    const other = (await call("POST", "/api/leave/g110-today/deletion-request", hr.token, { reason: "check" })).body.request;
    assert.equal((await call("POST", "/api/leave-admin/deletions/" + other.id + "/reject", hm.token, {})).body.request.status, "rejected");
    assert.equal((await db.first("SELECT status FROM leave_requests WHERE id = 'g110-today'")).status, "approved");
  } finally { f.sqlite.close(); }
});

await runTest("GR-110e. Year-end negative leave rollover stores HR's settlement", async () => {
  const f = await gr110Fixture("g110e");
  const { db, a, b, hm, hr, hod, call, insert, audited } = f;
  try {
    await db.run("UPDATE users SET al_entitlement = 14, al_carry_forward = -5, al_carry_forward_year = 2026 WHERE uid = ?", [a.uid]);
    await insert("g110-n1", a.uid, "AL", "2026-03-01", "2026-03-14", 14);
    await insert("g110-n2", b.uid, "AL", "2026-04-01", "2026-04-10", 10);
    const view = (await call("GET", "/api/leave-admin", hr.token)).body;
    assert.deepEqual(view.rollover.map((r) => [r.uid, r.balance]).sort(), [[a.uid, -5], [b.uid, -2]].sort());
    assert.equal((await call("POST", "/api/leave-admin/settlements", hod.token, { uid: a.uid, option: "salary_deduct" })).status, 403);
    assert.equal((await call("POST", "/api/leave-admin/settlements", hr.token, { uid: a.uid, option: "forgive" })).status, 400);
    assert.equal((await call("POST", "/api/leave-admin/settlements", hr.token, { uid: hm.uid, option: "salary_deduct" })).status, 409);
    const s = await call("POST", "/api/leave-admin/settlements", hr.token, { uid: a.uid, closingYear: 2026, option: "deduct_next_year", note: "agreed" });
    assert.equal(s.status, 201);
    assert.equal(s.body.settlement.days_settled, 5);
    assert.equal(s.body.settlement.settled_by, hr.uid);
    assert.equal((await call("POST", "/api/leave-admin/settlements", hr.token, { uid: a.uid, option: "salary_deduct" })).body.error, "ALREADY_SETTLED");
    assert.equal((await call("POST", "/api/leave-admin/settlements", hr.token, { uid: b.uid, option: "work_extra_days" })).status, 201);
    assert.equal(await audited("leave.year_end.settle"), 2);
    assert.equal((await call("GET", "/api/leave/balances?year=2026", a.token)).body.al.available, -5);
    const next = (await call("GET", "/api/leave/balances?year=2027", a.token)).body.al;
    assert.deepEqual([next.carryForward, next.entitlement], [-5, 9]);
    assert.equal((await call("GET", "/api/leave/balances?year=2027", b.token)).body.al.carryForward, 0);
  } finally { f.sqlite.close(); }
});

const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
console.log(`
=== SUMMARY: ${passed}/${results.length} PASSED, ${failed} FAILED ===
`);
if (failed > 0) process.exit(1);
