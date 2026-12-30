import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createUserProfile, loginWithMobile } from "../server/src/auth.ts";
import { computeAnnualLeaveEntitlement } from "../server/src/labor-law-leave.ts";
import { applyLeave, getLeaveBalances } from "../server/src/leave.ts";
import { confirmCarryForward } from "../server/src/leave-admin.ts";
import { createSqliteAdapter, openMigratedSqlite } from "../server/src/local-server.ts";
import { handleRequest } from "../server/src/router.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = path.join(root, "server", "migrations");
const NOW_2026 = new Date("2026-12-20T01:00:00.000Z");
const NOW_2027 = new Date("2027-01-15T01:00:00.000Z");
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

function applyMigrationsThrough(sqlite, lastInclusive) {
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    if (file > lastInclusive) break;
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
  }
}

await runTest("computeAnnualLeaveEntitlement uses completed years on 1 January", async () => {
  assert.equal(computeAnnualLeaveEntitlement("2022-01-01", 2027), 18);
  assert.equal(computeAnnualLeaveEntitlement("2021-06-01", 2027), 18);
  assert.equal(computeAnnualLeaveEntitlement("2022-01-02", 2027), 14);
  assert.equal(computeAnnualLeaveEntitlement("2026-12-17", 2027), 14);
  assert.equal(computeAnnualLeaveEntitlement("", 2027), 14);
});

