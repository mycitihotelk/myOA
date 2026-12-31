import assert from "node:assert/strict";
import { createUserProfile, loginWithMobile } from "../src/auth.ts";
import { createOpsApp } from "../src/app.ts";
import { createSqlAdapterFromSqlDatabase } from "../src/framework/db.ts";
import { openMigratedSqlite } from "../src/local-server.ts";
import { normalizeEmail } from "../src/db.ts";

const NOW = new Date("2026-12-20T01:00:00.000Z");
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
    createUserProfile(db, boot, { uid, staffCode: uid, name: extra.name || uid, mobile: extra.mobile, email: extra.email, password: extra.password === undefined ? "Password!123" : extra.password, role, department, nickname: extra.nickname }, NOW);
  await mk("uc-su", "superuser", "", { mobile: "+60128881001", name: "Super User" });
  await mk("uc-admin", "admin", "Management", { mobile: "+60128881002", name: "Admin User" });
  await mk("uc-hr", "hr", "HR", { mobile: "+60128881003", name: "HR User" });
  await mk("uc-hk", "staff", "Housekeeping", { mobile: "+60128881004", name: "HK Staff", nickname: "Ayu", email: "ayu@myciti.test" });
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60128881001"),
    admin: await tokenOf("+60128881002"),
    hr: await tokenOf("+60128881003"),
    hk: await tokenOf("+60128881004"),
  };
  const app = createOpsApp({ sql: createSqlAdapterFromSqlDatabase(db), db, now: NOW });
  const call = async (method, path, token, body) => {
    const r = await app.request("https://myoa.example" + path, {
      method,
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  return { db, tokens, call };
}

await runTest("create user persists trimmed mobile and email", async () => {
  const f = await fixture();
  const created = await f.call("POST", "/api/users", f.tokens.admin, {
    staffCode: "MC-2201",
    name: "New Contact",
    mobile: " 019-123 4567 ",
    email: "  New.Staff@MyCiti.Test  ",
    roles: ["hk_staff"],
    department: "Housekeeping",
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.user.mobile, "60191234567");
  assert.equal(created.body.user.email, "new.staff@myciti.test");
  const listed = await f.call("GET", "/api/users?includeNonStaff=true", f.tokens.admin);
  assert.equal(listed.status, 200);
  const row = listed.body.users.find((u) => u.uid === created.body.user.uid);
  assert.ok(row);
  assert.equal(row.mobile, "60191234567");
  assert.equal(row.email, "new.staff@myciti.test");
});

await runTest("create and update reject invalid email and short mobile", async () => {
  const f = await fixture();
  const badEmail = await f.call("POST", "/api/users", f.tokens.admin, {
    name: "Bad Email",
    mobile: "0191234568",
    email: "not-an-email",
    roles: ["hk_staff"],
    department: "Housekeeping",
  });
  assert.equal(badEmail.status, 400);
  const badMobile = await f.call("POST", "/api/users", f.tokens.admin, {
    name: "Bad Mobile",
    mobile: "12",
    roles: ["hk_staff"],
    department: "Housekeeping",
  });
  assert.equal(badMobile.status, 400);
  const tooLong = await f.call("PATCH", "/api/users/uc-hk", f.tokens.admin, { email: "a".repeat(250) + "@x.com" });
  assert.equal(tooLong.status, 400);
  const badPatch = await f.call("PATCH", "/api/users/uc-hk", f.tokens.admin, { mobile: "abc" });
  assert.equal(badPatch.status, 400);
});

await runTest("update user persists mobile and email and list returns them", async () => {
  const f = await fixture();
  const patched = await f.call("PATCH", "/api/users/uc-hk", f.tokens.admin, {
    mobile: "+60 12-345 6789",
    email: "ayu.updated@myciti.test",
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.user.mobile, "60123456789");
  assert.equal(patched.body.user.email, "ayu.updated@myciti.test");
  const listed = await f.call("GET", "/api/users?includeNonStaff=true", f.tokens.admin);
  const row = listed.body.users.find((u) => u.uid === "uc-hk");
  assert.equal(row.mobile, "60123456789");
  assert.equal(row.email, "ayu.updated@myciti.test");
});

await runTest("duplicate mobile or email returns 409", async () => {
  const f = await fixture();
  const dupMobile = await f.call("PATCH", "/api/users/uc-hk", f.tokens.admin, { mobile: "+60128881002" });
  assert.equal(dupMobile.status, 409);
  await f.call("PATCH", "/api/users/uc-admin", f.tokens.admin, { email: "admin@myciti.test" });
  const dupEmail = await f.call("PATCH", "/api/users/uc-hk", f.tokens.admin, { email: "ADMIN@myciti.test" });
  assert.equal(dupEmail.status, 409);
});

await runTest("empty email clears the stored address", async () => {
  const f = await fixture();
  const cleared = await f.call("PATCH", "/api/users/uc-hk", f.tokens.admin, { email: "   " });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.user.email, null);
});

await runTest("invite works for pending staff and password reset works for activated staff", async () => {
  const f = await fixture();
  const pending = await f.call("POST", "/api/users", f.tokens.admin, {
    uid: "uc-pending",
    staffCode: "MC-2202",
    name: "Pending Staff",
    mobile: "0198888777",
    email: "pending@myciti.test",
    roles: ["hk_staff"],
    department: "Housekeeping",
  });
  assert.equal(pending.status, 201);
  const invite = await f.call("POST", "/api/invites", f.tokens.hr, { uid: "uc-pending" });
  assert.equal(invite.status, 201);
  assert.ok(invite.body.token);
  const already = await f.call("POST", "/api/invites", f.tokens.hr, { uid: "uc-hk" });
  assert.equal(already.status, 409);
  const login = await loginWithMobile(f.db, "+60128881004", "Password!123", NOW);
  const reset = await f.call("POST", "/api/password-resets", f.tokens.hr, { uid: "uc-hk" });
  assert.equal(reset.status, 201);
  assert.ok(reset.body.token);
  const me = await f.call("GET", "/api/auth/me", login.token);
  assert.equal(me.status, 401);
});

await runTest("normalizeEmail accepts blank and rejects malformed values", async () => {
  assert.equal(normalizeEmail("  "), null);
  assert.equal(normalizeEmail("Staff@Hotel.Test"), "staff@hotel.test");
  assert.throws(() => normalizeEmail("bad"), (err) => err.status === 400);
});

const failed = results.filter((r) => !r.pass);
console.log("user-contact-invite: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
process.exit(failed.length ? 1 : 0);
