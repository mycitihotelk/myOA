import assert from "node:assert/strict";
import { createUserProfile } from "../src/auth.ts";
import { applyWorkflowAction, assertFloorStockBeforeRoomStart, enqueueRooms, evaluateTopUpDutyForAttendant, getWorkflow, releaseClockedOutTopUpDuties, releaseTopUpDutiesForUid, runDispatch } from "../src/hk-workflow.ts";
import { CORE_AMENITIES, CORE_LINEN, defaultRoomNeed, expectedClean, sumStock } from "../src/hk-workflow-core.ts";
import { handleRequest } from "../src/router.ts";
import { openMigratedSqlite } from "../src/local-server.ts";

const now0 = new Date("2026-12-28T02:00:00Z");
const T = now0.toISOString();

async function fixture() {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
  const mk = (uid, name, n, role, department, nickname) => createUserProfile(db, boot, { uid, staffCode: uid, name, nickname, mobile: "+6012988000" + n, role, department, password: "Password!123" });
  const hod = await mk("td-hod", "HK Lead", 1, "hod", "Housekeeping", "Lead");
  const sup = await mk("td-sup", "HK Super", 2, "supervisor", "Housekeeping", "Super");
  const a = await mk("td-a", "Alpha Tan", 3, "staff", "Housekeeping", "Ace");
  const b = await mk("td-b", "Bravo Lim", 4, "staff", "Housekeeping", "Bea");
  const c = await mk("td-c", "Charlie Ng", 5, "staff", "Housekeeping", "Cal");
  for (const [n, f, t] of [["301", 3, "Deluxe"], ["302", 3, "Family"], ["303", 3, "Standard"], ["304", 3, "Standard"], ["201", 2, "Standard"], ["202", 2, "Standard"]]) {
    await db.run("INSERT INTO rooms(room_number,floor,room_type,occupancy_status,cleanliness_status,inspection_status,block_status,maintenance_status,updated_at) VALUES(?,?,?,'vacant','clean','inspected','none','ok',?)", [n, f, t, T]);
  }
  const linen = Object.fromEntries(CORE_LINEN.map((k) => [k, { normal: 500, stained: 0, par: 100 }]));
  const amen = Object.fromEntries(CORE_AMENITIES.map((k) => [k, { stock: 500, par: 100 }]));
  await db.run("INSERT INTO settings(key,value_json,updated_at) VALUES('linen_inventory',?,?),('amenities_inventory',?,?)", [JSON.stringify(linen), T, JSON.stringify(amen), T]);
  const punch = (uid) => db.run("INSERT INTO attendance_daily_ledger(id,uid,work_date,clock_in_at,clock_in_time,created_at,updated_at) VALUES(?,?,'2026-12-28',?,'09:00',?,?)", ["l-" + uid, uid, T, T, T]);
  return { db, sqlite, hod, sup, a, b, c, punch };
}

async function auditActions(db, action) {
  return db.all("SELECT * FROM audit_log WHERE action = ? ORDER BY seq ASC", [action]);
}

async function mainQty(db, key) {
  const linen = JSON.parse((await db.first("SELECT value_json FROM settings WHERE key='linen_inventory'")).value_json);
  const amen = JSON.parse((await db.first("SELECT value_json FROM settings WHERE key='amenities_inventory'")).value_json);
  return linen[key] ? linen[key].normal : amen[key].stock;
}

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

