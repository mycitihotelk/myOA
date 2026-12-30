import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createUserProfile, loginWithMobile } from "../server/src/auth.ts";
import { recordClockPunch, HOTEL_LAT, HOTEL_LNG } from "../server/src/attendance-clock.ts";
import { applyLeave, getLeaveBalances } from "../server/src/leave.ts";
import { countLeaveDays } from "../server/src/leave-days.ts";
import { openMigratedSqlite } from "../server/src/local-server.ts";
import { getSettings, updateSetting } from "../server/src/notifications.ts";
import { cutoffPeriod, DEFAULT_OT_CUTOFF, DEFAULT_SALARY_CUTOFF } from "../server/src/payroll-cutoff.ts";
import { hkClockOutAvailable, hkEndShiftVisible } from "../server/src/hk-shift-window.ts";
import { handleRequest } from "../server/src/router.ts";
import { upsertShift } from "../server/src/rosters.ts";
import { countLeaveDays as clientCountLeaveDays } from "../web/src/leaveDays.ts";
import { cutoffPeriod as clientCutoffPeriod } from "../web/src/payrollCutoff.ts";
import { hkClockOutAvailable as clientClockOut, hkEndShiftVisible as clientEndShift } from "../web/src/hkShiftWindow.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NOW = new Date("2026-12-29T01:00:00.000Z");
const GEO = { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 };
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
  const { db, sqlite } = openMigratedSqlite(":memory:");
  const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, canClaimOt: false, active: true, mustChangePassword: false, anywhere: true };
  const mk = (uid, role, department, extra = {}) =>
    createUserProfile(db, boot, { uid, staffCode: uid, name: extra.name || uid, nickname: extra.nickname, mobile: extra.mobile, password: "Password!123", role, department, anywhere: true, ...extra }, NOW);
  const su = await mk("su", "superuser", "", { mobile: "+60128883001", name: "Owner One", nickname: "Owner" });
  const admin = await mk("admin", "admin", "Management", { mobile: "+60128883002", name: "Admin One", nickname: "Addy" });
  const hm = await mk("hm", "hm", "Management", { mobile: "+60128883003" });
  const hr = await mk("hr", "hr", "HR", { mobile: "+60128883004" });
  const hod = await mk("hod", "hod", "Housekeeping", { mobile: "+60128883005" });
  const hk = await mk("hk", "staff", "Housekeeping", { mobile: "+60128883006", name: "Siti Aminah", nickname: "Siti", attendanceStartsFrom: "2023-01-01" });
  const fo = await mk("fo", "staff", "Front Office", { mobile: "+60128883007", name: "Front Desk", nickname: "Desk", attendanceStartsFrom: "2023-01-01" });
  await upsertShift(db, su, { code: "HK", name: "Morning Shift", department: "Housekeeping", startTime: "08:00", endTime: "17:00", breakMinutes: 60 }, NOW);
  await upsertShift(db, su, { code: "FO", name: "FO Shift", department: "Front Office", startTime: "08:00", endTime: "17:00", breakMinutes: 60 }, NOW);
  await db.run("UPDATE users SET default_shift_code = 'HK', pattern = 'WWWWWWW', al_entitlement = 14 WHERE uid = 'hk'");
  await db.run("UPDATE users SET default_shift_code = 'FO', pattern = 'WWWWWWW', al_entitlement = 14 WHERE uid = 'fo'");
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60128883001"),
    admin: await tokenOf("+60128883002"),
    hm: await tokenOf("+60128883003"),
    hr: await tokenOf("+60128883004"),
    hod: await tokenOf("+60128883005"),
    hk: await tokenOf("+60128883006"),
    fo: await tokenOf("+60128883007"),
  };
  const call = async (method, pathName, token, body, at = NOW) => {
    const r = await handleRequest(db, new Request("https://myoa.local" + pathName, {
      method,
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }), {}, at);
    const text = await r.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text }; }
    return { status: r.status, body: parsed };
  };
  return { db, sqlite, tokens, call, hk, fo, su, admin };
}

