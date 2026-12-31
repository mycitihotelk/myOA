import assert from "node:assert/strict";
import { Hono } from "hono";
import { createUserProfile, loginWithMobile } from "../src/auth.ts";
import { createOpsApp } from "../src/app.ts";
import { requestContextFromSessionUser } from "../src/framework/context.ts";
import { createSqlAdapterFromSqlDatabase } from "../src/framework/db.ts";
import { createInMemoryEventBus } from "../src/framework/event-bus.ts";
import { openMigratedSqlite } from "../src/local-server.ts";
import { handleRequest } from "../src/router.ts";

const NOW = new Date("2026-12-20T01:00:00.000Z");
const GEO = { lat: 3.151217, lng: 101.696186, accuracyM: 10, isMocked: false };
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

function placeholderCount(sql) {
  return (String(sql).match(/\?/g) || []).length;
}

function assertPortableSql(sql, params, tenantIds) {
  const text = String(sql);
  const bound = params ?? [];
  if (placeholderCount(text) !== bound.length) {
    throw new Error("SqlAdapter parameter count mismatch: placeholders=" + placeholderCount(text) + " params=" + bound.length + " sql=" + text);
  }
  for (const tenantId of tenantIds) {
    if (!tenantId) continue;
    if (text.includes("'" + tenantId + "'") || text.includes('"' + tenantId + '"')) {
      throw new Error("SqlAdapter rejected raw tenant id interpolation for " + tenantId);
    }
  }
}

function wrapPortableSqlAdapter(inner, tenantIds) {
  const stats = { calls: 0 };
  const check = (sql, params) => {
    stats.calls += 1;
    assertPortableSql(sql, params, tenantIds);
  };
  return {
    stats,
    async query(sql, params = []) {
      check(sql, params);
      return inner.query(sql, params);
    },
    async queryOne(sql, params = []) {
      check(sql, params);
      return inner.queryOne(sql, params);
    },
    async execute(sql, params = []) {
      check(sql, params);
      return inner.execute(sql, params);
    },
    async batch(statements) {
      for (const statement of statements) check(statement.sql, statement.params ?? []);
      return inner.batch(statements);
    },
  };
}

async function fixture() {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, canClaimOt: false, active: true, mustChangePassword: false, anywhere: true };
  const mk = (uid, role, department, extra = {}) =>
    createUserProfile(db, boot, { uid, staffCode: uid, name: extra.name || uid, mobile: extra.mobile, password: "Password!123", role, department, nickname: extra.nickname }, NOW);
  await mk("sk-su", "superuser", "", { mobile: "+60128882001", name: "Super User" });
  await mk("sk-hm", "hm", "Management", { mobile: "+60128882002", name: "Hotel Manager" });
  await mk("sk-hk-hod", "hod", "Housekeeping", { mobile: "+60128882003", name: "HK Manager" });
  await mk("sk-hk", "staff", "Housekeeping", { mobile: "+60128882004", name: "HK Staff", nickname: "Ayu" });
  await mk("sk-fo", "staff", "Front Office", { mobile: "+60128882005", name: "FO Staff" });
  await mk("sk-mt", "hod", "Maintenance", { mobile: "+60128882006", name: "MT Manager" });
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60128882001"),
    hm: await tokenOf("+60128882002"),
    hkHod: await tokenOf("+60128882003"),
    hk: await tokenOf("+60128882004"),
    fo: await tokenOf("+60128882005"),
    mt: await tokenOf("+60128882006"),
  };
  return { db, sqlite, tokens };
}

async function seedRoom(db, room, tenantId) {
  const inserted = await db.run(
    "INSERT INTO rooms(room_number,tenant_id,floor,room_type,occupancy_status,cleanliness_status,inspection_status,block_status,maintenance_status,updated_at) VALUES(?,?,1,'Standard','vacant','dirty','pending','none','ok',?)",
    [room, tenantId, NOW.toISOString()],
  );
  if (!inserted || inserted.changes !== 1) {
    throw new Error("Failed to seed room " + room + " for tenant " + tenantId);
  }
}