await runTest("1. First attendant accepts room on short floor -> duty with 15-min dueAt and exact items", async () => {
  const f = await fixture();
  try {
    await f.punch(f.a.uid);
    await enqueueRooms(f.db, [{ room: "301", kind: "checkout" }], now0);
    const assigned = await runDispatch(f.db, now0);
    assert.equal(assigned[0].uid, f.a.uid);
    const wf = await getWorkflow(f.db, f.a, now0);
    const duty = wf.topUpDuties[3];
    assert.equal(duty.assigneeUid, f.a.uid);
    assert.equal(duty.assigneeName, "Ace");
    assert.equal(duty.room, "301");
    assert.deepEqual(duty.items, defaultRoomNeed("Deluxe"));
    assert.equal(Date.parse(duty.dueAt) - Date.parse(duty.assignedAt), 15 * 60_000);
    const notes = await f.db.all("SELECT * FROM notifications WHERE uid = ?", [f.a.uid]);
    assert.ok(notes.some((n) => /top-up assigned/i.test(n.title)));
    const other = await f.db.all("SELECT * FROM notifications WHERE uid = ?", [f.b.uid]);
    assert.equal(other.filter((n) => /short by/i.test(n.body || "")).length, 0);
    assert.equal((await auditActions(f.db, "hk_topup_duty_assigned")).length, 1);
  } finally { f.sqlite.close(); }
});

await runTest("2. Person B accepts room when floor stock is enough for B -> B gets no notice, A keeps duty", async () => {
  const f = await fixture();
  try {
    await f.punch(f.a.uid);
    await f.punch(f.b.uid);
    await applyWorkflowAction(f.db, f.a, { action: "prepare_floor", floor: 3, serviceDate: "2026-12-28", need: defaultRoomNeed("Standard") }, now0);
    await enqueueRooms(f.db, [{ room: "303", kind: "checkout" }, { room: "304", kind: "checkout" }], now0);
    await evaluateTopUpDutyForAttendant(f.db, f.a.uid, "303", now0);
    await f.db.run("UPDATE housekeeping_tasks SET claimed_by = ?, claimed_at = ?, status = 'claimed', updated_at = ? WHERE room_number = '303'", [f.a.uid, T, T]);
    let wf = await getWorkflow(f.db, f.a, now0);
    assert.equal(wf.topUpDuties[3].assigneeUid, f.a.uid);
    await f.db.run("UPDATE housekeeping_tasks SET claimed_by = ?, claimed_at = ?, status = 'claimed', updated_at = ? WHERE room_number = '304'", [f.b.uid, T, T]);
    await evaluateTopUpDutyForAttendant(f.db, f.b.uid, "304", now0);
    wf = await getWorkflow(f.db, f.b, now0);
    assert.equal(wf.topUpDuties[3].assigneeUid, f.a.uid);
    const bNotes = await f.db.all("SELECT * FROM notifications WHERE uid = ?", [f.b.uid]);
    assert.equal(bNotes.filter((n) => /top-up assigned/i.test(n.title)).length, 0);
    const aWf = await getWorkflow(f.db, f.a, now0);
    assert.equal(aWf.topUpReassignmentNotices.length, 0);
  } finally { f.sqlite.close(); }
});

await runTest("3. Person B accepts when floor stock is below B need and < 15 min -> A keeps duty, B is blocked", async () => {
  const f = await fixture();
  try {
    await f.punch(f.a.uid);
    await f.punch(f.b.uid);
    await enqueueRooms(f.db, [{ room: "301", kind: "checkout" }], now0);
    await runDispatch(f.db, now0);
    await enqueueRooms(f.db, [{ room: "302", kind: "checkout" }], now0);
    await f.db.run("UPDATE housekeeping_tasks SET claimed_by = ?, claimed_at = ?, status = 'claimed', updated_at = ? WHERE room_number = '302'", [f.b.uid, T, T]);
    const later = new Date(now0.getTime() + 3 * 60_000);
    const evalB = await evaluateTopUpDutyForAttendant(f.db, f.b.uid, "302", later);
    assert.equal(evalB.kind, "blocked");
    const wfA = await getWorkflow(f.db, f.a, later);
    const wfB = await getWorkflow(f.db, f.b, later);
    assert.equal(wfA.topUpDuties[3].assigneeUid, f.a.uid);
    assert.equal(wfB.topUpDuties[3].assigneeUid, f.a.uid);
    assert.equal(wfB.topUpDuties[3].assigneeName, "Ace");
    assert.ok(Date.parse(wfB.topUpDuties[3].dueAt) > later.getTime());
  } finally { f.sqlite.close(); }
});