await runTest("Salary 26-25 and OT 21-20 cut-offs save, load, and compute periods", async () => {
  const f = await fixture();
  try {
    const defaults = await getSettings(f.db);
    assert.deepEqual(defaults.salary_cutoff, DEFAULT_SALARY_CUTOFF);
    assert.deepEqual(defaults.ot_cutoff, DEFAULT_OT_CUTOFF);
    const savedSalary = await f.call("PUT", "/api/settings", f.tokens.admin, { key: "salary_cutoff", value: { startDay: 26, endDay: 25 } });
    assert.equal(savedSalary.status, 200);
    const savedOt = await f.call("PUT", "/api/settings", f.tokens.admin, { key: "ot_cutoff", value: { startDay: 21, endDay: 20 } });
    assert.equal(savedOt.status, 200);
    const loaded = await f.call("GET", "/api/settings", f.tokens.admin);
    assert.equal(loaded.status, 200);
    assert.deepEqual(loaded.body.settings.salary_cutoff, { startDay: 26, endDay: 25 });
    assert.deepEqual(loaded.body.settings.ot_cutoff, { startDay: 21, endDay: 20 });
    const storedSalary = f.sqlite.prepare("SELECT value_json FROM settings WHERE key = 'salary_cutoff'").get();
    const storedOt = f.sqlite.prepare("SELECT value_json FROM settings WHERE key = 'ot_cutoff'").get();
    assert.equal(storedSalary.value_json, JSON.stringify({ startDay: 26, endDay: 25 }));
    assert.equal(storedOt.value_json, JSON.stringify({ startDay: 21, endDay: 20 }));
    assert.deepEqual(cutoffPeriod("2026-12-20", DEFAULT_SALARY_CUTOFF), { start: "2026-11-26", end: "2026-12-25", label: "2026-11-26 – 2026-12-25" });
    assert.deepEqual(cutoffPeriod("2026-12-29", DEFAULT_SALARY_CUTOFF), { start: "2026-12-26", end: "2027-01-25", label: "2026-12-26 – 2027-01-25" });
    assert.deepEqual(cutoffPeriod("2026-12-20", DEFAULT_OT_CUTOFF), { start: "2026-11-21", end: "2026-12-20", label: "2026-11-21 – 2026-12-20" });
    assert.deepEqual(cutoffPeriod("2026-12-29", DEFAULT_OT_CUTOFF), { start: "2026-12-21", end: "2027-01-20", label: "2026-12-21 – 2027-01-20" });
    assert.deepEqual(clientCutoffPeriod("2026-12-29", DEFAULT_SALARY_CUTOFF).start, "2026-12-26");
    const custom = await updateSetting(f.db, f.admin, "salary_cutoff", { startDay: 16, endDay: 15 }, NOW);
    assert.deepEqual(custom.value, { startDay: 16, endDay: 15 });
    const after = await getSettings(f.db);
    assert.deepEqual(after.salary_cutoff, { startDay: 16, endDay: 15 });
  } finally {
    f.sqlite.close();
  }
});

await runTest("Multi-day leave excludes Sundays and public holidays; half-day stays 0.5", async () => {
  const holidays = new Set(["2026-12-25"]);
  const rangeHolidays = new Set(["2027-01-01"]);
  assert.equal(countLeaveDays("2026-12-31", "2027-01-04", null, "AL", rangeHolidays), 3);
  assert.equal(countLeaveDays("2027-01-03", "2027-01-03", null, "AL", rangeHolidays), 0);
  assert.equal(countLeaveDays("2026-12-30", "2026-12-30", "AM", "AL", rangeHolidays), 0.5);
  assert.equal(clientCountLeaveDays("2026-12-31", "2027-01-04", false, "Annual", rangeHolidays), 3);
  const f = await fixture();
  try {
    await f.db.run("INSERT INTO national_holidays (date, name, state, source, created_at, updated_at) VALUES ('2027-01-01', 'New Year', 'National', 'test', ?, ?)", [NOW.toISOString(), NOW.toISOString()]);
    const applied = await f.call("POST", "/api/leave", f.tokens.hk, { leaveType: "AL", startDate: "2026-12-31", endDate: "2027-01-04", days: 3, reason: "year end" });
    assert.equal(applied.status, 201);
    assert.equal(applied.body.leave.days, 3);
    const half = await f.call("POST", "/api/leave", f.tokens.fo, { leaveType: "UL", startDate: "2026-12-30", endDate: "2026-12-30", halfDay: "AM", days: 0.5, reason: "clinic" });
    assert.equal(half.status, 201);
    assert.equal(half.body.leave.days, 0.5);
    const sunday = await f.call("POST", "/api/leave", f.tokens.hk, { leaveType: "UL", startDate: "2027-01-03", endDate: "2027-01-03", days: 1, reason: "sunday" });
    assert.equal(sunday.status, 400);
    assert.equal(sunday.body.error, "LEAVE_NO_WORKING_DAYS");
  } finally {
    f.sqlite.close();
  }
});

