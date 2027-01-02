import assert from "node:assert/strict";
import { createUserProfile, loginWithMobile } from "../src/auth.ts";
import { createOpsApp } from "../src/app.ts";
import { createSqlAdapterFromSqlDatabase } from "../src/framework/db.ts";
import { openMigratedSqlite } from "../src/local-server.ts";

const NOW = new Date("2026-12-21T02:00:00.000Z");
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
    createUserProfile(db, boot, { uid, staffCode: uid, name: extra.name || uid, mobile: extra.mobile, password: "Password!123", role, department, nickname: extra.nickname, birthdayMmdd: extra.birthdayMmdd }, NOW);
  await mk("w2-su", "superuser", "", { mobile: "+60128887001", name: "Super User" });
  await mk("w2-admin", "admin", "Management", { mobile: "+60128887002", name: "Admin User" });
  await mk("w2-hm", "hm", "Management", { mobile: "+60128887003", name: "Hotel Manager" });
  await mk("w2-hr", "hr", "HR", { mobile: "+60128887004", name: "HR User" });
  await mk("w2-hod", "hod", "Housekeeping", { mobile: "+60128887005", name: "HK Manager" });
  await mk("w2-fohod", "hod", "Front Office", { mobile: "+60128887006", name: "FO Manager" });
  await mk("w2-staff", "staff", "Housekeeping", { mobile: "+60128887007", name: "Day Staff", nickname: "Day", birthdayMmdd: "12-21" });
  await mk("w2-fo", "staff", "Front Office", { mobile: "+60128887008", name: "FO Staff", nickname: "FO" });
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60128887001"),
    admin: await tokenOf("+60128887002"),
    hm: await tokenOf("+60128887003"),
    hr: await tokenOf("+60128887004"),
    hod: await tokenOf("+60128887005"),
    fohod: await tokenOf("+60128887006"),
    staff: await tokenOf("+60128887007"),
    fo: await tokenOf("+60128887008"),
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
    console.error("wave2.invalid_json", res.status, text, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

console.log("\nAttendance parity wave 2\n");

await runTest("publishing a roster notifies each affected staff member", async () => {
  const { db, tokens, app } = await fixture();
  const shift = await opsCall(app, "POST", "/api/shifts", tokens.hm, { code: "HK_W2", name: "HK Wave2", department: "Housekeeping", startTime: "08:00", endTime: "17:00", breakMinutes: 60 });
  assert.equal(shift.status, 201, await shift.clone().text());
  const draft = await opsCall(app, "POST", "/api/rosters/draft", tokens.hod, { uid: "w2-staff", yearMonth: "2026-12", days: { "2026-12-22": { dayType: "W", shiftCode: "HK_W2" } } });
  assert.equal(draft.status, 200, await draft.clone().text());
  const published = await opsCall(app, "POST", "/api/rosters/publish", tokens.hod, { uids: ["w2-staff"], yearMonth: "2026-12" });
  assert.equal(published.status, 200, await published.clone().text());
  const notes = await db.all("SELECT * FROM notifications WHERE uid = ? AND kind = ?", ["w2-staff", "roster_published"]);
  assert.equal(notes.length, 1);
  assert.match(String(notes[0].body), /2026-12/);
  const listed = await opsCall(app, "GET", "/api/notifications", tokens.staff);
  assert.equal(listed.status, 200, await listed.clone().text());
  const body = await jsonOf(listed);
  assert.ok(body.notifications.some((n) => n.kind === "roster_published" && String(n.body).includes("2026-12")));
});

await runTest("month unlock requires a non-empty reason and selected period can be locked", async () => {
  const { tokens, app } = await fixture();
  const locked = await opsCall(app, "POST", "/api/month-locks", tokens.hr, { periodKey: "2026-11" });
  assert.equal(locked.status, 200, await locked.clone().text());
  const listed = await opsCall(app, "GET", "/api/month-locks", tokens.hr);
  assert.equal(listed.status, 200, await listed.clone().text());
  const listedBody = await jsonOf(listed);
  assert.ok(listedBody.locks.some((l) => l.periodKey === "2026-11"));
  const missing = await opsCall(app, "DELETE", "/api/month-locks/2026-11", tokens.hr, { reason: "" });
  assert.equal(missing.status, 400);
  const missingBody = await jsonOf(missing);
  assert.equal(missingBody.error, "UNLOCK_REASON_REQUIRED");
  const unlocked = await opsCall(app, "DELETE", "/api/month-locks/2026-11", tokens.admin, { reason: "Payroll correction after review" });
  assert.equal(unlocked.status, 200, await unlocked.clone().text());
  const after = await jsonOf(await opsCall(app, "GET", "/api/month-locks", tokens.hr));
  assert.equal(after.locks.some((l) => l.periodKey === "2026-11"), false);
});

await runTest("HOD can reset own department staff and is blocked for other departments and privileged roles", async () => {
  const { tokens, app } = await fixture();
  const own = await opsCall(app, "POST", "/api/password-resets", tokens.hod, { uid: "w2-staff" });
  assert.equal(own.status, 201, await own.clone().text());
  const ownBody = await jsonOf(own);
  assert.ok(ownBody.token);
  const cross = await opsCall(app, "POST", "/api/password-resets", tokens.hod, { uid: "w2-fo" });
  assert.equal(cross.status, 403);
  const adminTarget = await opsCall(app, "POST", "/api/password-resets", tokens.hod, { uid: "w2-admin" });
  assert.equal(adminTarget.status, 403);
  const hmTarget = await opsCall(app, "POST", "/api/password-resets", tokens.hod, { uid: "w2-hm" });
  assert.equal(hmTarget.status, 403);
  const hrTarget = await opsCall(app, "POST", "/api/password-resets", tokens.hod, { uid: "w2-hr" });
  assert.equal(hrTarget.status, 403);
  const suTarget = await opsCall(app, "POST", "/api/password-resets", tokens.hod, { uid: "w2-su" });
  assert.equal(suTarget.status, 403);
});

await runTest("policy settings persist through PUT and GET", async () => {
  const { tokens, app } = await fixture();
  const grace = await opsCall(app, "PUT", "/api/settings", tokens.hr, { key: "late_grace_minutes", value: 12 });
  assert.equal(grace.status, 200, await grace.clone().text());
  const overdue = await opsCall(app, "PUT", "/api/settings", tokens.admin, { key: "overdue_minutes", value: 45 });
  assert.equal(overdue.status, 200, await overdue.clone().text());
  const rounding = await opsCall(app, "PUT", "/api/settings", tokens.hm, { key: "round_ot_to_10", value: true });
  assert.equal(rounding.status, 200, await rounding.clone().text());
  const loaded = await jsonOf(await opsCall(app, "GET", "/api/settings", tokens.hr));
  assert.equal(loaded.settings.late_grace_minutes, 12);
  assert.equal(loaded.settings.overdue_minutes, 45);
  assert.equal(loaded.settings.round_ot_to_10, true);
});

await runTest("birthday update and announcement toggle persist", async () => {
  const { tokens, app } = await fixture();
  const saved = await opsCall(app, "PATCH", "/api/users/w2-staff", tokens.hr, { birthdayMmdd: "1994-06-15" });
  assert.equal(saved.status, 200, await saved.clone().text());
  const savedBody = await jsonOf(saved);
  assert.equal(savedBody.user.birthdayMmdd, "06-15");
  const listed = await jsonOf(await opsCall(app, "GET", "/api/users", tokens.hr));
  const row = listed.users.find((u) => u.uid === "w2-staff");
  assert.equal(row.birthdayMmdd, "06-15");
  const toggled = await opsCall(app, "PUT", "/api/settings", tokens.admin, { key: "birthday_announcements_enabled", value: false });
  assert.equal(toggled.status, 200, await toggled.clone().text());
  const settings = await jsonOf(await opsCall(app, "GET", "/api/settings", tokens.staff));
  assert.equal(settings.settings.birthday_announcements_enabled, false);
});

await runTest("announcement delete is allowed for HM HR Admin Superuser or author and blocked for regular staff", async () => {
  const { tokens, app } = await fixture();
  const posted = await opsCall(app, "POST", "/api/announcements", tokens.hm, { audience: "all", text: "Wave 2 notice" });
  assert.equal(posted.status, 201, await posted.clone().text());
  const id = (await jsonOf(posted)).announcement.id;
  const staffDenied = await opsCall(app, "DELETE", "/api/announcements/" + id, tokens.staff);
  assert.equal(staffDenied.status, 403);
  const hodPosted = await opsCall(app, "POST", "/api/announcements", tokens.hod, { audience: "Housekeeping", text: "HK note" });
  assert.equal(hodPosted.status, 201, await hodPosted.clone().text());
  const hodId = (await jsonOf(hodPosted)).announcement.id;
  const authorDelete = await opsCall(app, "DELETE", "/api/announcements/" + hodId, tokens.hod);
  assert.equal(authorDelete.status, 200, await authorDelete.clone().text());
  const hrDelete = await opsCall(app, "DELETE", "/api/announcements/" + id, tokens.hr);
  assert.equal(hrDelete.status, 200, await hrDelete.clone().text());
  const listed = await jsonOf(await opsCall(app, "GET", "/api/announcements", tokens.hm));
  assert.equal(listed.announcements.some((a) => a.id === id || a.id === hodId), false);
});

const failed = results.filter((r) => !r.pass);
console.log("\nWave2 " + (results.length - failed.length) + "/" + results.length + " passed");
if (failed.length) process.exit(1);