await runTest("4. Person B accepts when floor stock is below B need and >= 15 min -> duty reassigned, audit written, A gets notice", async () => {
  const f = await fixture();
  try {
    await f.punch(f.a.uid);
    await f.punch(f.b.uid);
    await enqueueRooms(f.db, [{ room: "301", kind: "checkout" }], now0);
    await runDispatch(f.db, now0);
    const first = (await getWorkflow(f.db, f.a, now0)).topUpDuties[3];
    await enqueueRooms(f.db, [{ room: "302", kind: "checkout" }], now0);
    await f.db.run("UPDATE housekeeping_tasks SET claimed_by = ?, claimed_at = ?, status = 'claimed', updated_at = ? WHERE room_number = '302'", [f.b.uid, T, T]);
    const later = new Date(now0.getTime() + 15 * 60_000);
    const evalB = await evaluateTopUpDutyForAttendant(f.db, f.b.uid, "302", later);
    assert.equal(evalB.kind, "reassigned");
    const wfA = await getWorkflow(f.db, f.a, later);
    const wfB = await getWorkflow(f.db, f.b, later);
    assert.equal(wfB.topUpDuties[3].assigneeUid, f.b.uid);
    assert.equal(wfB.topUpDuties[3].assigneeName, "Bea");
    assert.equal(Date.parse(wfB.topUpDuties[3].dueAt) - later.getTime(), 15 * 60_000);
    assert.notEqual(wfB.topUpDuties[3].assignedAt, first.assignedAt);
    assert.equal(wfA.topUpReassignmentNotices.length, 1);
    assert.equal(wfA.topUpReassignmentNotices[0].newAssigneeName, "Bea");
    assert.equal(wfA.topUpReassignmentNotices[0].floor, 3);
    const audits = await auditActions(f.db, "hk_topup_duty_reassigned");
    assert.equal(audits.length, 1);
    const details = JSON.parse(audits[0].details_json);
    assert.equal(details.fromUid, f.a.uid);
    assert.equal(details.toUid, f.b.uid);
    assert.equal(details.reason, "timeout_15m");
    const aNotes = await f.db.all("SELECT * FROM notifications WHERE uid = ?", [f.a.uid]);
    assert.ok(aNotes.some((n) => /reassigned/i.test(n.title + n.body)));
    const noticeId = wfA.topUpReassignmentNotices[0].id;
    await applyWorkflowAction(f.db, f.a, { action: "ack_topup_reassignment", noticeId }, later);
    const after = await getWorkflow(f.db, f.a, later);
    assert.equal(after.topUpReassignmentNotices.length, 0);
    assert.equal((await auditActions(f.db, "hk_topup_reassignment_ack")).length, 1);
  } finally { f.sqlite.close(); }
});

await runTest("5. Person A clocks out -> duty released so next attendant gets it", async () => {
  const f = await fixture();
  try {
    await f.punch(f.a.uid);
    await f.punch(f.b.uid);
    await enqueueRooms(f.db, [{ room: "301", kind: "checkout" }], now0);
    await runDispatch(f.db, now0);
    assert.equal((await getWorkflow(f.db, f.a, now0)).topUpDuties[3].assigneeUid, f.a.uid);
    await f.db.run("UPDATE attendance_daily_ledger SET clock_out_at = ?, clock_out_time = '10:05' WHERE uid = ?", [now0.toISOString(), f.a.uid]);
    await releaseClockedOutTopUpDuties(f.db, now0);
    assert.equal((await getWorkflow(f.db, f.b, now0)).topUpDuties[3], undefined);
    assert.equal((await auditActions(f.db, "hk_topup_duty_released_clockout")).length, 1);
    await enqueueRooms(f.db, [{ room: "302", kind: "checkout" }], now0);
    await f.db.run("UPDATE housekeeping_tasks SET claimed_by = ?, claimed_at = ?, status = 'claimed', updated_at = ? WHERE room_number = '302'", [f.b.uid, T, T]);
    await evaluateTopUpDutyForAttendant(f.db, f.b.uid, "302", now0);
    assert.equal((await getWorkflow(f.db, f.b, now0)).topUpDuties[3].assigneeUid, f.b.uid);
    await releaseTopUpDutiesForUid(f.db, f.b.uid, now0, f.b.role);
  } finally { f.sqlite.close(); }
});

