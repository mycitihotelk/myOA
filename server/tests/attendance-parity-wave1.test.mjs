import assert from "node:assert/strict";
import { createUserProfile, loginWithMobile } from "../src/auth.ts";
import { createOpsApp } from "../src/app.ts";
import { createSqlAdapterFromSqlDatabase } from "../src/framework/db.ts";
import { openMigratedSqlite } from "../src/local-server.ts";
import { HOTEL_LAT, HOTEL_LNG } from "../src/attendance-clock.ts";

const NOW = new Date("2026-12-21T02:00:00.000Z");
const TODAY = "2026-12-21";
const PAST = "2026-12-18";
const results = [];

async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log("  [PASS] " + name);
  } catch (err) {
    results.push({ name, pass: false, error: err instanceof Error ? err.message : String(err) });
    console.error("  [FAIL] " + name + ": " + (err instanceof Error ? err.stack : err));
  }
}

async function fixture() {
  const { db } = openMigratedSqlite(":memory:");
  const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, canClaimOt: false, active: true, mustChangePassword: false, anywhere: true };
  const mk = (uid, role, department, extra = {}) =>
    createUserProfile(db, boot, { uid, staffCode: uid, name: extra.name || uid, mobile: extra.mobile, password: "Password!123", role, department, nickname: extra.nickname }, NOW);
  await mk("w1-su", "superuser", "", { mobile: "+60128886001", name: "Super User" });
  await mk("w1-admin", "admin", "Management", { mobile: "+60128886002", name: "Admin User" });
  await mk("w1-hm", "hm", "Management", { mobile: "+60128886003", name: "Hotel Manager" });
  await mk("w1-hr", "hr", "HR", { mobile: "+60128886004", name: "HR User" });
  await mk("w1-hod", "hod", "Housekeeping", { mobile: "+60128886005", name: "HK Manager" });
  await mk("w1-fohod", "hod", "Front Office", { mobile: "+60128886006", name: "FO Manager" });
  await mk("w1-staff", "staff", "Housekeeping", { mobile: "+60128886007", name: "Day Staff", nickname: "Day" });
  await mk("w1-fo", "staff", "Front Office", { mobile: "+60128886008", name: "FO Staff", nickname: "FO" });
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60128886001"),
    admin: await tokenOf("+60128886002"),
    hm: await tokenOf("+60128886003"),
    hr: await tokenOf("+60128886004"),
    hod: await tokenOf("+60128886005"),
    fohod: await tokenOf("+60128886006"),
    staff: await tokenOf("+60128886007"),
    fo: await tokenOf("+60128886008"),
  };
  const sql = createSqlAdapterFromSqlDatabase(db);
  const app = createOpsApp({ sql, db, now: NOW });
  return { db, tokens, app };
}