await runTest("Migration 0015 populates 2027 entitlements and leaves carry-forward unconfirmed", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  applyMigrationsThrough(sqlite, "0014_comments_1_to_6.sql");
  const stamp = "2026-12-29T00:00:00.000Z";
  const insert = sqlite.prepare(`INSERT INTO users (uid, staff_code, name, mobile, role, department, attendance_starts_from, al_entitlement, mc_entitlement, hosp_entitlement, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  insert.run("su", null, "Owner", "60120000000", "superuser", "", null, 8, 14, 60, stamp, stamp);
  insert.run("u1", "0001", "Staff One", "60120000001", "staff", "Housekeeping", "2018-03-01", 17, 14, 60, stamp, stamp);
  insert.run("u2", "0002", "Staff Two", "60120000002", "hod", "Housekeeping", "2022-01-01", 16, 14, 60, stamp, stamp);
  insert.run("u3", "0003", "Staff Three", "60120000003", "staff", "Front Office", "2023-05-01", 15, 14, 60, stamp, stamp);
  insert.run("u37", "0037", "Chamara", "60120000037", "staff", "Housekeeping", null, 14, 14, 60, stamp, stamp);
  sqlite.exec(fs.readFileSync(path.join(migrationsDir, "0015_leave_entitlements_2027.sql"), "utf8"));
  const row = (code) => sqlite.prepare("SELECT * FROM users WHERE staff_code = ?").get(code);
  const chamara = row("0037");
  assert.equal(chamara.attendance_starts_from, "2026-12-17");
  assert.equal(row("0001").al_entitlement, 18);
  assert.equal(row("0002").al_entitlement, 18);
  assert.equal(row("0003").al_entitlement, 14);
  assert.equal(chamara.al_entitlement, 14);
  for (const code of ["0001", "0002", "0003", "0037"]) {
    const u = row(code);
    assert.equal(u.mc_entitlement, 14);
    assert.equal(u.hosp_entitlement, 60);
    assert.equal(u.maternity_entitlement, 98);
    assert.equal(u.paternity_entitlement, 7);
    assert.equal(u.compassionate_entitlement, 3);
    assert.equal(u.marriage_entitlement, 3);
    assert.equal(u.al_carry_forward, 0);
    assert.equal(u.al_carry_forward_year, 2027);
    assert.equal(u.al_carry_forward_confirmed, 0);
  }
  const su = sqlite.prepare("SELECT * FROM users WHERE uid = 'su'").get();
  assert.equal(su.al_entitlement, 8);
  assert.equal(su.al_carry_forward_confirmed, 0);
  sqlite.close();
});

async function apiFixture() {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, canClaimOt: false, active: true, mustChangePassword: false, anywhere: true };
  const mk = (uid, role, department, extra = {}) =>
    createUserProfile(db, boot, { uid, staffCode: uid, name: uid, mobile: extra.mobile, password: "Password!123", role, department, ...extra }, NOW_2027);
  await mk("su", "superuser", "", { mobile: "+60128882001" });
  await mk("admin", "admin", "Management", { mobile: "+60128882002" });
  await mk("hm", "hm", "Management", { mobile: "+60128882003" });
  await mk("hr", "hr", "HR", { mobile: "+60128882004" });
  await mk("hod", "hod", "Housekeeping", { mobile: "+60128882005" });
  await mk("hk", "staff", "Housekeeping", { mobile: "+60128882006", attendanceStartsFrom: "2023-01-01" });
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW_2027)).token;
  const tokens = {
    su: await tokenOf("+60128882001"),
    admin: await tokenOf("+60128882002"),
    hm: await tokenOf("+60128882003"),
    hr: await tokenOf("+60128882004"),
    hod: await tokenOf("+60128882005"),
    hk: await tokenOf("+60128882006"),
  };
  const call = async (method, pathName, token, body, at = NOW_2027) => {
    const r = await handleRequest(db, new Request("https://myoa.local" + pathName, {
      method,
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }), {}, at);
    return { status: r.status, body: await r.json() };
  };
  return { db, sqlite, tokens, call };
}

await runTest("MRL can be applied and tracked against the 3-day balance", async () => {
  const f = await apiFixture();
  try {
    const applied = await f.call("POST", "/api/leave", f.tokens.hk, { leaveType: "MRL", startDate: "2027-01-18", endDate: "2027-01-20", days: 3, reason: "marriage" });
    assert.equal(applied.status, 201);
    assert.equal(applied.body.leave.leave_type, "MRL");
    const pending = await getLeaveBalances(f.db, "hk", 2027, NOW_2027);
    assert.equal(pending.mrl.entitlement, 3);
    assert.equal(pending.mrl.pendingHoldback, 3);
    assert.equal(pending.mrl.available, 0);
    const over = await f.call("POST", "/api/leave", f.tokens.hk, { leaveType: "MRL", startDate: "2027-01-21", endDate: "2027-01-21", days: 1, reason: "extra" });
    assert.equal(over.status, 409);
    assert.equal(over.body.error, "INSUFFICIENT_MRL_BALANCE");
    const approved = await f.call("POST", "/api/leave/" + applied.body.leave.id + "/approve", f.tokens.hm, {});
    assert.equal(approved.status, 200);
    const after = await getLeaveBalances(f.db, "hk", 2027, NOW_2027);
    assert.equal(after.mrl.used, 3);
    assert.equal(after.mrl.available, 0);
  } finally {
    f.sqlite.close();
  }
});

await runTest("HR Manager confirming unused leave populates 2027 carry-forward and consolidated AL", async () => {
  const f = await apiFixture();
  try {
    await f.db.run("UPDATE users SET al_entitlement = 14, al_carry_forward = 0, al_carry_forward_year = 2027, al_carry_forward_confirmed = 0 WHERE uid = 'hk'");
    const listed = await f.call("GET", "/api/users", f.tokens.hr);
    const beforeUser = listed.body.users.find((u) => u.uid === "hk");
    assert.equal(beforeUser.alCarryForward, null);
    const balBefore = await f.call("GET", "/api/leave/balances?year=2027", f.tokens.hk);
    assert.equal(balBefore.body.al.carryForward, 0);
    assert.equal(balBefore.body.al.entitlement, 14);
    const denied = await f.call("POST", "/api/leave-admin/carry-forward/confirm", f.tokens.hod, { uid: "hk", days: 3, reason: "unused" });
    assert.equal(denied.status, 403);
    const confirmed = await f.call("POST", "/api/leave-admin/carry-forward/confirm", f.tokens.hr, { uid: "hk", days: 3, reason: "unused 2026 AL" });
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.confirmation.alCarryForward, 3);
    assert.equal(confirmed.body.confirmation.alCarryForwardConfirmed, true);
    const stored = await f.db.first("SELECT al_carry_forward, al_carry_forward_year, al_carry_forward_confirmed FROM users WHERE uid = 'hk'");
    assert.equal(stored.al_carry_forward, 3);
    assert.equal(stored.al_carry_forward_year, 2027);
    assert.equal(stored.al_carry_forward_confirmed, 1);
    const listedAfter = await f.call("GET", "/api/users", f.tokens.hr);
    assert.equal(listedAfter.body.users.find((u) => u.uid === "hk").alCarryForward, 3);
    const balAfter = await f.call("GET", "/api/leave/balances?year=2027", f.tokens.hk);
    assert.equal(balAfter.body.al.carryForward, 3);
    assert.equal(balAfter.body.al.entitlement, 17);
    const audit = await f.db.first("SELECT action FROM audit_log WHERE action = 'leave.carry_forward.confirm'");
    assert.equal(audit.action, "leave.carry_forward.confirm");
  } finally {
    f.sqlite.close();
  }
});

await runTest("Statutory entitlements are hidden from staff, HOD, and Admin, and visible to HR, HM, and Superuser", async () => {
  const f = await apiFixture();
  try {
    const keys = ["mcEntitlement", "hospEntitlement", "maternityEntitlement", "paternityEntitlement", "compassionateEntitlement", "marriageEntitlement"];
    for (const role of ["hk", "hod", "admin"]) {
      const users = (await f.call("GET", "/api/users?includeNonStaff=true", f.tokens[role])).body.users ?? [];
      const self = users.find((u) => u.uid === (role === "hk" ? "hk" : role)) ?? users[0];
      if (self) {
        for (const key of keys) assert.equal(self[key], undefined, role + " saw " + key);
      }
      const bal = (await f.call("GET", "/api/leave/balances?uid=hk", f.tokens[role])).body;
      assert.equal(bal.mc, undefined, role + " saw mc balance");
      assert.equal(bal.hosp, undefined, role + " saw hosp balance");
      assert.equal(bal.ml, undefined, role + " saw ml balance");
      assert.equal(bal.pl, undefined, role + " saw pl balance");
      assert.equal(bal.cl, undefined, role + " saw cl balance");
      assert.equal(bal.mrl, undefined, role + " saw mrl balance");
      assert.ok(bal.al, role + " missing AL balance");
      const settings = (await f.call("GET", "/api/settings", f.tokens[role])).body.settings;
      assert.equal(settings.labor_law_leave_entitlements, undefined, role + " saw labor law entitlements");
    }
    for (const role of ["hr", "hm", "su"]) {
      const users = (await f.call("GET", "/api/users?includeNonStaff=true", f.tokens[role])).body.users;
      const hk = users.find((u) => u.uid === "hk");
      assert.equal(hk.mcEntitlement, 14);
      assert.equal(hk.hospEntitlement, 60);
      assert.equal(hk.maternityEntitlement, 98);
      assert.equal(hk.paternityEntitlement, 7);
      assert.equal(hk.compassionateEntitlement, 3);
      assert.equal(hk.marriageEntitlement, 3);
      const bal = (await f.call("GET", "/api/leave/balances?uid=hk", f.tokens[role])).body;
      assert.equal(bal.mc.entitlement, 14);
      assert.equal(bal.hosp.entitlement, 60);
      assert.equal(bal.mrl.entitlement, 3);
      const settings = (await f.call("GET", "/api/settings", f.tokens[role])).body.settings;
      assert.equal(settings.labor_law_leave_entitlements.MC, 14);
    }
    const adminPatch = await f.call("PATCH", "/api/users/hk", f.tokens.admin, { mcEntitlement: 10 });
    assert.equal(adminPatch.status, 403);
  } finally {
    f.sqlite.close();
  }
});

await runTest("createUserProfile defaults AL from start date when not overridden", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, canClaimOt: false, active: true, mustChangePassword: false, anywhere: true };
    const senior = await createUserProfile(db, boot, { uid: "sen", staffCode: "sen", name: "Senior", mobile: "+60128882901", password: "Password!123", role: "staff", department: "Housekeeping", attendanceStartsFrom: "2020-01-01" }, NOW_2027);
    const junior = await createUserProfile(db, boot, { uid: "jun", staffCode: "jun", name: "Junior", mobile: "+60128882902", password: "Password!123", role: "staff", department: "Housekeeping", attendanceStartsFrom: "2024-01-01" }, NOW_2027);
    assert.equal(senior.alEntitlement, 18);
    assert.equal(junior.alEntitlement, 14);
  } finally {
    sqlite.close();
  }
});

await runTest("Only HR can submit backdated leave; HM alone can approve it", async () => {
  const f = await apiFixture();
  try {
    const past = { leaveType: "AL", startDate: "2027-01-09", endDate: "2027-01-09", days: 1, reason: "backdated" };
    for (const role of ["hk", "hod", "hm", "admin", "su"]) {
      const denied = await f.call("POST", "/api/leave", f.tokens[role], role === "hk" ? past : { ...past, targetUid: "hk" });
      assert.equal(denied.status, 400, role + " should be blocked from past-date leave");
      assert.equal(denied.body.error, "PAST_LEAVE_DATE");
    }
    const submitted = await f.call("POST", "/api/leave", f.tokens.hr, { ...past, targetUid: "hk" });
    assert.equal(submitted.status, 201);
    assert.equal(submitted.body.leave.is_backdated, 1);
    assert.equal(submitted.body.leave.status, "pending_hm");
    assert.equal(submitted.body.leave.uid, "hk");
    const id = submitted.body.leave.id;
    const hrApprove = await f.call("POST", "/api/leave/" + id + "/approve", f.tokens.hr, {});
    assert.equal(hrApprove.status, 403);
    const hodApprove = await f.call("POST", "/api/leave/" + id + "/approve", f.tokens.hod, {});
    assert.equal(hodApprove.status, 403);
    const hrReject = await f.call("POST", "/api/leave/" + id + "/reject", f.tokens.hr, {});
    assert.equal(hrReject.status, 403);
    const before = await f.call("GET", "/api/leave/balances?year=2027&uid=hk", f.tokens.hr);
    assert.equal(before.body.al.used, 0);
    assert.equal(before.body.al.pendingHoldback, 1);
    const approved = await f.call("POST", "/api/leave/" + id + "/approve", f.tokens.hm, {});
    assert.equal(approved.status, 200);
    assert.equal(approved.body.leave.status, "approved");
    const stored = await f.db.first("SELECT status, is_backdated, hm_by FROM leave_requests WHERE id = ?", [id]);
    assert.equal(stored.status, "approved");
    assert.equal(stored.is_backdated, 1);
    assert.equal(stored.hm_by, "hm");
    const after = await f.call("GET", "/api/leave/balances?year=2027&uid=hk", f.tokens.hr);
    assert.equal(after.body.al.used, 1);
    assert.equal(after.body.al.available, 13);
    const selfPast = await f.call("POST", "/api/leave", f.tokens.hr, { leaveType: "UL", startDate: "2027-01-08", endDate: "2027-01-08", days: 1, reason: "hr self backdated" });
    assert.equal(selfPast.status, 201);
    assert.equal(selfPast.body.leave.is_backdated, 1);
    assert.equal(selfPast.body.leave.status, "pending_hm");
  } finally {
    f.sqlite.close();
  }
});

const failed = results.filter((r) => !r.pass);
console.log("TOTAL", results.length, "PASS", results.length - failed.length, "FAIL", failed.length);
if (failed.length) process.exitCode = 1;