await runTest("6. Stale confirm by non-owner is 409 with zero double-deduction; valid confirm moves stock, ledger, audit; unfilled alerts supervisor", async () => {
  const f = await fixture();
  try {
    await f.punch(f.a.uid);
    await f.punch(f.b.uid);
    await enqueueRooms(f.db, [{ room: "301", kind: "checkout" }], now0);
    await runDispatch(f.db, now0);
    const before = await mainQty(f.db, "P.case");
    await assert.rejects(() => applyWorkflowAction(f.db, f.b, { action: "top_up", floor: 3, room: "301" }, now0), (e) => e.status === 409 && e.code === "TOPUP_DUTY_NOT_ASSIGNED");
    assert.equal(await mainQty(f.db, "P.case"), before);
    const linen = Object.fromEntries(CORE_LINEN.map((k) => [k, { normal: k === "P.case" ? 1 : 500, stained: 0, par: 100 }]));
    const amen = Object.fromEntries(CORE_AMENITIES.map((k) => [k, { stock: 500, par: 100 }]));
    await f.db.run("UPDATE settings SET value_json = ? WHERE key = 'linen_inventory'", [JSON.stringify(linen)]);
    const done = await applyWorkflowAction(f.db, f.a, { action: "top_up", floor: 3, room: "301" }, now0);
    assert.equal(done.result.moved["P.case"], 1);
    assert.ok(sumStock(done.result.unfilled) > 0);
    assert.equal((await getWorkflow(f.db, f.a, now0)).topUpDuties[3], undefined);
    const store = (await getWorkflow(f.db, f.a, now0)).stores.find((s) => s.floor === 3);
    assert.equal(store.toppedUp["P.case"], 1);
    const ledger = await f.db.all("SELECT * FROM linen_ledger WHERE movement_type = 'issue_room'");
    assert.ok(ledger.some((r) => r.actor_id === f.a.uid && /Floor 3/.test(r.notes)));
    assert.equal((await auditActions(f.db, "hk_topup_completed")).length, 1);
    const supNotes = await f.db.all("SELECT * FROM notifications WHERE uid = ?", [f.sup.uid]);
    assert.ok(supNotes.some((n) => /Main HK Store shortfall/i.test(n.title)));
    await assert.rejects(() => applyWorkflowAction(f.db, f.a, { action: "top_up", floor: 3, room: "301" }, now0), (e) => e.status === 409 && e.code === "TOPUP_DUTY_NOT_ASSIGNED");
    assert.equal(await mainQty(f.db, "P.case"), 0);
  } finally { f.sqlite.close(); }
});

