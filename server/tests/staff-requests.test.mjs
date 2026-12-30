import assert from "node:assert/strict";
import { createUserProfile, loginWithMobile } from "../src/auth.ts";
import { createOpsApp } from "../src/app.ts";
import { createSqlAdapterFromSqlDatabase } from "../src/framework/db.ts";
import { openMigratedSqlite } from "../src/local-server.ts";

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
    createUserProfile(db, boot, { uid, staffCode: uid, name: extra.name || uid, mobile: extra.mobile, password: "Password!123", role, department, nickname: extra.nickname }, NOW);
  await mk("sr-su", "superuser", "", { mobile: "+60127771001", name: "Super User" });
  await mk("sr-hm", "hm", "Management", { mobile: "+60127771002", name: "Hotel Manager" });
  await mk("sr-admin", "admin", "Management", { mobile: "+60127771003", name: "Admin User" });
  await mk("sr-hk-hod", "hod", "Housekeeping", { mobile: "+60127771004", name: "HK Manager", nickname: "HK Boss" });
  await mk("sr-fo-hod", "hod", "Front Office", { mobile: "+60127771005", name: "FO Manager" });
  await mk("sr-hk", "staff", "Housekeeping", { mobile: "+60127771006", name: "HK Staff", nickname: "Ayu" });
  await mk("sr-fo", "staff", "Front Office", { mobile: "+60127771007", name: "FO Staff" });
  await mk("sr-hk-2", "staff", "Housekeeping", { mobile: "+60127771008", name: "HK Staff Two" });
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60127771001"),
    hm: await tokenOf("+60127771002"),
    admin: await tokenOf("+60127771003"),
    hkHod: await tokenOf("+60127771004"),
    foHod: await tokenOf("+60127771005"),
    hk: await tokenOf("+60127771006"),
    fo: await tokenOf("+60127771007"),
    hk2: await tokenOf("+60127771008"),
  };
  const app = createOpsApp({ sql: createSqlAdapterFromSqlDatabase(db), db, now: NOW });
  const call = async (method, path, token, body) => {
    const r = await app.request("https://myoa.local" + path, {
      method,
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  return { db, tokens, call };
}

async function notesFor(db, uid) {
  return db.all("SELECT * FROM notifications WHERE uid = ? ORDER BY created_at ASC", [uid]);
}

await runTest("staff create persists department and notifies only that department managers", async () => {
  const f = await fixture();
  const created = await f.call("POST", "/api/staff-requests", f.tokens.hk, {
    room_or_area: "Linen store",
    details: "Need extra towels",
    urgent: true,
  });
  assert.equal(created.status, 201);
  const row = await f.db.first("SELECT * FROM staff_requests WHERE id = ?", [created.body.staffRequest.id]);
  assert.ok(row);
  assert.equal(row.requester_id, "sr-hk");
  assert.equal(row.department_id, "Housekeeping");
  assert.equal(row.status, "pending");
  assert.equal(row.room_or_area, "Linen store");
  assert.equal(Number(row.urgent), 1);
  const hkHodNotes = await notesFor(f.db, "sr-hk-hod");
  const foHodNotes = await notesFor(f.db, "sr-fo-hod");
  const hkNotes = await notesFor(f.db, "sr-hk");
  assert.equal(hkHodNotes.length, 1);
  assert.equal(hkHodNotes[0].kind, "staff_request_pending");
  assert.equal(foHodNotes.length, 0);
  assert.equal(hkNotes.length, 0);
  assert.equal(created.body.staffRequest.requesterName, "Ayu");
  assert.equal(created.body.staffRequest.departmentName, "Housekeeping");
});

await runTest("visibility scoping: staff own, department manager dept, HM/Superuser all", async () => {
  const f = await fixture();
  const hkReq = await f.call("POST", "/api/staff-requests", f.tokens.hk, { room_or_area: "HK pantry", details: "Soap", urgent: false });
  const foReq = await f.call("POST", "/api/staff-requests", f.tokens.fo, { room_or_area: "FO desk", details: "Printer", urgent: false });
  assert.equal(hkReq.status, 201);
  assert.equal(foReq.status, 201);

  const staffList = await f.call("GET", "/api/staff-requests", f.tokens.hk);
  assert.equal(staffList.status, 200);
  assert.deepEqual(staffList.body.staffRequests.map((r) => r.id), [hkReq.body.staffRequest.id]);

  const hkHodList = await f.call("GET", "/api/staff-requests", f.tokens.hkHod);
  const hkHodIds = hkHodList.body.staffRequests.map((r) => r.id).sort();
  assert.deepEqual(hkHodIds, [hkReq.body.staffRequest.id]);
  assert.equal(hkHodList.body.staffRequests[0].canDecide, true);

  const foHodList = await f.call("GET", "/api/staff-requests", f.tokens.foHod);
  assert.deepEqual(foHodList.body.staffRequests.map((r) => r.id), [foReq.body.staffRequest.id]);

  const hmList = await f.call("GET", "/api/staff-requests", f.tokens.hm);
  const suList = await f.call("GET", "/api/staff-requests", f.tokens.su);
  assert.equal(hmList.body.staffRequests.length, 2);
  assert.equal(suList.body.staffRequests.length, 2);
});

await runTest("approve or reject without comment returns 400", async () => {
  const f = await fixture();
  const created = await f.call("POST", "/api/staff-requests", f.tokens.hk, { room_or_area: "Floor 3", details: "Vacuum", urgent: false });
  const id = created.body.staffRequest.id;
  const approve = await f.call("POST", "/api/staff-requests/" + id + "/decide", f.tokens.hkHod, { decision: "approved", comment: "   " });
  const reject = await f.call("POST", "/api/staff-requests/" + id + "/decide", f.tokens.hkHod, { decision: "rejected" });
  assert.equal(approve.status, 400);
  assert.equal(reject.status, 400);
  const row = await f.db.first("SELECT status FROM staff_requests WHERE id = ?", [id]);
  assert.equal(row.status, "pending");
});

await runTest("non-manager and other-department manager cannot decide", async () => {
  const f = await fixture();
  const created = await f.call("POST", "/api/staff-requests", f.tokens.hk, { room_or_area: "Floor 4", details: "Mop", urgent: false });
  const id = created.body.staffRequest.id;
  const staffDecide = await f.call("POST", "/api/staff-requests/" + id + "/decide", f.tokens.hk2, { decision: "approved", comment: "ok" });
  const otherHod = await f.call("POST", "/api/staff-requests/" + id + "/decide", f.tokens.foHod, { decision: "rejected", comment: "no" });
  assert.equal(staffDecide.status, 403);
  assert.equal(otherHod.status, 403);
  const row = await f.db.first("SELECT status FROM staff_requests WHERE id = ?", [id]);
  assert.equal(row.status, "pending");
});

await runTest("department manager approve with comment notifies requester and HM/Superusers", async () => {
  const f = await fixture();
  const created = await f.call("POST", "/api/staff-requests", f.tokens.hk, { room_or_area: "Laundry", details: "Need bags", urgent: false });
  const id = created.body.staffRequest.id;
  const decided = await f.call("POST", "/api/staff-requests/" + id + "/decide", f.tokens.hkHod, { decision: "approved", comment: "Collect after 3pm" });
  assert.equal(decided.status, 200);
  assert.equal(decided.body.staffRequest.status, "approved");
  assert.equal(decided.body.staffRequest.decisionComment, "Collect after 3pm");
  assert.equal(decided.body.staffRequest.decidedByName, "HK Boss");
  const row = await f.db.first("SELECT * FROM staff_requests WHERE id = ?", [id]);
  assert.equal(row.status, "approved");
  assert.equal(row.decision_comment, "Collect after 3pm");
  assert.equal(row.decided_by, "sr-hk-hod");
  const requesterNotes = await notesFor(f.db, "sr-hk");
  const hmNotes = await notesFor(f.db, "sr-hm");
  const suNotes = await notesFor(f.db, "sr-su");
  assert.ok(requesterNotes.some((n) => n.kind === "staff_request_decided" && String(n.body).includes("Collect after 3pm")));
  assert.ok(hmNotes.some((n) => n.kind === "staff_request_decided" && String(n.body).includes("Need bags")));
  assert.ok(suNotes.some((n) => n.kind === "staff_request_decided" && String(n.body).includes("Approved")));
});

await runTest("department manager reject with comment notifies requester and HM/Superusers", async () => {
  const f = await fixture();
  const created = await f.call("POST", "/api/staff-requests", f.tokens.hk, { room_or_area: "Office", details: "New chair", urgent: false });
  const id = created.body.staffRequest.id;
  const decided = await f.call("POST", "/api/staff-requests/" + id + "/decide", f.tokens.hkHod, { decision: "rejected", comment: "No budget this month" });
  assert.equal(decided.status, 200);
  assert.equal(decided.body.staffRequest.status, "rejected");
  const row = await f.db.first("SELECT * FROM staff_requests WHERE id = ?", [id]);
  assert.equal(row.status, "rejected");
  assert.equal(row.decision_comment, "No budget this month");
  const requesterNotes = await notesFor(f.db, "sr-hk");
  const hmNotes = await notesFor(f.db, "sr-hm");
  const suNotes = await notesFor(f.db, "sr-su");
  assert.ok(requesterNotes.some((n) => n.kind === "staff_request_decided" && String(n.title).includes("Rejected")));
  assert.ok(hmNotes.some((n) => n.kind === "staff_request_decided" && String(n.body).includes("No budget this month")));
  assert.ok(suNotes.some((n) => n.kind === "staff_request_decided" && String(n.body).includes("Rejected")));
});

await runTest("double decide returns 409 and does not overwrite", async () => {
  const f = await fixture();
  const created = await f.call("POST", "/api/staff-requests", f.tokens.hk, { room_or_area: "Store", details: "Bulbs", urgent: false });
  const id = created.body.staffRequest.id;
  const first = await f.call("POST", "/api/staff-requests/" + id + "/decide", f.tokens.hkHod, { decision: "approved", comment: "Yes" });
  const second = await f.call("POST", "/api/staff-requests/" + id + "/decide", f.tokens.hm, { decision: "rejected", comment: "Changed mind" });
  assert.equal(first.status, 200);
  assert.equal(second.status, 409);
  const row = await f.db.first("SELECT * FROM staff_requests WHERE id = ?", [id]);
  assert.equal(row.status, "approved");
  assert.equal(row.decision_comment, "Yes");
  assert.equal(row.decided_by, "sr-hk-hod");
});

const failed = results.filter((r) => !r.pass);
console.log("staff-requests: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
process.exit(failed.length ? 1 : 0);
