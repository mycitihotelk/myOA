import assert from "node:assert/strict";
import { createUserProfile, loginWithMobile } from "../src/auth.ts";
import { createOpsApp } from "../src/app.ts";
import { createSqlAdapterFromSqlDatabase } from "../src/framework/db.ts";
import { openMigratedSqlite } from "../src/local-server.ts";
import { klParts } from "../src/db.ts";

const NOW = new Date("2026-12-21T02:00:00.000Z");
const TODAY = klParts(NOW).date;
const FUTURE = "2026-12-23";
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
    createUserProfile(db, boot, { uid, staffCode: uid, name: extra.name || uid, mobile: extra.mobile, password: "Password!123", role, department, nickname: extra.nickname }, NOW);
  await mk("ssm-su", "superuser", "", { mobile: "+60128885001", name: "Super User" });
  await mk("ssm-admin", "admin", "Management", { mobile: "+60128885002", name: "Admin User" });
  await mk("ssm-hm", "hm", "Management", { mobile: "+60128885003", name: "Hotel Manager" });
  await mk("ssm-hr", "hr", "HR", { mobile: "+60128885004", name: "HR User" });
  await mk("ssm-hod", "hod", "Housekeeping", { mobile: "+60128885005", name: "HK Manager" });
  await mk("ssm-sup", "supervisor", "Housekeeping", { mobile: "+60128885006", name: "HK Supervisor" });
  await mk("ssm-staff", "staff", "Housekeeping", { mobile: "+60128885007", name: "Day Staff", nickname: "Day" });
  await mk("ssm-fo", "staff", "Front Office", { mobile: "+60128885008", name: "FO Staff", nickname: "FO" });
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60128885001"),
    admin: await tokenOf("+60128885002"),
    hm: await tokenOf("+60128885003"),
    hr: await tokenOf("+60128885004"),
    hod: await tokenOf("+60128885005"),
    supervisor: await tokenOf("+60128885006"),
    staff: await tokenOf("+60128885007"),
  };
  const sql = createSqlAdapterFromSqlDatabase(db);
  const app = createOpsApp({ sql, db, now: NOW });
  return { db, sqlite, tokens, app };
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
    console.error("staff_shift_manager.invalid_json", res.status, text, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

async function seedShifts(app, tokens) {
  const createdHk = await opsCall(app, "POST", "/api/shifts", tokens.hm, { code: "HK_BASE", name: "HK Base", department: "Housekeeping", startTime: "08:00", endTime: "17:00", breakMinutes: 60 });
  assert.equal(createdHk.status, 201, await createdHk.clone().text());
  const createdAlt = await opsCall(app, "POST", "/api/shifts", tokens.hm, { code: "HK_ALT", name: "HK Alt", department: "Housekeeping", startTime: "09:00", endTime: "18:00", breakMinutes: 60 });
  assert.equal(createdAlt.status, 201, await createdAlt.clone().text());
  const createdFo = await opsCall(app, "POST", "/api/shifts", tokens.hm, { code: "FO_BASE", name: "FO Base", department: "Front Office", startTime: "08:00", endTime: "17:00", breakMinutes: 60 });
  assert.equal(createdFo.status, 201, await createdFo.clone().text());
}

async function staffDay(app, token, uid, date) {
  const res = await opsCall(app, "GET", "/api/rosters/effective?yearMonth=2026-12", token);
  assert.equal(res.status, 200, await res.clone().text());
  const body = await jsonOf(res);
  const row = (body.staff || []).find((s) => s.uid === uid);
  assert.ok(row, "staff row missing for " + uid);
  const day = (row.days || []).find((d) => d.date === date);
  assert.ok(day, "day missing for " + date);
  return { row, day };
}

await runTest("explicit day override shows on today and future calendar dates", async () => {
  const f = await fixture();
  try {
    await seedShifts(f.app, f.tokens);
    const assigned = await f.db.run("UPDATE users SET default_shift_code = ?, pattern = ? WHERE uid = ?", ["HK_BASE", "WWWWWWW", "ssm-staff"]);
    assert.equal(assigned.changes, 1);
    const draft = await opsCall(f.app, "POST", "/api/rosters/draft", f.tokens.hod, {
      uid: "ssm-staff",
      yearMonth: "2026-12",
      days: {
        [TODAY]: { dayType: "W", shiftCode: "HK_ALT" },
        [FUTURE]: { dayType: "W", shiftCode: "HK_ALT" },
      },
    });
    assert.equal(draft.status, 200, await draft.clone().text());
    const published = await opsCall(f.app, "POST", "/api/rosters/publish", f.tokens.hod, { uids: ["ssm-staff"], yearMonth: "2026-12" });
    assert.equal(published.status, 200, await published.clone().text());
    const today = await staffDay(f.app, f.tokens.hod, "ssm-staff", TODAY);
    const future = await staffDay(f.app, f.tokens.hod, "ssm-staff", FUTURE);
    assert.equal(today.day.shiftCode, "HK_ALT");
    assert.equal(today.day.calendarCode, "HK_ALT");
    assert.equal(future.day.shiftCode, "HK_ALT");
    assert.equal(future.day.calendarCode, "HK_ALT");
    assert.equal(today.row.defaultShiftCode, "HK_BASE");
  } finally {
    f.sqlite.close();
  }
});

await runTest("hod can update defaultShiftCode for own department staff", async () => {
  const f = await fixture();
  try {
    await seedShifts(f.app, f.tokens);
    const assigned = await f.db.run("UPDATE users SET default_shift_code = ? WHERE uid = ?", ["HK_BASE", "ssm-staff"]);
    assert.equal(assigned.changes, 1);
    const res = await opsCall(f.app, "POST", "/api/rosters/staff-default-shift", f.tokens.hod, { uid: "ssm-staff", defaultShiftCode: "HK_ALT" });
    assert.equal(res.status, 200, await res.clone().text());
    const body = await jsonOf(res);
    assert.equal(body.defaultShiftCode, "HK_ALT");
    const stored = await f.db.first("SELECT default_shift_code FROM users WHERE uid = ?", ["ssm-staff"]);
    assert.equal(stored.default_shift_code, "HK_ALT");
    const audit = await f.db.first("SELECT action, entity_id FROM audit_log WHERE action = ? AND entity_id = ?", ["user.default_shift_change", "ssm-staff"]);
    assert.ok(audit, "permanent shift change was not audit-logged");
  } finally {
    f.sqlite.close();
  }
});

await runTest("hod gets 403 for staff in another department", async () => {
  const f = await fixture();
  try {
    await seedShifts(f.app, f.tokens);
    const assigned = await f.db.run("UPDATE users SET default_shift_code = ? WHERE uid = ?", ["FO_BASE", "ssm-fo"]);
    assert.equal(assigned.changes, 1);
    const res = await opsCall(f.app, "POST", "/api/rosters/staff-default-shift", f.tokens.hod, { uid: "ssm-fo", defaultShiftCode: "FO_BASE" });
    assert.equal(res.status, 403, await res.clone().text());
    const body = await jsonOf(res);
    assert.equal(body.error, "FORBIDDEN");
    const stored = await f.db.first("SELECT default_shift_code FROM users WHERE uid = ?", ["ssm-fo"]);
    assert.equal(stored.default_shift_code, "FO_BASE");
  } finally {
    f.sqlite.close();
  }
});

await runTest("staff and supervisor get 403 when changing defaultShiftCode", async () => {
  const f = await fixture();
  try {
    await seedShifts(f.app, f.tokens);
    const assigned = await f.db.run("UPDATE users SET default_shift_code = ? WHERE uid = ?", ["HK_BASE", "ssm-staff"]);
    assert.equal(assigned.changes, 1);
    const staffRes = await opsCall(f.app, "POST", "/api/rosters/staff-default-shift", f.tokens.staff, { uid: "ssm-staff", defaultShiftCode: "HK_ALT" });
    assert.equal(staffRes.status, 403, await staffRes.clone().text());
    assert.equal((await jsonOf(staffRes)).error, "FORBIDDEN");
    const supRes = await opsCall(f.app, "POST", "/api/rosters/staff-default-shift", f.tokens.supervisor, { uid: "ssm-staff", defaultShiftCode: "HK_ALT" });
    assert.equal(supRes.status, 403, await supRes.clone().text());
    assert.equal((await jsonOf(supRes)).error, "FORBIDDEN");
    const stored = await f.db.first("SELECT default_shift_code FROM users WHERE uid = ?", ["ssm-staff"]);
    assert.equal(stored.default_shift_code, "HK_BASE");
  } finally {
    f.sqlite.close();
  }
});

await runTest("hm hr and admin can update defaultShiftCode across departments", async () => {
  const f = await fixture();
  try {
    await seedShifts(f.app, f.tokens);
    const assigned = await f.db.run("UPDATE users SET default_shift_code = ? WHERE uid IN (?, ?)", ["FO_BASE", "ssm-fo", "ssm-fo"]);
    assert.ok(assigned.changes >= 1);
    for (const role of ["hm", "hr", "admin"]) {
      const reset = await f.db.run("UPDATE users SET default_shift_code = ? WHERE uid = ?", ["FO_BASE", "ssm-fo"]);
      assert.equal(reset.changes, 1);
      const created = await opsCall(f.app, "POST", "/api/shifts", f.tokens.hm, { code: "FO_ALT", name: "FO Alt", department: "Front Office", startTime: "10:00", endTime: "19:00", breakMinutes: 60 });
      assert.ok(created.status === 201 || created.status === 200, await created.clone().text());
      const res = await opsCall(f.app, "POST", "/api/rosters/staff-default-shift", f.tokens[role], { uid: "ssm-fo", defaultShiftCode: "FO_ALT" });
      assert.equal(res.status, 200, role + " " + await res.clone().text());
      const stored = await f.db.first("SELECT default_shift_code FROM users WHERE uid = ?", ["ssm-fo"]);
      assert.equal(stored.default_shift_code, "FO_ALT");
    }
  } finally {
    f.sqlite.close();
  }
});

await runTest("single-day roster change and permanent default shift change persist and read back", async () => {
  const f = await fixture();
  try {
    await seedShifts(f.app, f.tokens);
    const assigned = await f.db.run("UPDATE users SET default_shift_code = ?, pattern = ? WHERE uid = ?", ["HK_BASE", "WWWWWWW", "ssm-staff"]);
    assert.equal(assigned.changes, 1);
    const draft = await opsCall(f.app, "POST", "/api/rosters/draft", f.tokens.hod, {
      uid: "ssm-staff",
      yearMonth: "2026-12",
      days: { [FUTURE]: { dayType: "W", shiftCode: "HK_ALT" } },
    });
    assert.equal(draft.status, 200, await draft.clone().text());
    const published = await opsCall(f.app, "POST", "/api/rosters/publish", f.tokens.hod, { uids: ["ssm-staff"], yearMonth: "2026-12" });
    assert.equal(published.status, 200, await published.clone().text());
    const day = await staffDay(f.app, f.tokens.hod, "ssm-staff", FUTURE);
    assert.equal(day.day.calendarCode, "HK_ALT");
    const perm = await opsCall(f.app, "POST", "/api/rosters/staff-default-shift", f.tokens.hod, { uid: "ssm-staff", defaultShiftCode: "HK_ALT" });
    assert.equal(perm.status, 200, await perm.clone().text());
    const later = "2026-12-24";
    const after = await staffDay(f.app, f.tokens.hod, "ssm-staff", later);
    assert.equal(after.row.defaultShiftCode, "HK_ALT");
    assert.equal(after.day.calendarCode, "HK_ALT");
    const override = await staffDay(f.app, f.tokens.hod, "ssm-staff", FUTURE);
    assert.equal(override.day.calendarCode, "HK_ALT");
    const stored = await f.db.first("SELECT default_shift_code FROM users WHERE uid = ?", ["ssm-staff"]);
    assert.equal(stored.default_shift_code, "HK_ALT");
  } finally {
    f.sqlite.close();
  }
});

const failed = results.filter((r) => !r.pass);
console.log("staff-shift-manager: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
process.exit(failed.length ? 1 : 0);
