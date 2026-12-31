import assert from "node:assert/strict";
import { createUserProfile, loginWithMobile } from "../src/auth.ts";
import { createOpsApp } from "../src/app.ts";
import { createSqlAdapterFromSqlDatabase } from "../src/framework/db.ts";
import { createInMemoryEventBus } from "../src/framework/event-bus.ts";
import { applyWorkflowAction } from "../src/hk-workflow.ts";
import { openMigratedSqlite } from "../src/local-server.ts";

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
    createUserProfile(db, boot, { uid, staffCode: uid, name: extra.name || uid, mobile: extra.mobile, password: "Password!123", role, department }, NOW);
  await mk("lp-su", "superuser", "", { mobile: "+60129991001", name: "Super User" });
  await mk("lp-hm", "hm", "Management", { mobile: "+60129991002", name: "Hotel Manager" });
  await mk("lp-hk", "staff", "Housekeeping", { mobile: "+60129991003", name: "HK Staff" });
  await mk("lp-fo", "staff", "Front Office", { mobile: "+60129991004", name: "FO Staff" });
  await mk("lp-hod", "hod", "Housekeeping", { mobile: "+60129991005", name: "HK Manager" });
  await db.run(
    "INSERT INTO rooms(room_number,tenant_id,floor,room_type,occupancy_status,cleanliness_status,inspection_status,block_status,maintenance_status,updated_at) VALUES('101','myciti',1,'Standard','vacant','dirty','pending','none','ok',?)",
    [NOW.toISOString()],
  );
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60129991001"),
    hm: await tokenOf("+60129991002"),
    hk: await tokenOf("+60129991003"),
    fo: await tokenOf("+60129991004"),
    hod: await tokenOf("+60129991005"),
  };
  const eventBus = createInMemoryEventBus();
  const app = createOpsApp({ sql: createSqlAdapterFromSqlDatabase(db), db, eventBus, now: NOW });
  const call = async (method, path, token, body) => {
    const r = await app.request("https://myoa.local" + path, {
      method,
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  const hkUser = await db.first("SELECT * FROM users WHERE uid = ?", ["lp-hk"]);
  const foUser = await db.first("SELECT * FROM users WHERE uid = ?", ["lp-fo"]);
  return { db, sqlite, tokens, eventBus, call, hkUser, foUser };
}

await runTest("completing an unstarted room after refused start returns 409 and leaves the room dirty", async () => {
  const f = await fixture();
  try {
    const started = await f.call("POST", "/api/rooms/101/assign", f.tokens.hk, { action: "start" });
    assert.equal(started.status, 409);
    assert.equal(started.body.error, "INSUFFICIENT_FLOOR_STOCK");
    const completed = await f.call("POST", "/api/rooms/101/assign", f.tokens.hk, { action: "complete" });
    assert.equal(completed.status, 409);
    assert.equal(completed.body.error, "TASK_NOT_STARTED");
    const room = await f.db.first("SELECT cleanliness_status FROM rooms WHERE room_number = ?", ["101"]);
    assert.equal(room.cleanliness_status, "dirty");
    const task = await f.db.first("SELECT status, started_at FROM housekeeping_tasks WHERE room_number = ? ORDER BY created_at DESC LIMIT 1", ["101"]);
    if (task) {
      assert.notEqual(task.status, "completed");
      assert.equal(task.started_at, null);
    } else {
      console.error("live_pass.complete_unstarted_no_task", "start refusal left no housekeeping task row");
    }
  } finally {
    f.sqlite.close();
  }
});

await runTest("extreme on-duty timestamps return 400", async () => {
  const f = await fixture();
  try {
    for (const at of ["+275760-09-13T00:00:00.000Z", "-271821-04-20T00:00:00.000Z"]) {
      const res = await f.call("GET", "/api/on-duty?at=" + encodeURIComponent(at), f.tokens.hm);
      assert.equal(res.status, 400, at + " -> " + res.status + " " + JSON.stringify(res.body));
      assert.equal(res.body.error, "INVALID_TIMESTAMP");
    }
    const compare = await f.call("GET", "/api/on-duty?compareAt=" + encodeURIComponent("+275760-09-13T00:00:00.000Z"), f.tokens.hm);
    assert.equal(compare.status, 400);
    const ok = await f.call("GET", "/api/on-duty?at=" + encodeURIComponent("2026-12-20T02:00:00.000Z"), f.tokens.hm);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  } finally {
    f.sqlite.close();
  }
});

await runTest("stayover_request for unknown or empty room does not publish an event", async () => {
  const f = await fixture();
  try {
    const unknown = await f.call("POST", "/api/housekeeping/workflow", f.tokens.fo, { action: "stayover_request", room: "9999", code: "MK" });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error, "ROOM_NOT_FOUND");
    const empty = await f.call("POST", "/api/housekeeping/workflow", f.tokens.fo, { action: "stayover_request", room: "", code: "MK" });
    assert.equal(empty.status, 400);
    assert.equal(f.eventBus.published.some((event) => event.topic === "guest_request.created"), false);
    const ok = await f.call("POST", "/api/housekeeping/workflow", f.tokens.fo, { action: "stayover_request", room: "101", code: "MK" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(f.eventBus.published.some((event) => event.topic === "guest_request.created"), true);
  } finally {
    f.sqlite.close();
  }
});

await runTest("staff and guest request text fields reject wrong types and oversized values", async () => {
  const f = await fixture();
  try {
    const staffObject = await f.call("POST", "/api/staff-requests", f.tokens.hk, { room_or_area: { room: "101" }, details: "Need towels", urgent: false });
    assert.equal(staffObject.status, 400);
    const staffLong = await f.call("POST", "/api/staff-requests", f.tokens.hk, { room_or_area: "A".repeat(201), details: "Need towels", urgent: false });
    assert.equal(staffLong.status, 400);
    const staffDetailsLong = await f.call("POST", "/api/staff-requests", f.tokens.hk, { room_or_area: "Room 101", details: "B".repeat(4001), urgent: false });
    assert.equal(staffDetailsLong.status, 400);
    const created = await f.call("POST", "/api/staff-requests", f.tokens.hk, { room_or_area: "Room 101", details: "Need towels", urgent: false });
    assert.equal(created.status, 201);
    const decideObject = await f.call("POST", "/api/staff-requests/" + created.body.staffRequest.id + "/decide", f.tokens.hod, { decision: "approved", comment: { text: "ok" } });
    assert.equal(decideObject.status, 400);
    const guestObject = await f.call("POST", "/api/guest-requests", f.tokens.fo, { roomNumber: "101", category: "towels", details: { nested: true } });
    assert.equal(guestObject.status, 400);
    const guestLong = await f.call("POST", "/api/guest-requests", f.tokens.fo, { roomNumber: "101", category: "towels", details: "C".repeat(4001) });
    assert.equal(guestLong.status, 400);
    const guestOk = await f.call("POST", "/api/guest-requests", f.tokens.fo, { roomNumber: "101", category: "towels", details: "Need extra towels" });
    assert.equal(guestOk.status, 201, JSON.stringify(guestOk.body));
  } finally {
    f.sqlite.close();
  }
});

await runTest("end_shift_submit rejects negative, non-numeric, and NaN inventory counts", async () => {
  const f = await fixture();
  try {
    const negative = await f.call("POST", "/api/housekeeping/workflow", f.tokens.hk, { action: "end_shift_submit", counted: { clean: { "P.case": -5 }, dirty: {}, stained: {} } });
    assert.equal(negative.status, 400);
    assert.equal(negative.body.error, "INVALID_COUNT");
    const words = await f.call("POST", "/api/housekeeping/workflow", f.tokens.hk, { action: "end_shift_submit", counted: { clean: { "P.case": "abc" }, dirty: {}, stained: {} } });
    assert.equal(words.status, 400);
    assert.equal(words.body.error, "INVALID_COUNT");
    await assert.rejects(
      () => applyWorkflowAction(f.db, f.hkUser, { action: "end_shift_submit", counted: { clean: { "P.case": Number.NaN }, dirty: {}, stained: {} } }, NOW),
      (err) => err.status === 400 && err.code === "INVALID_COUNT",
    );
  } finally {
    f.sqlite.close();
  }
});

const failed = results.filter((r) => !r.pass);
console.log("TOTAL " + results.length + " PASS " + (results.length - failed.length) + " FAIL " + failed.length);
process.exit(failed.length ? 1 : 0);