await runTest("7. Enqueueing impromptu FMK/MK or unplanned checkout refreshes or assigns the single-owner duty", async () => {
  const f = await fixture();
  try {
    await f.punch(f.a.uid);
    await enqueueRooms(f.db, [{ room: "301", kind: "checkout" }], now0);
    await runDispatch(f.db, now0);
    const before = (await getWorkflow(f.db, f.a, now0)).topUpDuties[3];
    assert.equal(before.assigneeUid, f.a.uid);
    const beforeTotal = sumStock(before.items);
    await enqueueRooms(f.db, [{ room: "302", kind: "stayover", code: "FMK" }], now0);
    const afterFmk = (await getWorkflow(f.db, f.a, now0)).topUpDuties[3];
    assert.equal(afterFmk.assigneeUid, f.a.uid);
    assert.ok(sumStock(afterFmk.items) > beforeTotal);
    await enqueueRooms(f.db, [{ room: "303", kind: "stayover", code: "MK" }], now0);
    const afterMk = (await getWorkflow(f.db, f.a, now0)).topUpDuties[3];
    assert.equal(afterMk.assigneeUid, f.a.uid);
    assert.ok(sumStock(afterMk.items) > sumStock(afterFmk.items));
    const f2 = await fixture();
    try {
      await f2.punch(f2.a.uid);
      await f2.db.run("UPDATE rooms SET cleanliness_status = 'in_progress' WHERE room_number = '201'");
      await f2.db.run("INSERT INTO housekeeping_tasks(id,room_number,task_type,status,claimed_by,claimed_at,created_at,updated_at) VALUES('t201','201','checkout','in_progress',?,?,?,?)", [f2.a.uid, T, T, T]);
      await enqueueRooms(f2.db, [{ room: "202", kind: "checkout" }], now0);
      const duty = (await getWorkflow(f2.db, f2.a, now0)).topUpDuties[2];
      assert.equal(duty.assigneeUid, f2.a.uid);
      assert.equal(duty.assigneeName, "Ace");
      assert.equal(Date.parse(duty.dueAt) - Date.parse(duty.assignedAt), 15 * 60_000);
      assert.ok(sumStock(duty.items) > 0);
    } finally { f2.sqlite.close(); }
  } finally { f.sqlite.close(); }
});

await runTest("8. room_log overdraft completes and writes hk_floor_stock_variance; start is blocked until the floor is topped up", async () => {
  const f = await fixture();
  try {
    await f.punch(f.a.uid);
    await enqueueRooms(f.db, [{ room: "301", kind: "checkout" }], now0);
    await runDispatch(f.db, now0);
    await assert.rejects(() => assertFloorStockBeforeRoomStart(f.db, f.a, "301", now0), (e) => e.status === 409 && e.code === "INSUFFICIENT_FLOOR_STOCK");
    const duty = (await getWorkflow(f.db, f.a, now0)).topUpDuties[3];
    assert.equal(duty.assigneeUid, f.a.uid);
    const logged = await applyWorkflowAction(f.db, f.a, { action: "room_log", room: "301", logId: "over-301", taken: { "P.case": 2 } }, now0);
    const store = logged.workflow.stores.find((s) => s.floor === 3);
    assert.equal(store.roomLogs[0].id, "over-301");
    assert.equal(expectedClean(store)["P.case"], -2);
    const variance = await auditActions(f.db, "hk_floor_stock_variance");
    assert.equal(variance.length, 1);
    const details = JSON.parse(variance[0].details_json);
    assert.equal(details.room, "301");
    assert.ok(details.over.some((o) => o.item === "P.case"));
    await applyWorkflowAction(f.db, f.a, { action: "prepare_floor", floor: 3, serviceDate: "2026-12-28", need: defaultRoomNeed("Deluxe") }, now0);
    await enqueueRooms(f.db, [{ room: "301", kind: "checkout" }], now0);
    await evaluateTopUpDutyForAttendant(f.db, f.a.uid, "301", now0);
    const afterPrep = await getWorkflow(f.db, f.a, now0);
    if (afterPrep.topUpDuties[3]) {
      await applyWorkflowAction(f.db, f.a, { action: "top_up", floor: 3, room: "301", need: defaultRoomNeed("Deluxe") }, now0);
    } else {
      console.info("top-up skipped: floor store already covers Room 301 after prepare");
    }
    await assertFloorStockBeforeRoomStart(f.db, f.a, "301", now0);
    await f.db.run("UPDATE housekeeping_tasks SET status = 'in_progress', started_at = ? WHERE room_number = '301'", [T]);
    await applyWorkflowAction(f.db, f.a, { action: "room_log", room: "301", logId: "drain-301", taken: defaultRoomNeed("Deluxe") }, now0);
    await assertFloorStockBeforeRoomStart(f.db, f.a, "301", now0);
  } finally { f.sqlite.close(); }
});