async function resolveSkyshotContext({ request, db }) {
  const tenantId = String(request.headers.get("x-tenant-id") || "").trim();
  const propertyId = String(request.headers.get("x-property-id") || "").trim();
  if (!tenantId || !propertyId) {
    console.error("skyshot_host.missing_tenant_or_property_header");
    return null;
  }
  const auth = request.headers.get("authorization") ?? "";
  const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!token) {
    console.error("skyshot_host.missing_auth");
    return null;
  }
  const me = await handleRequest(db, new Request("https://myoa.local/api/auth/me", {
    headers: { authorization: "Bearer " + token },
  }), {}, NOW);
  if (me.status !== 200) {
    console.error("skyshot_host.auth_rejected", me.status);
    return null;
  }
  const body = await me.json();
  return requestContextFromSessionUser(body.user, { tenantId, propertyId });
}

function mountHost(sql, eventBus) {
  const ops = createOpsApp({
    sql,
    eventBus,
    now: NOW,
    resolveContext: resolveSkyshotContext,
  });
  const parent = new Hono();
  parent.route("/ops", ops);
  return parent;
}

async function hostCall(parent, method, path, token, tenantId, propertyId, body) {
  const headers = {
    "x-tenant-id": tenantId,
    "x-property-id": propertyId,
  };
  if (token) headers.authorization = "Bearer " + token;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await parent.request("https://skyshot.local/ops" + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const raw = await response.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    data = raw;
  }
  return { status: response.status, data };
}

function assertEnvelope(event, topic, tenantId, propertyId, actorId) {
  assert.equal(event.topic, topic);
  assert.equal(event.version, 1);
  assert.equal(event.tenantId, tenantId);
  assert.equal(event.propertyId, propertyId);
  assert.equal(typeof event.idempotencyKey, "string");
  assert.ok(event.idempotencyKey.startsWith(topic + ":" + tenantId + ":"));
  assert.equal(event.occurredAt, NOW.toISOString());
  assert.equal(event.actorId, actorId);
  assert.equal(typeof event.payload, "object");
  assert.ok(event.payload);
}