await runTest("Negative AL balance shows real used days and negative remaining", async () => {
  const f = await fixture();
  try {
    const stamp = NOW.toISOString();
    await f.db.run(
      `INSERT INTO leave_requests (id, uid, department, leave_type, start_date, end_date, half_day, days, status, reason, created_at, updated_at)
       VALUES ('lv-over-1', 'hk', 'Housekeeping', 'AL', '2026-12-01', '2026-12-23', NULL, 20, 'approved', 'imported over entitlement', ?, ?)`,
      [stamp, stamp],
    );
    const bal = await getLeaveBalances(f.db, "hk", 2026, NOW);
    assert.equal(bal.al.entitlement, 14);
    assert.equal(bal.al.used, 20);
    assert.equal(bal.al.available, -6);
    const api = await f.call("GET", "/api/leave/balances", f.tokens.hk);
    assert.equal(api.status, 200);
    assert.equal(api.body.al.used, 20);
    assert.equal(api.body.al.available, -6);
    const row = f.sqlite.prepare("SELECT days, status FROM leave_requests WHERE id = 'lv-over-1'").get();
    assert.equal(row.days, 20);
    assert.equal(row.status, "approved");
  } finally {
    f.sqlite.close();
  }
});

await runTest("HK End Shift opens 60 minutes before shift end and Clock Out opens 15 minutes before", async () => {
  const endMs = Date.parse("2026-12-29T09:00:00.000Z");
  assert.equal(hkEndShiftVisible(endMs - 61 * 60_000, endMs), false);
  assert.equal(hkEndShiftVisible(endMs - 60 * 60_000, endMs), true);
  assert.equal(hkClockOutAvailable(endMs - 16 * 60_000, endMs), false);
  assert.equal(hkClockOutAvailable(endMs - 15 * 60_000, endMs), true);
  assert.equal(clientEndShift(endMs - 60 * 60_000, endMs), true);
  assert.equal(clientClockOut(endMs - 15 * 60_000, endMs), true);
  const f = await fixture();
  try {
    const inn = await recordClockPunch(f.db, f.hk, { action: "in", geo: GEO }, new Date("2026-12-29T00:05:00.000Z"));
    assert.ok(inn.ledger.clock_in_at);
    await assert.rejects(
      () => recordClockPunch(f.db, f.hk, { action: "out", geo: GEO }, new Date("2026-12-29T08:30:00.000Z")),
      (e) => e.status === 400 && e.code === "CLOCK_OUT_TOO_EARLY",
    );
    const out = await recordClockPunch(f.db, f.hk, { action: "out", geo: GEO }, new Date("2026-12-29T08:45:00.000Z"));
    assert.ok(out.ledger.clock_out_at);
    const foIn = await recordClockPunch(f.db, f.fo, { action: "in", geo: GEO }, new Date("2026-12-29T00:05:00.000Z"));
    assert.ok(foIn.ledger.clock_in_at);
    const foOut = await recordClockPunch(f.db, f.fo, { action: "out", geo: GEO }, new Date("2026-12-29T08:30:00.000Z"));
    assert.ok(foOut.ledger.clock_out_at);
  } finally {
    f.sqlite.close();
  }
});

await runTest("UI source removes Start Shift, centers Staff Announcement, and keeps nickname display helper", async () => {
  const app = fs.readFileSync(path.join(root, "web/src/App.tsx"), "utf8");
  assert.equal(app.includes("Start Shift"), false);
  assert.equal(app.includes("Last 10 notices"), false);
  assert.equal(app.includes("announce-tile"), true);
  assert.equal(app.includes("staff-announcement-badge"), true);
  assert.equal(app.includes("displayName(staff)"), true);
  const leaveUi = fs.readFileSync(path.join(root, "web/src/screens/LeaveModuleScreen.tsx"), "utf8");
  assert.equal(leaveUi.includes("leave-days-preview"), true);
  assert.equal(leaveUi.includes("leave-balance-available"), true);
});

const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
console.log("TOTAL " + results.length + " PASS " + passed + " FAIL " + failed);
if (failed) process.exit(1);