await runTest("9. Stock-ready Standard MK is dispatched to Person B while Person A holds the Floor 3 Deluxe Bedsheet Q shortfall", async () => {
  const f = await fixture();
  try {
    await f.punch(f.a.uid);
    await applyWorkflowAction(f.db, f.a, { action: "prepare_floor", floor: 3, serviceDate: "2026-12-28", need: defaultRoomNeed("Standard", "MK") }, now0);
    await enqueueRooms(f.db, [{ room: "301", kind: "checkout" }], now0);
    const first = await runDispatch(f.db, now0);
    assert.equal(first[0].uid, f.a.uid);
    assert.equal(first[0].room, "301");
    const duty = (await getWorkflow(f.db, f.a, now0)).topUpDuties[3];
    assert.equal(duty.assigneeUid, f.a.uid);
    assert.ok((duty.items["Bedsheet Q"] || 0) > 0);
    await f.punch(f.b.uid);
    await enqueueRooms(f.db, [{ room: "303", kind: "stayover", code: "MK" }], now0);
    const second = await runDispatch(f.db, now0);
    const bPick = second.find((x) => x.uid === f.b.uid);
    assert.ok(bPick, "Person B should receive a dispatched room");
    assert.equal(bPick.room, "303");
    const owner303 = await f.db.first("SELECT claimed_by FROM housekeeping_tasks WHERE room_number = '303' ORDER BY updated_at DESC LIMIT 1");
    assert.equal(owner303.claimed_by, f.b.uid);
    const owner301 = await f.db.first("SELECT claimed_by FROM housekeeping_tasks WHERE room_number = '301' ORDER BY updated_at DESC LIMIT 1");
    assert.equal(owner301.claimed_by, f.a.uid);
    await assertFloorStockBeforeRoomStart(f.db, f.b, "303", now0);
    await assert.rejects(() => assertFloorStockBeforeRoomStart(f.db, f.a, "301", now0), (e) => e.status === 409 && e.code === "INSUFFICIENT_FLOOR_STOCK");
  } finally { f.sqlite.close(); }
});

await runTest("10. HTTP start stays blocked for a short floor and room_log still succeeds", async () => {
  const f = await fixture();
  try {
    await f.punch(f.a.uid);
    const token = (await handleRequest(f.db, new Request("https://myoa.local/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mobile: "+60129880003", password: "Password!123" }) }), {}, now0));
    const login = await token.json();
    await enqueueRooms(f.db, [{ room: "301", kind: "checkout" }], now0);
    await runDispatch(f.db, now0);
    const start = await handleRequest(f.db, new Request("https://myoa.local/api/rooms/301/assign", { method: "POST", headers: { authorization: "Bearer " + login.token, "content-type": "application/json" }, body: JSON.stringify({ action: "start" }) }), {}, now0);
    assert.equal(start.status, 409);
    assert.equal((await start.json()).error, "INSUFFICIENT_FLOOR_STOCK");
    const log = await handleRequest(f.db, new Request("https://myoa.local/api/housekeeping/workflow", { method: "POST", headers: { authorization: "Bearer " + login.token, "content-type": "application/json" }, body: JSON.stringify({ action: "room_log", room: "301", logId: "http-301", taken: { "P.case": 2 } }) }), {}, now0);
    assert.equal(log.status, 200);
  } finally { f.sqlite.close(); }
});

const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
console.log("\n=== TOP-UP DUTY SUMMARY: " + passed + "/" + results.length + " PASSED, " + failed + " FAILED ===\n");
if (failed > 0) process.exit(1);