async function runContractSuite(label, makeSql) {
  await runTest(label + " host mount serves staff, ops, and workforce routes under /ops/api", async () => {
    const f = await fixture();
    await seedRoom(f.db, "401", "tenant_a");
    const sql = makeSql(f.db);
    const eventBus = createInMemoryEventBus();
    const parent = mountHost(sql, eventBus);

    const missing = await parent.request("https://skyshot.local/ops/api/staff-requests", {
      headers: { authorization: "Bearer " + f.tokens.hk },
    });
    assert.equal(missing.status, 401);

    const health = await parent.request("https://skyshot.local/ops/api/health");
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);

    const created = await hostCall(parent, "POST", "/api/staff-requests", f.tokens.hk, "tenant_a", "tenant_a-kl", {
      room_or_area: "Sky store",
      details: "Need linen",
      urgent: false,
    });
    assert.equal(created.status, 201);
    const listed = await hostCall(parent, "GET", "/api/staff-requests", f.tokens.hm, "tenant_a", "tenant_a-kl");
    assert.equal(listed.status, 200);
    assert.equal(listed.data.staffRequests.length, 1);

    const rooms = await hostCall(parent, "GET", "/api/rooms", f.tokens.hkHod, "tenant_a", "tenant_a-kl");
    assert.equal(rooms.status, 200);
    assert.equal(rooms.data.rooms.some((room) => room.room_number === "401"), true);

    const assigned = await hostCall(parent, "POST", "/api/rooms/401/assign", f.tokens.hkHod, "tenant_a", "tenant_a-kl", {
      action: "assign",
      assigneeUid: "sk-hk",
    });
    assert.equal(assigned.status, 200);

    const linen = await hostCall(parent, "POST", "/api/linen/batches", f.tokens.hkHod, "tenant_a", "tenant_a-kl", {
      vendorName: "Sky Linen",
      manifestNo: "SKY-1",
      sentDate: "2026-12-20",
      sentItems: { "B.towel": 4 },
    });
    assert.equal(linen.status, 201);

    const pci = await hostCall(parent, "POST", "/api/pci", f.tokens.fo, "tenant_a", "tenant_a-kl", { room: "401" });
    assert.equal(pci.status, 201);

    const guest = await hostCall(parent, "POST", "/api/guest-requests", f.tokens.fo, "tenant_a", "tenant_a-kl", {
      roomNumber: "401",
      category: "towels",
      details: "Need two extra towels",
      priority: "normal",
    });
    assert.equal(guest.status, 201);

    const ticket = await hostCall(parent, "POST", "/api/maintenance/tickets", f.tokens.mt, "tenant_a", "tenant_a-kl", {
      roomNumber: "401",
      title: "Leaking tap",
      description: "Bathroom",
      priority: "high",
    });
    assert.equal(ticket.status, 201);

    const shift = await hostCall(parent, "POST", "/api/shifts", f.tokens.hkHod, "tenant_a", "tenant_a-kl", {
      code: "MORN",
      name: "Morning",
      department: "Housekeeping",
      startTime: "08:00",
      endTime: "17:00",
      breakMinutes: 60,
    });
    assert.equal(shift.status, 201);

    const draft = await hostCall(parent, "POST", "/api/rosters/draft", f.tokens.hkHod, "tenant_a", "tenant_a-kl", {
      uid: "sk-hk",
      yearMonth: "2026-12",
      days: { "2026-12-20": { dayType: "W", shiftCode: "MORN" } },
    });
    assert.equal(draft.status, 200);

    const leave = await hostCall(parent, "POST", "/api/leave", f.tokens.hk, "tenant_a", "tenant_a-kl", {
      leaveType: "AL",
      startDate: "2026-12-28",
      endDate: "2026-12-28",
      days: 1,
      reason: "Family",
    });
    assert.equal(leave.status, 201);

    const ot = await hostCall(parent, "POST", "/api/ot", f.tokens.hk, "tenant_a", "tenant_a-kl", {
      workDate: "2026-12-21",
      startTime: "18:00",
      endTime: "20:00",
      reason: "Late rooms",
    });
    assert.equal(ot.status, 201);

    const today = await hostCall(parent, "GET", "/api/attendance/today", f.tokens.hk, "tenant_a", "tenant_a-kl");
    assert.equal(today.status, 200);

    const staffRow = await f.db.first("SELECT tenant_id FROM staff_requests WHERE id = ?", [created.data.staffRequest.id]);
    assert.equal(staffRow.tenant_id, "tenant_a");
    f.sqlite.close();
  });

  await runTest(label + " tenant A cannot read or mutate tenant B records", async () => {
    const f = await fixture();
    await seedRoom(f.db, "501", "tenant_a");
    await seedRoom(f.db, "502", "tenant_b");
    const sql = makeSql(f.db);
    const parent = mountHost(sql, createInMemoryEventBus());

    const staffA = await hostCall(parent, "POST", "/api/staff-requests", f.tokens.hk, "tenant_a", "tenant_a-kl", {
      room_or_area: "A pantry",
      details: "Soap",
      urgent: false,
    });
    assert.equal(staffA.status, 201);
    const staffId = staffA.data.staffRequest.id;

    const staffListB = await hostCall(parent, "GET", "/api/staff-requests", f.tokens.hm, "tenant_b", "tenant_b-kl");
    assert.equal(staffListB.status, 200);
    assert.equal(staffListB.data.staffRequests.length, 0);
    const staffDecideB = await hostCall(parent, "POST", "/api/staff-requests/" + staffId + "/decide", f.tokens.hkHod, "tenant_b", "tenant_b-kl", {
      decision: "approved",
      comment: "cross tenant",
    });
    assert.equal(staffDecideB.status, 404);

    const assigned = await hostCall(parent, "POST", "/api/rooms/501/assign", f.tokens.hkHod, "tenant_a", "tenant_a-kl", {
      action: "assign",
      assigneeUid: "sk-hk",
    });
    assert.equal(assigned.status, 200);
    const taskId = assigned.data.task.id;
    const roomsB = await hostCall(parent, "GET", "/api/rooms", f.tokens.hkHod, "tenant_b", "tenant_b-kl");
    assert.equal(roomsB.data.rooms.some((room) => room.room_number === "501"), false);
    assert.equal(roomsB.data.rooms.some((room) => room.room_number === "502"), true);
    const claimB = await hostCall(parent, "POST", "/api/housekeeping/tasks/" + taskId + "/claim", f.tokens.hk, "tenant_b", "tenant_b-kl", {});
    assert.equal(claimB.status, 404);

    const pci = await hostCall(parent, "POST", "/api/pci", f.tokens.fo, "tenant_a", "tenant_a-kl", { room: "501" });
    assert.equal(pci.status, 201);
    const pciListB = await hostCall(parent, "GET", "/api/pci", f.tokens.hkHod, "tenant_b", "tenant_b-kl");
    assert.equal(pciListB.data.active.length, 0);
    const pciPatchB = await hostCall(parent, "PATCH", "/api/pci/" + pci.data.pci.id, f.tokens.hk, "tenant_b", "tenant_b-kl", { action: "start" });
    assert.equal(pciPatchB.status, 404);

    const ticket = await hostCall(parent, "POST", "/api/maintenance/tickets", f.tokens.mt, "tenant_a", "tenant_a-kl", {
      roomNumber: "501",
      title: "AC fault",
      description: "No cooling",
      priority: "urgent",
    });
    assert.equal(ticket.status, 201);
    const ticketsB = await hostCall(parent, "GET", "/api/maintenance/tickets", f.tokens.mt, "tenant_b", "tenant_b-kl");
    assert.equal(ticketsB.data.tickets.length, 0);
    const resolveB = await hostCall(parent, "POST", "/api/maintenance/tickets/" + ticket.data.ticket.id + "/resolve", f.tokens.mt, "tenant_b", "tenant_b-kl", {});
    assert.equal(resolveB.status, 404);

    const guest = await hostCall(parent, "POST", "/api/guest-requests", f.tokens.fo, "tenant_a", "tenant_a-kl", {
      roomNumber: "501",
      category: "amenities",
      details: "Need soap",
      priority: "normal",
    });
    assert.equal(guest.status, 201);
    const guestsB = await hostCall(parent, "GET", "/api/guest-requests", f.tokens.fo, "tenant_b", "tenant_b-kl");
    assert.equal(guestsB.data.guestRequests.length, 0);
    const guestDoneB = await hostCall(parent, "POST", "/api/guest-requests/" + guest.data.guestRequest.id + "/complete", f.tokens.fo, "tenant_b", "tenant_b-kl", {});
    assert.equal(guestDoneB.status, 404);

    const shiftA = await hostCall(parent, "POST", "/api/shifts", f.tokens.hkHod, "tenant_a", "tenant_a-kl", {
      code: "MORN",
      name: "Morning",
      department: "Housekeeping",
      startTime: "08:00",
      endTime: "17:00",
    });
    assert.equal(shiftA.status, 201);
    const draftA = await hostCall(parent, "POST", "/api/rosters/draft", f.tokens.hkHod, "tenant_a", "tenant_a-kl", {
      uid: "sk-hk",
      yearMonth: "2026-12",
      days: { "2026-12-20": { dayType: "W", shiftCode: "MORN" } },
    });
    assert.equal(draftA.status, 200);
    const leaveA = await hostCall(parent, "POST", "/api/leave", f.tokens.hk, "tenant_a", "tenant_a-kl", {
      leaveType: "AL",
      startDate: "2026-12-28",
      endDate: "2026-12-28",
      days: 1,
      reason: "A leave",
    });
    assert.equal(leaveA.status, 201);
    const otA = await hostCall(parent, "POST", "/api/ot", f.tokens.hk, "tenant_a", "tenant_a-kl", {
      workDate: "2026-12-21",
      startTime: "18:00",
      endTime: "20:00",
      reason: "A OT",
    });
    assert.equal(otA.status, 201);
    const clockA = await hostCall(parent, "POST", "/api/attendance/clock", f.tokens.hk, "tenant_a", "tenant_a-kl", {
      action: "in",
      geo: GEO,
    });
    assert.equal(clockA.status, 200);

    const rostersB = await hostCall(parent, "GET", "/api/rosters?yearMonth=2026-12", f.tokens.hkHod, "tenant_b", "tenant_b-kl");
    assert.equal(rostersB.data.rosters.length, 0);
    const leaveListB = await hostCall(parent, "GET", "/api/leave", f.tokens.hm, "tenant_b", "tenant_b-kl");
    assert.equal(leaveListB.data.leaves.length, 0);
    const leaveDecideB = await hostCall(parent, "POST", "/api/leave/" + leaveA.data.leave.id + "/approve", f.tokens.hkHod, "tenant_b", "tenant_b-kl", {});
    assert.equal(leaveDecideB.status, 404);
    const otListB = await hostCall(parent, "GET", "/api/ot", f.tokens.hm, "tenant_b", "tenant_b-kl");
    assert.equal(otListB.data.otRequests.length, 0);
    const otDecideB = await hostCall(parent, "POST", "/api/ot/" + otA.data.ot.id + "/approve", f.tokens.hkHod, "tenant_b", "tenant_b-kl", { reason: "cross" });
    assert.equal(otDecideB.status, 404);
    const todayB = await hostCall(parent, "GET", "/api/attendance/today", f.tokens.hk, "tenant_b", "tenant_b-kl");
    assert.equal(todayB.data.ledger, null);
    const adjustB = await hostCall(parent, "PATCH", "/api/attendance/ledger/" + clockA.data.ledger.id, f.tokens.hkHod, "tenant_b", "tenant_b-kl", {
      clockInTime: "09:00",
      reason: "cross tenant",
    });
    assert.equal(adjustB.status, 404);

    const staffRow = await f.db.first("SELECT status, tenant_id FROM staff_requests WHERE id = ?", [staffId]);
    assert.equal(staffRow.status, "pending");
    assert.equal(staffRow.tenant_id, "tenant_a");
    const leaveRow = await f.db.first("SELECT status, tenant_id FROM leave_requests WHERE id = ?", [leaveA.data.leave.id]);
    assert.equal(leaveRow.status, "pending_hod");
    assert.equal(leaveRow.tenant_id, "tenant_a");
    f.sqlite.close();
  });

  await runTest(label + " OpsEventBus publishes versioned envelopes only after commit", async () => {
    const f = await fixture();
    await seedRoom(f.db, "601", "tenant_a");
    const sql = makeSql(f.db);
    const eventBus = createInMemoryEventBus();
    const parent = mountHost(sql, eventBus);

    const invalid = await hostCall(parent, "POST", "/api/staff-requests", f.tokens.hk, "tenant_a", "tenant_a-kl", {
      room_or_area: "Laundry",
      details: "",
      urgent: true,
    });
    assert.equal(invalid.status, 400);
    assert.equal(eventBus.published.length, 0);

    const created = await hostCall(parent, "POST", "/api/staff-requests", f.tokens.hk, "tenant_a", "tenant_a-kl", {
      room_or_area: "Laundry",
      details: "Need bags",
      urgent: true,
    });
    assert.equal(created.status, 201);
    const staffId = created.data.staffRequest.id;
    const staffRow = await f.db.first("SELECT * FROM staff_requests WHERE id = ?", [staffId]);
    assert.ok(staffRow);
    const createdEvent = eventBus.published.find((event) => event.topic === "staff_request.created");
    assert.ok(createdEvent);
    assertEnvelope(createdEvent, "staff_request.created", "tenant_a", "tenant_a-kl", "sk-hk");

    const decided = await hostCall(parent, "POST", "/api/staff-requests/" + staffId + "/decide", f.tokens.hkHod, "tenant_a", "tenant_a-kl", {
      decision: "approved",
      comment: "Collect after 3pm",
    });
    assert.equal(decided.status, 200);
    const decidedRow = await f.db.first("SELECT status, version FROM staff_requests WHERE id = ?", [staffId]);
    assert.equal(decidedRow.status, "approved");
    const decidedEvent = eventBus.published.find((event) => event.topic === "staff_request.decided");
    assert.ok(decidedEvent);
    assertEnvelope(decidedEvent, "staff_request.decided", "tenant_a", "tenant_a-kl", "sk-hk-hod");

    const assigned = await hostCall(parent, "POST", "/api/rooms/601/assign", f.tokens.hkHod, "tenant_a", "tenant_a-kl", {
      action: "assign",
      assigneeUid: "sk-hk",
    });
    assert.equal(assigned.status, 200);
    const taskId = assigned.data.task.id;
    const taskAfterAssign = await f.db.first("SELECT claimed_by FROM housekeeping_tasks WHERE id = ?", [taskId]);
    assert.equal(taskAfterAssign.claimed_by, "sk-hk");
    assertEnvelope(eventBus.published.find((event) => event.topic === "room.assigned"), "room.assigned", "tenant_a", "tenant_a-kl", "sk-hk-hod");

    const started = await hostCall(parent, "POST", "/api/rooms/601/assign", f.tokens.hkHod, "tenant_a", "tenant_a-kl", { action: "start" });
    assert.equal(started.status, 200);
    const taskAfterStart = await f.db.first("SELECT status FROM housekeeping_tasks WHERE id = ?", [taskId]);
    assert.equal(taskAfterStart.status, "in_progress");
    assertEnvelope(eventBus.published.find((event) => event.topic === "cleaning.started"), "cleaning.started", "tenant_a", "tenant_a-kl", "sk-hk-hod");

    const finished = await hostCall(parent, "POST", "/api/rooms/601/assign", f.tokens.hkHod, "tenant_a", "tenant_a-kl", { action: "complete" });
    assert.equal(finished.status, 200);
    const taskAfterFinish = await f.db.first("SELECT status FROM housekeeping_tasks WHERE id = ?", [taskId]);
    assert.equal(taskAfterFinish.status, "completed");
    assertEnvelope(eventBus.published.find((event) => event.topic === "cleaning.finished"), "cleaning.finished", "tenant_a", "tenant_a-kl", "sk-hk-hod");

    const pci = await hostCall(parent, "POST", "/api/pci", f.tokens.fo, "tenant_a", "tenant_a-kl", { room: "601" });
    assert.equal(pci.status, 201);
    const pciRow = await f.db.first("SELECT status FROM pci_requests WHERE id = ?", [pci.data.pci.id]);
    assert.equal(pciRow.status, "waiting");
    assertEnvelope(eventBus.published.find((event) => event.topic === "pci.requested"), "pci.requested", "tenant_a", "tenant_a-kl", "sk-fo");

    const pciDone = await hostCall(parent, "PATCH", "/api/pci/" + pci.data.pci.id, f.tokens.hk, "tenant_a", "tenant_a-kl", { action: "complete", outcome: "all_ok" });
    assert.equal(pciDone.status, 200);
    const pciAfter = await f.db.first("SELECT status FROM pci_requests WHERE id = ?", [pci.data.pci.id]);
    assert.equal(pciAfter.status, "completed");
    assertEnvelope(eventBus.published.find((event) => event.topic === "pci.completed"), "pci.completed", "tenant_a", "tenant_a-kl", "sk-hk");

    const ticket = await hostCall(parent, "POST", "/api/maintenance/tickets", f.tokens.mt, "tenant_a", "tenant_a-kl", {
      roomNumber: "601",
      title: "Broken lamp",
      description: "Desk lamp",
      priority: "normal",
    });
    assert.equal(ticket.status, 201);
    const resolved = await hostCall(parent, "POST", "/api/maintenance/tickets/" + ticket.data.ticket.id + "/resolve", f.tokens.mt, "tenant_a", "tenant_a-kl", {});
    assert.equal(resolved.status, 200);
    const ticketAfter = await f.db.first("SELECT status FROM maintenance_tickets WHERE id = ?", [ticket.data.ticket.id]);
    assert.equal(ticketAfter.status, "resolved");
    assertEnvelope(eventBus.published.find((event) => event.topic === "maintenance.done"), "maintenance.done", "tenant_a", "tenant_a-kl", "sk-mt");

    const guest = await hostCall(parent, "POST", "/api/guest-requests", f.tokens.fo, "tenant_a", "tenant_a-kl", {
      roomNumber: "601",
      category: "amenities",
      details: "Need soap",
      priority: "normal",
    });
    assert.equal(guest.status, 201);
    const guestRow = await f.db.first("SELECT status FROM guest_requests WHERE id = ?", [guest.data.guestRequest.id]);
    assert.equal(guestRow.status, "open");
    assertEnvelope(eventBus.published.find((event) => event.topic === "guest_request.created"), "guest_request.created", "tenant_a", "tenant_a-kl", "sk-fo");

    const guestDone = await hostCall(parent, "POST", "/api/guest-requests/" + guest.data.guestRequest.id + "/complete", f.tokens.fo, "tenant_a", "tenant_a-kl", {});
    assert.equal(guestDone.status, 200);
    const guestAfter = await f.db.first("SELECT status FROM guest_requests WHERE id = ?", [guest.data.guestRequest.id]);
    assert.equal(guestAfter.status, "completed");
    assertEnvelope(eventBus.published.find((event) => event.topic === "guest_request.completed"), "guest_request.completed", "tenant_a", "tenant_a-kl", "sk-fo");

    const shift = await hostCall(parent, "POST", "/api/shifts", f.tokens.hkHod, "tenant_a", "tenant_a-kl", {
      code: "MORN",
      name: "Morning",
      department: "Housekeeping",
      startTime: "08:00",
      endTime: "17:00",
    });
    assert.equal(shift.status, 201);
    const draft = await hostCall(parent, "POST", "/api/rosters/draft", f.tokens.hkHod, "tenant_a", "tenant_a-kl", {
      uid: "sk-hk",
      yearMonth: "2026-12",
      days: { "2026-12-20": { dayType: "W", shiftCode: "MORN" } },
    });
    assert.equal(draft.status, 200);
    const published = await hostCall(parent, "POST", "/api/rosters/publish", f.tokens.hkHod, "tenant_a", "tenant_a-kl", {
      uids: ["sk-hk"],
      yearMonth: "2026-12",
    });
    assert.equal(published.status, 200);
    const rosterRow = await f.db.first("SELECT status, tenant_id FROM rosters WHERE uid = ? AND year_month = ?", ["sk-hk", "2026-12"]);
    assert.equal(rosterRow.status, "published");
    assert.equal(rosterRow.tenant_id, "tenant_a");
    assertEnvelope(eventBus.published.find((event) => event.topic === "roster.confirmed"), "roster.confirmed", "tenant_a", "tenant_a-kl", "sk-hk-hod");
    f.sqlite.close();
  });

  await runTest(label + " subscriber failure is logged and leaves committed state intact", async () => {
    const f = await fixture();
    const sql = makeSql(f.db);
    const eventBus = createInMemoryEventBus();
    eventBus.subscribe("staff_request.created", async () => {
      throw new Error("subscriber boom");
    });
    const parent = mountHost(sql, eventBus);
    const errors = [];
    const original = console.error;
    console.error = (...args) => {
      errors.push(args.map(String).join(" "));
      original.apply(console, args);
    };
    try {
      const created = await hostCall(parent, "POST", "/api/staff-requests", f.tokens.hk, "tenant_a", "tenant_a-kl", {
        room_or_area: "Linen cage",
        details: "Need sheets",
        urgent: false,
      });
      assert.equal(created.status, 500);
      const row = await f.db.first("SELECT status, tenant_id, details FROM staff_requests WHERE details = ?", ["Need sheets"]);
      assert.ok(row);
      assert.equal(row.status, "pending");
      assert.equal(row.tenant_id, "tenant_a");
      assert.equal(eventBus.published.length, 1);
      assert.equal(errors.some((line) => line.includes("ops_app.unhandled_error") && line.includes("subscriber boom")), true);
      const listed = await hostCall(parent, "GET", "/api/staff-requests", f.tokens.hm, "tenant_a", "tenant_a-kl");
      assert.equal(listed.status, 200);
      assert.equal(listed.data.staffRequests.length, 1);
    } finally {
      console.error = original;
      f.sqlite.close();
    }
  });
}

await runContractSuite("sqlite-adapter", (db) => createSqlAdapterFromSqlDatabase(db));
await runContractSuite("portable-proxy-adapter", (db) => wrapPortableSqlAdapter(createSqlAdapterFromSqlDatabase(db), ["tenant_a", "tenant_b", "myciti"]));

await runTest("portable SqlAdapter proxy rejects interpolated tenant ids and mismatched parameters", async () => {
  const f = await fixture();
  const proxy = wrapPortableSqlAdapter(createSqlAdapterFromSqlDatabase(f.db), ["tenant_a"]);
  await assert.rejects(() => proxy.query("SELECT * FROM staff_requests WHERE tenant_id = 'tenant_a'"), /raw tenant id interpolation/);
  await assert.rejects(() => proxy.query("SELECT * FROM staff_requests WHERE tenant_id = ?", []), /parameter count mismatch/);
  const rows = await proxy.query("SELECT * FROM staff_requests WHERE tenant_id = ?", ["tenant_a"]);
  assert.equal(Array.isArray(rows), true);
  assert.equal(proxy.stats.calls >= 3, true);
  f.sqlite.close();
});

const failed = results.filter((r) => !r.pass);
console.log("skyshot-integration: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
process.exit(failed.length ? 1 : 0);
