import assert from "node:assert/strict";
import { createUserProfile, loginWithMobile } from "../src/auth.ts";
import { createOpsApp } from "../src/app.ts";
import { createSqlAdapterFromSqlDatabase } from "../src/framework/db.ts";
import { openMigratedSqlite } from "../src/local-server.ts";

const NOW = new Date("2027-01-02T02:00:00.000Z");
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
    createUserProfile(db, boot, { uid, staffCode: uid, name: extra.name || uid, mobile: extra.mobile, password: "Password!123", role, department, nickname: extra.nickname, attendanceStartsFrom: extra.attendanceStartsFrom }, NOW);
  await mk("w3-su", "superuser", "", { mobile: "+60128888001", name: "Super User" });
  await mk("w3-admin", "admin", "Management", { mobile: "+60128888002", name: "Admin User" });
  await mk("w3-hm", "hm", "Management", { mobile: "+60128888003", name: "Hotel Manager" });
  await mk("w3-hr", "hr", "HR", { mobile: "+60128888004", name: "HR User" });
  await mk("w3-hod", "hod", "Housekeeping", { mobile: "+60128888005", name: "HK Manager" });
  await mk("w3-staff", "staff", "Housekeeping", { mobile: "+60128888006", name: "Day Staff" });
  await mk("w3-missing", "staff", "Housekeeping", { mobile: "+60128888007", name: "Missing Start" });
  await mk("w3-set", "staff", "Housekeeping", { mobile: "+60128888008", name: "Already Set", attendanceStartsFrom: "2026-01-01" });
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60128888001"),
    admin: await tokenOf("+60128888002"),
    hm: await tokenOf("+60128888003"),
    hr: await tokenOf("+60128888004"),
    hod: await tokenOf("+60128888005"),
    staff: await tokenOf("+60128888006"),
  };
  const sql = createSqlAdapterFromSqlDatabase(db);
  const app = createOpsApp({ sql, db, now: NOW, routerEnv: { vapidPublicKey: "BWave3PublicKeyForTestsOnlyxxxxxxxxxxxx" } });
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
    console.error("wave3.invalid_json", res.status, text, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

async function seedClockIn(db, uid, workDate) {
  const nowIso = NOW.toISOString();
  const written = await db.run(
    `INSERT INTO attendance_daily_ledger
      (id, tenant_id, uid, work_date, day_type, shift_code, shift_start, shift_end, break_minutes, clock_in_at, clock_in_time, clock_in_flags, created_at, updated_at)
     VALUES (?, 'myciti', ?, ?, 'W', 'HK-DAY', '08:00', '17:00', 60, ?, '08:00', '[]', ?, ?)`,
    ["led-" + uid + "-" + workDate, uid, workDate, workDate + "T00:00:00.000Z", nowIso, nowIso],
  );
  if (written.changes < 1) {
    console.error("wave3.ledger_insert_failed", uid, workDate);
    throw new Error("Failed to seed clock-in");
  }
}

console.log("\nAttendance parity wave 3\n");

await runTest("shift extras persist through POST and GET /api/shifts", async () => {
  const { tokens, app } = await fixture();
  const created = await opsCall(app, "POST", "/api/shifts", tokens.hm, {
    code: "HK_W3",
    name: "HK Wave3",
    department: "Housekeeping",
    startTime: "08:00",
    endTime: "17:00",
    breakMinutes: 60,
    halfDay: true,
    nightAllowance: true,
    color: "#dcfce7",
  });
  assert.equal(created.status, 201, await created.clone().text());
  const createdBody = await jsonOf(created);
  assert.equal(createdBody.shift.halfDay, true);
  assert.equal(createdBody.shift.nightAllowance, true);
  assert.equal(createdBody.shift.color, "#dcfce7");
  assert.equal(createdBody.shift.paidHours, 8);
  const listed = await jsonOf(await opsCall(app, "GET", "/api/shifts?includeInactive=1", tokens.hm));
  const row = listed.shifts.find((s) => s.code === "HK_W3");
  assert.ok(row);
  assert.equal(row.halfDay, true);
  assert.equal(row.nightAllowance, true);
  assert.equal(row.color, "#dcfce7");
});

await runTest("bulk attendance start date uses first clock-in and enforces RBAC", async () => {
  const { db, tokens, app } = await fixture();
  await seedClockIn(db, "w3-missing", "2026-11-03");
  await seedClockIn(db, "w3-missing", "2026-12-01");
  await seedClockIn(db, "w3-staff", "2026-10-15");
  const staffDenied = await opsCall(app, "POST", "/api/attendance/start-from-first-clock-in", tokens.staff, { allMissing: true });
  assert.equal(staffDenied.status, 403);
  const hodDenied = await opsCall(app, "POST", "/api/attendance/start-from-first-clock-in", tokens.hod, { allMissing: true });
  assert.equal(hodDenied.status, 403);
  const hmDenied = await opsCall(app, "POST", "/api/attendance/start-from-first-clock-in", tokens.hm, { uids: ["w3-missing"] });
  assert.equal(hmDenied.status, 403);
  const selected = await opsCall(app, "POST", "/api/attendance/start-from-first-clock-in", tokens.hr, { uids: ["w3-missing", "w3-set"] });
  assert.equal(selected.status, 200, await selected.clone().text());
  const selectedBody = await jsonOf(selected);
  assert.equal(selectedBody.updated, 1);
  assert.equal(selectedBody.skipped, 1);
  const missing = await db.first("SELECT attendance_starts_from FROM users WHERE uid = ?", ["w3-missing"]);
  assert.equal(missing.attendance_starts_from, "2026-11-03");
  const already = await db.first("SELECT attendance_starts_from FROM users WHERE uid = ?", ["w3-set"]);
  assert.equal(already.attendance_starts_from, "2026-01-01");
  const bulk = await opsCall(app, "POST", "/api/attendance/start-from-first-clock-in", tokens.admin, { allMissing: true });
  assert.equal(bulk.status, 200, await bulk.clone().text());
  const bulkBody = await jsonOf(bulk);
  assert.ok(bulkBody.updated >= 1);
  const staffRow = await db.first("SELECT attendance_starts_from FROM users WHERE uid = ?", ["w3-staff"]);
  assert.equal(staffRow.attendance_starts_from, "2026-10-15");
  const audit = await db.all("SELECT * FROM audit_log WHERE action = ?", ["attendance.start_from_first_clock_in"]);
  assert.ok(audit.length >= 2);
});

await runTest("push subscribe and unsubscribe persist per user", async () => {
  const { db, tokens, app } = await fixture();
  const config = await opsCall(app, "GET", "/api/push/config", tokens.staff);
  assert.equal(config.status, 200, await config.clone().text());
  const configBody = await jsonOf(config);
  assert.equal(configBody.configured, true);
  assert.equal(configBody.vapidPublicKey, "BWave3PublicKeyForTestsOnlyxxxxxxxxxxxx");
  const sub = await opsCall(app, "POST", "/api/push/subscribe", tokens.staff, {
    endpoint: "https://push.example.test/sub/w3-staff",
    keys: { p256dh: "p256dh-test-key", auth: "auth-test-key" },
  });
  assert.equal(sub.status, 200, await sub.clone().text());
  const stored = await db.first("SELECT value_json FROM settings WHERE key = ?", ["push_subscriptions"]);
  assert.ok(stored);
  const parsed = JSON.parse(stored.value_json);
  assert.equal(parsed["w3-staff"].endpoint, "https://push.example.test/sub/w3-staff");
  const settings = await jsonOf(await opsCall(app, "GET", "/api/settings", tokens.staff));
  assert.equal(settings.settings.push_subscriptions, undefined);
  const unsub = await opsCall(app, "DELETE", "/api/push/subscribe", tokens.staff);
  assert.equal(unsub.status, 200, await unsub.clone().text());
  const after = JSON.parse((await db.first("SELECT value_json FROM settings WHERE key = ?", ["push_subscriptions"])).value_json);
  assert.equal(after["w3-staff"], undefined);
});

const failed = results.filter((r) => !r.pass);
console.log("\nWave3 " + (results.length - failed.length) + "/" + results.length + " passed");
if (failed.length) process.exit(1);