function opsCall(app, method, path, token, body) {
  return app.request("https://myoa.local" + path, {
    method,
    headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function jsonOf(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (err) {
    console.error("wave1.invalid_json", res.status, text, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

console.log("\nAttendance parity wave 1\n");

await runTest("monthly history loads with period and yearMonth", async () => {
  const { db, tokens, app } = await fixture();
  await db.run(
    `INSERT INTO attendance_daily_ledger (id, tenant_id, uid, work_date, day_type, clock_in_time, clock_out_time, late_minutes, normal_shift_hours, created_at, updated_at)
     VALUES ('led-past', 'myciti', 'w1-staff', ?, 'W', '08:12', '17:00', 12, 8, ?, ?)`,
    [PAST, NOW.toISOString(), NOW.toISOString()],
  );
  const byPeriod = await opsCall(app, "GET", "/api/reports/monthly?period=2026-12", tokens.hm);
  assert.equal(byPeriod.status, 200, await byPeriod.clone().text());
  const periodBody = await jsonOf(byPeriod);
  assert.equal(periodBody.periodKey, "2026-12");
  assert.ok(Array.isArray(periodBody.ledgers));
  assert.ok(periodBody.ledgers.some((r) => r.uid === "w1-staff" && r.work_date === PAST && r.clock_in_time === "08:12"));
  const byYearMonth = await opsCall(app, "GET", "/api/reports/monthly?yearMonth=2026-12", tokens.hm);
  assert.equal(byYearMonth.status, 200, await byYearMonth.clone().text());
  const ymBody = await jsonOf(byYearMonth);
  assert.ok(ymBody.ledgers.some((r) => r.work_date === PAST));
  const staffMonthly = await opsCall(app, "GET", "/api/reports/monthly?period=2026-12", tokens.staff);
  assert.equal(staffMonthly.status, 200, await staffMonthly.clone().text());
  const staffBody = await jsonOf(staffMonthly);
  assert.ok(staffBody.ledgers.every((r) => r.uid === "w1-staff"));
});

await runTest("register history loads with period and yearMonth", async () => {
  const { db, tokens, app } = await fixture();
  await db.run(
    `INSERT INTO attendance_daily_ledger (id, tenant_id, uid, work_date, day_type, clock_in_time, clock_out_time, late_minutes, normal_shift_hours, created_at, updated_at)
     VALUES ('led-reg', 'myciti', 'w1-staff', ?, 'W', '08:00', '17:00', 0, 8, ?, ?)`,
    [PAST, NOW.toISOString(), NOW.toISOString()],
  );
  const byPeriod = await opsCall(app, "GET", "/api/reports/register/w1-staff?period=2026-12", tokens.staff);
  assert.equal(byPeriod.status, 200, await byPeriod.clone().text());
  const periodBody = await jsonOf(byPeriod);
  assert.ok((periodBody.entries || periodBody.ledgers).some((r) => r.work_date === PAST));
  const byYearMonth = await opsCall(app, "GET", "/api/reports/register/w1-staff?yearMonth=2026-12", tokens.hod);
  assert.equal(byYearMonth.status, 200, await byYearMonth.clone().text());
});

await runTest("attendance correction persists including excuseLate", async () => {
  const { tokens, app } = await fixture();
  const missingReason = await opsCall(app, "POST", "/api/attendance/correct", tokens.hm, { uid: "w1-staff", workDate: PAST, markPresent: true, reason: "" });
  assert.equal(missingReason.status, 400);
  const marked = await opsCall(app, "POST", "/api/attendance/correct", tokens.hm, { uid: "w1-staff", workDate: PAST, markPresent: true, reason: "Missed punch, confirmed on floor" });
  assert.equal(marked.status, 200, await marked.clone().text());
  const markedBody = await jsonOf(marked);
  assert.equal(markedBody.ledger.work_date, PAST);
  assert.ok(markedBody.ledger.clock_in_time);
  const edited = await opsCall(app, "POST", "/api/attendance/correct", tokens.hm, { uid: "w1-staff", workDate: PAST, clockIn: "08:25", clockOut: "17:00", reason: "Corrected late clock-in" });
  assert.equal(edited.status, 200, await edited.clone().text());
  const excused = await opsCall(app, "POST", "/api/attendance/correct", tokens.hr, { uid: "w1-staff", workDate: PAST, excuseLate: true, reason: "Traffic accident excused" });
  assert.equal(excused.status, 200, await excused.clone().text());
  const excusedBody = await jsonOf(excused);
  assert.equal(Number(excusedBody.ledger.excused), 1);
  assert.equal(Number(excusedBody.ledger.late_minutes), 0);
  const register = await opsCall(app, "GET", "/api/reports/register/w1-staff?period=2026-12", tokens.hm);
  const registerBody = await jsonOf(register);
  const row = (registerBody.entries || registerBody.ledgers).find((r) => r.work_date === PAST);
  assert.equal(row.clock_in_time, "08:25");
  assert.equal(Number(row.excused), 1);
  const staffDenied = await opsCall(app, "POST", "/api/attendance/correct", tokens.staff, { uid: "w1-staff", workDate: PAST, markPresent: true, reason: "self" });
  assert.equal(staffDenied.status, 403);
});

await runTest("OT edit void delete persist with RBAC and ledger sync", async () => {
  const { db, tokens, app } = await fixture();
  const created = await opsCall(app, "POST", "/api/ot", tokens.hm, { targetUid: "w1-staff", workDate: PAST, startTime: "18:00", endTime: "20:00", reason: "Banquet cover" });
  assert.equal(created.status, 201, await created.clone().text());
  const createdBody = await jsonOf(created);
  const otId = createdBody.ot.id;
  await db.run("UPDATE ot_requests SET ot_clock_in_at = ?, ot_clock_in_time = '18:00', ot_clock_out_at = ?, ot_clock_out_time = '20:00', verified_minutes = 120, status = 'approved', approved_minutes = 120 WHERE id = ?", [NOW.toISOString(), NOW.toISOString(), otId]);
  await db.run(
    `INSERT INTO attendance_daily_ledger (id, tenant_id, uid, work_date, day_type, verified_ot_hours, created_at, updated_at)
     VALUES ('led-ot', 'myciti', 'w1-staff', ?, 'W', 2, ?, ?)`,
    [PAST, NOW.toISOString(), NOW.toISOString()],
  );
  const staffEdit = await opsCall(app, "PATCH", "/api/ot/" + otId, tokens.staff, { startTime: "18:00", endTime: "21:00", correctionReason: "nope" });
  assert.equal(staffEdit.status, 403);
  const edited = await opsCall(app, "PATCH", "/api/ot/" + otId, tokens.hod, { startTime: "18:00", endTime: "21:00", correctionReason: "Extended banquet" });
  assert.equal(edited.status, 200, await edited.clone().text());
  const editedBody = await jsonOf(edited);
  assert.equal(editedBody.ot.end_time, "21:00");
  const listed = await opsCall(app, "GET", "/api/ot?uid=w1-staff&from=2026-12-01&to=2026-12-31", tokens.hm);
  assert.equal(listed.status, 200);
  const listedBody = await jsonOf(listed);
  assert.ok(listedBody.otRequests.some((r) => r.id === otId && r.end_time === "21:00"));
  const voided = await opsCall(app, "POST", "/api/ot/" + otId + "/void", tokens.hod, { reason: "Duplicate OT row" });
  assert.equal(voided.status, 200, await voided.clone().text());
  const ledgerAfterVoid = await db.first("SELECT verified_ot_hours FROM attendance_daily_ledger WHERE uid = 'w1-staff' AND work_date = ?", [PAST]);
  assert.equal(Number(ledgerAfterVoid.verified_ot_hours), 0);
  const created2 = await opsCall(app, "POST", "/api/ot", tokens.hm, { targetUid: "w1-staff", workDate: PAST, startTime: "21:00", endTime: "22:00", reason: "Second OT" });
  const ot2 = (await jsonOf(created2)).ot.id;
  const hodDelete = await opsCall(app, "DELETE", "/api/ot/" + ot2, tokens.hod, { reason: "should fail" });
  assert.equal(hodDelete.status, 403);
  const deleted = await opsCall(app, "DELETE", "/api/ot/" + ot2, tokens.admin, { reason: "Created in error" });
  assert.equal(deleted.status, 200, await deleted.clone().text());
  const gone = await db.first("SELECT id FROM ot_requests WHERE id = ?", [ot2]);
  assert.equal(gone, null);
});

await runTest("post-midnight emergency OT end time persists", async () => {
  const { db, tokens, app } = await fixture();
  const created = await opsCall(app, "POST", "/api/ot", tokens.hod, { targetUid: "w1-staff", workDate: "2026-12-20", startTime: "22:00", endTime: "23:30", isEmergency: true, replacesUid: "w1-hod", reason: "Call-out" });
  assert.ok(created.status === 201 || created.status === 200, await created.clone().text());
  const otId = (await jsonOf(created)).ot.id;
  await db.run("UPDATE ot_requests SET ot_clock_in_at = ?, ot_clock_in_time = '22:05', needs_post_midnight_end_time = 1, is_emergency = 1 WHERE id = ?", ["2026-12-20T14:05:00.000Z", otId]);
  const missing = await opsCall(app, "POST", "/api/ot/" + otId + "/emergency-end-time", tokens.staff, { endTime: "01:10", reason: "" });
  assert.equal(missing.status, 400);
  const saved = await opsCall(app, "POST", "/api/ot/" + otId + "/emergency-end-time", tokens.staff, { endTime: "01:10", reason: "Finished banquet cleanup" });
  assert.equal(saved.status, 200, await saved.clone().text());
  const body = await jsonOf(saved);
  assert.equal(body.ot.ot_clock_out_time, "01:10");
  assert.equal(Number(body.ot.needs_post_midnight_end_time), 0);
});

await runTest("HOD away cover approval requires comment and is blocked when HOD is not away", async () => {
  const { tokens, app } = await fixture();
  const created = await opsCall(app, "POST", "/api/ot", tokens.staff, { workDate: "2026-12-23", startTime: "18:00", endTime: "20:00", reason: "Need cover" });
  assert.equal(created.status, 201, await created.clone().text());
  const otId = (await jsonOf(created)).ot.id;
  const blocked = await opsCall(app, "POST", "/api/ot/" + otId + "/approve", tokens.fohod, { reason: "covering" });
  assert.equal(blocked.status, 403);
  const setAway = await opsCall(app, "PUT", "/api/settings", tokens.hm, { key: "hod_away_uids", value: ["w1-hod"] });
  assert.equal(setAway.status, 200, await setAway.clone().text());
  const noComment = await opsCall(app, "POST", "/api/ot/" + otId + "/approve", tokens.fohod, { reason: "" });
  assert.equal(noComment.status, 400);
  const covered = await opsCall(app, "POST", "/api/ot/" + otId + "/approve", tokens.fohod, { reason: "HK HOD away, covering tonight" });
  assert.equal(covered.status, 200, await covered.clone().text());
  const coveredBody = await jsonOf(covered);
  assert.ok(["pending_hm", "auto_approved", "approved"].includes(coveredBody.ot.status));
});

const failed = results.filter((r) => !r.pass);
console.log("\nWave1 " + (results.length - failed.length) + "/" + results.length + " passed");
if (failed.length) process.exit(1);
