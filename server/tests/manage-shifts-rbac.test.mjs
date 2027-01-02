import assert from "node:assert/strict";
import { createUserProfile, loginWithMobile } from "../src/auth.ts";
import { createOpsApp } from "../src/app.ts";
import { createSqlAdapterFromSqlDatabase } from "../src/framework/db.ts";
import { openMigratedSqlite } from "../src/local-server.ts";
import { handleRequest } from "../src/router.ts";

const NOW = new Date("2026-12-20T02:00:00.000Z");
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
  await mk("ms-su", "superuser", "", { mobile: "+60128884001", name: "Super User" });
  await mk("ms-admin", "admin", "Management", { mobile: "+60128884002", name: "Admin User" });
  await mk("ms-hm", "hm", "Management", { mobile: "+60128884003", name: "Hotel Manager" });
  await mk("ms-hr", "hr", "HR", { mobile: "+60128884004", name: "HR User" });
  await mk("ms-hod", "hod", "Housekeeping", { mobile: "+60128884005", name: "HK Manager" });
  await mk("ms-sup", "supervisor", "Housekeeping", { mobile: "+60128884006", name: "HK Supervisor" });
  await mk("ms-staff", "staff", "Housekeeping", { mobile: "+60128884007", name: "Day Staff" });
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60128884001"),
    admin: await tokenOf("+60128884002"),
    hm: await tokenOf("+60128884003"),
    hr: await tokenOf("+60128884004"),
    hod: await tokenOf("+60128884005"),
    supervisor: await tokenOf("+60128884006"),
    staff: await tokenOf("+60128884007"),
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
    console.error("manage_shifts_rbac.invalid_json", res.status, text, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

async function seedBaseShifts(app, tokens) {
  const createdHk = await opsCall(app, "POST", "/api/shifts", tokens.hm, { code: "HK_BASE", name: "HK Base", department: "Housekeeping", startTime: "08:00", endTime: "17:00", breakMinutes: 60 });
  assert.equal(createdHk.status, 201, await createdHk.clone().text());
  const createdFo = await opsCall(app, "POST", "/api/shifts", tokens.hm, { code: "FO_BASE", name: "FO Base", department: "Front Office", startTime: "08:00", endTime: "17:00", breakMinutes: 60 });
  assert.equal(createdFo.status, 201, await createdFo.clone().text());
  const createdHk2 = await opsCall(app, "POST", "/api/shifts", tokens.hm, { code: "HK_ALT", name: "HK Alt", department: "Housekeeping", startTime: "09:00", endTime: "18:00", breakMinutes: 60 });
  assert.equal(createdHk2.status, 201, await createdHk2.clone().text());
}

await runTest("hod can create edit and deactivate own department shifts", async () => {
  const f = await fixture();
  try {
    await seedBaseShifts(f.app, f.tokens);
    const created = await opsCall(f.app, "POST", "/api/shifts", f.tokens.hod, { code: "HK_HOD", name: "HK HOD", department: "Housekeeping", startTime: "07:00", endTime: "16:00", breakMinutes: 45 });
    assert.equal(created.status, 201, await created.clone().text());
    const createdBody = await jsonOf(created);
    assert.equal(createdBody.shift.department, "Housekeeping");
    const edited = await opsCall(f.app, "POST", "/api/shifts", f.tokens.hod, { code: "HK_HOD", name: "HK HOD Edited", department: "Housekeeping", startTime: "07:30", endTime: "16:30", breakMinutes: 30 });
    assert.equal(edited.status, 200, await edited.clone().text());
    const editedBody = await jsonOf(edited);
    assert.equal(editedBody.shift.name, "HK HOD Edited");
    const deactivated = await opsCall(f.app, "DELETE", "/api/shifts/HK_HOD", f.tokens.hod);
    assert.equal(deactivated.status, 200, await deactivated.clone().text());
    const deactBody = await jsonOf(deactivated);
    assert.equal(deactBody.shift.active, 0);
  } finally {
    f.sqlite.close();
  }
});

await runTest("hod cross-department create edit move deactivate reassign and affected-staff return 403 FORBIDDEN", async () => {
  const f = await fixture();
  try {
    await seedBaseShifts(f.app, f.tokens);
    const staffUser = await f.db.first("SELECT uid FROM users WHERE uid = 'ms-staff'");
    assert.ok(staffUser);
    const assigned = await f.db.run("UPDATE users SET default_shift_code = ? WHERE uid = ?", ["HK_BASE", "ms-staff"]);
    assert.equal(assigned.changes, 1);

    const crossCreate = await opsCall(f.app, "POST", "/api/shifts", f.tokens.hod, { code: "FO_HOD", name: "FO HOD", department: "Front Office", startTime: "08:00", endTime: "17:00" });
    assert.equal(crossCreate.status, 403);
    assert.equal((await jsonOf(crossCreate)).error, "FORBIDDEN");

    const crossEdit = await opsCall(f.app, "POST", "/api/shifts", f.tokens.hod, { code: "FO_BASE", name: "Hijack", department: "Housekeeping", startTime: "08:00", endTime: "17:00" });
    assert.equal(crossEdit.status, 403);
    assert.equal((await jsonOf(crossEdit)).error, "FORBIDDEN");
    const foAfter = await f.db.first("SELECT name, department FROM shifts WHERE code = 'FO_BASE'");
    assert.equal(foAfter.name, "FO Base");
    assert.equal(foAfter.department, "Front Office");

    const moveAway = await opsCall(f.app, "POST", "/api/shifts", f.tokens.hod, { code: "HK_BASE", name: "HK Base", department: "Front Office", startTime: "08:00", endTime: "17:00" });
    assert.equal(moveAway.status, 403);
    assert.equal((await jsonOf(moveAway)).error, "FORBIDDEN");
    const hkAfter = await f.db.first("SELECT department FROM shifts WHERE code = 'HK_BASE'");
    assert.equal(hkAfter.department, "Housekeeping");

    const crossDeact = await opsCall(f.app, "DELETE", "/api/shifts/FO_BASE", f.tokens.hod);
    assert.equal(crossDeact.status, 403);
    assert.equal((await jsonOf(crossDeact)).error, "FORBIDDEN");

    const crossAffected = await opsCall(f.app, "GET", "/api/shifts/FO_BASE/affected-staff", f.tokens.hod);
    assert.equal(crossAffected.status, 403);
    assert.equal((await jsonOf(crossAffected)).error, "FORBIDDEN");

    const ownAffected = await opsCall(f.app, "GET", "/api/shifts/HK_BASE/affected-staff", f.tokens.hod);
    assert.equal(ownAffected.status, 200, await ownAffected.clone().text());

    const crossReassign = await opsCall(f.app, "DELETE", "/api/shifts/HK_BASE", f.tokens.hod, { reassignToShiftId: "FO_BASE" });
    assert.equal(crossReassign.status, 403);
    assert.equal((await jsonOf(crossReassign)).error, "FORBIDDEN");
    const stillActive = await f.db.first("SELECT active FROM shifts WHERE code = 'HK_BASE'");
    assert.equal(stillActive.active, 1);

    const ownReassign = await opsCall(f.app, "DELETE", "/api/shifts/HK_BASE", f.tokens.hod, { reassignToShiftId: "HK_ALT" });
    assert.equal(ownReassign.status, 200, await ownReassign.clone().text());
  } finally {
    f.sqlite.close();
  }
});

await runTest("hm hr admin and superuser can manage shifts across departments", async () => {
  const f = await fixture();
  try {
    for (const [role, token, code, dept] of [
      ["hm", f.tokens.hm, "HM_FO", "Front Office"],
      ["hr", f.tokens.hr, "HR_MNT", "Maintenance"],
      ["admin", f.tokens.admin, "ADM_ACC", "Accounts"],
      ["superuser", f.tokens.su, "SU_FO", "Front Office"],
    ]) {
      const created = await opsCall(f.app, "POST", "/api/shifts", token, { code, name: role + " shift", department: dept, startTime: "08:00", endTime: "17:00", breakMinutes: 60 });
      assert.equal(created.status, 201, role + " " + (await created.clone().text()));
      const edited = await opsCall(f.app, "POST", "/api/shifts", token, { code, name: role + " edited", department: dept, startTime: "09:00", endTime: "18:00" });
      assert.equal(edited.status, 200, role + " " + (await edited.clone().text()));
      const affected = await opsCall(f.app, "GET", "/api/shifts/" + code + "/affected-staff", token);
      assert.equal(affected.status, 200, role + " " + (await affected.clone().text()));
      const deactivated = await opsCall(f.app, "DELETE", "/api/shifts/" + code, token);
      assert.equal(deactivated.status, 200, role + " " + (await deactivated.clone().text()));
    }
  } finally {
    f.sqlite.close();
  }
});

await runTest("staff and supervisor cannot manage shifts", async () => {
  const f = await fixture();
  try {
    await seedBaseShifts(f.app, f.tokens);
    for (const token of [f.tokens.staff, f.tokens.supervisor]) {
      const created = await opsCall(f.app, "POST", "/api/shifts", token, { code: "NOPE", name: "Nope", department: "Housekeeping", startTime: "08:00", endTime: "17:00" });
      assert.equal(created.status, 403);
      assert.equal((await jsonOf(created)).error, "FORBIDDEN");
      const deactivated = await opsCall(f.app, "DELETE", "/api/shifts/HK_BASE", token);
      assert.equal(deactivated.status, 403);
      assert.equal((await jsonOf(deactivated)).error, "FORBIDDEN");
      const affected = await opsCall(f.app, "GET", "/api/shifts/HK_BASE/affected-staff", token);
      assert.equal(affected.status, 403);
      assert.equal((await jsonOf(affected)).error, "FORBIDDEN");
    }
    const still = await f.db.first("SELECT active FROM shifts WHERE code = 'HK_BASE'");
    assert.equal(still.active, 1);
  } finally {
    f.sqlite.close();
  }
});

await runTest("router adapter also rejects hod cross-department shift edits with 403 FORBIDDEN", async () => {
  const f = await fixture();
  try {
    await seedBaseShifts(f.app, f.tokens);
    const req = (method, path, token, body) => handleRequest(f.db, new Request("https://myoa.local" + path, {
      method,
      headers: { authorization: "Bearer " + token, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }), {}, NOW);
    const denied = await req("POST", "/api/shifts", f.tokens.hod, { code: "FO_BASE", name: "Hijack", department: "Front Office", startTime: "08:00", endTime: "17:00" });
    assert.equal(denied.status, 403);
    assert.equal((await jsonOf(denied)).error, "FORBIDDEN");
    const allowed = await req("POST", "/api/shifts", f.tokens.hod, { code: "HK_ROUTER", name: "HK Router", department: "Housekeeping", startTime: "08:00", endTime: "17:00" });
    assert.equal(allowed.status, 201, await allowed.clone().text());
  } finally {
    f.sqlite.close();
  }
});

const failed = results.filter((r) => !r.pass);
console.log("manage-shifts-rbac: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
process.exit(failed.length ? 1 : 0);
