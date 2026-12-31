import assert from "node:assert/strict";
import { Hono } from "hono";
import { createUserProfile, loginWithMobile } from "../src/auth.ts";
import { createOpsApp } from "../src/app.ts";
import { requestContextFromSessionUser } from "../src/framework/context.ts";
import { createD1SqlAdapter, createSqlAdapterFromSqlDatabase } from "../src/framework/db.ts";
import { createInMemoryEventBus } from "../src/framework/event-bus.ts";
import { openMigratedSqlite } from "../src/local-server.ts";
import { handleRequest } from "../src/router.ts";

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
  const { db, sqlite } = openMigratedSqlite(":memory:");
  const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, canClaimOt: false, active: true, mustChangePassword: false, anywhere: true };
  const mk = (uid, role, department, extra = {}) =>
    createUserProfile(db, boot, { uid, staffCode: uid, name: extra.name || uid, mobile: extra.mobile, password: "Password!123", role, department, nickname: extra.nickname }, NOW);
  await mk("fw-su", "superuser", "", { mobile: "+60128881001", name: "Super User" });
  await mk("fw-hm", "hm", "Management", { mobile: "+60128881002", name: "Hotel Manager" });
  await mk("fw-hk-hod", "hod", "Housekeeping", { mobile: "+60128881003", name: "HK Manager" });
  await mk("fw-hk", "staff", "Housekeeping", { mobile: "+60128881004", name: "HK Staff", nickname: "Ayu" });
  await mk("fw-fo", "staff", "Front Office", { mobile: "+60128881005", name: "FO Staff" });
  await mk("fw-mt", "hod", "Maintenance", { mobile: "+60128881006", name: "MT Manager" });
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60128881001"),
    hm: await tokenOf("+60128881002"),
    hkHod: await tokenOf("+60128881003"),
    hk: await tokenOf("+60128881004"),
    fo: await tokenOf("+60128881005"),
    mt: await tokenOf("+60128881006"),
  };
  return { db, sqlite, tokens };
}

function opsCall(app, method, path, token, body) {
  return app.request("https://myoa.local" + path, {
    method,
    headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

await runTest("createOpsApp mounts as a Skyshot sub-app with a custom tenantId", async () => {
  const f = await fixture();
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  const eventBus = createInMemoryEventBus();
  const ops = createOpsApp({
    sql,
    db: f.db,
    eventBus,
    now: NOW,
    resolveContext: async ({ request, db }) => {
      const auth = request.headers.get("authorization") ?? "";
      const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
      const login = await handleRequest(db, new Request("https://myoa.local/api/auth/me", {
        headers: { authorization: "Bearer " + token },
      }), {}, NOW);
      if (login.status !== 200) return null;
      const body = await login.json();
      return requestContextFromSessionUser(body.user, { tenantId: "skyshot-tenant", propertyId: "skyshot-property" });
    },
  });
  const parent = new Hono();
  parent.route("/ops", ops);

  const health = await parent.request("https://skyshot.local/ops/api/health");
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.service, "myoa-server");

  const created = await parent.request("https://skyshot.local/ops/api/staff-requests", {
    method: "POST",
    headers: { authorization: "Bearer " + f.tokens.hk, "content-type": "application/json" },
    body: JSON.stringify({ room_or_area: "Sky store", details: "Need linen", urgent: false }),
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  const row = await f.db.first("SELECT * FROM staff_requests WHERE id = ?", [createdBody.staffRequest.id]);
  assert.equal(row.tenant_id, "skyshot-tenant");
  f.sqlite.close();
});

await runTest("tenant A cannot see or decide tenant B staff requests", async () => {
  const f = await fixture();
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  const makeApp = (tenantId) => createOpsApp({
    sql,
    db: f.db,
    eventBus: createInMemoryEventBus(),
    now: NOW,
    resolveContext: async ({ request, db }) => {
      const auth = request.headers.get("authorization") ?? "";
      const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
      const me = await handleRequest(db, new Request("https://myoa.local/api/auth/me", {
        headers: { authorization: "Bearer " + token },
      }), {}, NOW);
      if (me.status !== 200) return null;
      const body = await me.json();
      return requestContextFromSessionUser(body.user, { tenantId, propertyId: tenantId + "-kl" });
    },
  });
  const tenantA = makeApp("tenant-a");
  const tenantB = makeApp("tenant-b");

  const created = await opsCall(tenantA, "POST", "/api/staff-requests", f.tokens.hk, {
    room_or_area: "A pantry",
    details: "Soap",
    urgent: false,
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  const id = createdBody.staffRequest.id;

  const listB = await opsCall(tenantB, "GET", "/api/staff-requests", f.tokens.hm);
  assert.equal(listB.status, 200);
  const listBBody = await listB.json();
  assert.equal(listBBody.staffRequests.length, 0);

  const decideB = await opsCall(tenantB, "POST", "/api/staff-requests/" + id + "/decide", f.tokens.hkHod, {
    decision: "approved",
    comment: "cross tenant",
  });
  assert.equal(decideB.status, 404);

  const listA = await opsCall(tenantA, "GET", "/api/staff-requests", f.tokens.hm);
  const listABody = await listA.json();
  assert.equal(listABody.staffRequests.length, 1);
  assert.equal(listABody.staffRequests[0].id, id);
  const row = await f.db.first("SELECT status, tenant_id FROM staff_requests WHERE id = ?", [id]);
  assert.equal(row.status, "pending");
  assert.equal(row.tenant_id, "tenant-a");
  f.sqlite.close();
});

await runTest("OpsEventBus receives versioned staff_request events after DB commit", async () => {
  const f = await fixture();
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  const eventBus = createInMemoryEventBus();
  const app = createOpsApp({ sql, db: f.db, eventBus, now: NOW });

  const created = await opsCall(app, "POST", "/api/staff-requests", f.tokens.hk, {
    room_or_area: "Laundry",
    details: "Need bags",
    urgent: true,
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  const id = createdBody.staffRequest.id;
  const rowAfterCreate = await f.db.first("SELECT * FROM staff_requests WHERE id = ?", [id]);
  assert.ok(rowAfterCreate);
  assert.equal(eventBus.published.length, 1);
  const createdEvent = eventBus.published[0];
  assert.equal(createdEvent.topic, "staff_request.created");
  assert.equal(createdEvent.version, 1);
  assert.equal(createdEvent.tenantId, "myciti");
  assert.equal(createdEvent.propertyId, "myciti-kl");
  assert.equal(createdEvent.idempotencyKey, "staff_request.created:myciti:" + id);
  assert.equal(createdEvent.actorId, "fw-hk");
  assert.equal(createdEvent.occurredAt, NOW.toISOString());
  assert.equal(createdEvent.payload.requestId, id);
  assert.equal(createdEvent.payload.roomOrArea, "Laundry");
  assert.equal(createdEvent.payload.urgent, true);

  const decided = await opsCall(app, "POST", "/api/staff-requests/" + id + "/decide", f.tokens.hkHod, {
    decision: "approved",
    comment: "Collect after 3pm",
  });
  assert.equal(decided.status, 200);
  const rowAfterDecide = await f.db.first("SELECT * FROM staff_requests WHERE id = ?", [id]);
  assert.equal(rowAfterDecide.status, "approved");
  assert.equal(eventBus.published.length, 2);
  const decidedEvent = eventBus.published[1];
  assert.equal(decidedEvent.topic, "staff_request.decided");
  assert.equal(decidedEvent.version, 1);
  assert.equal(decidedEvent.tenantId, "myciti");
  assert.equal(decidedEvent.propertyId, "myciti-kl");
  assert.equal(decidedEvent.idempotencyKey, "staff_request.decided:myciti:" + id + ":" + rowAfterDecide.version);
  assert.equal(decidedEvent.actorId, "fw-hk-hod");
  assert.equal(decidedEvent.payload.decision, "approved");
  assert.equal(decidedEvent.payload.comment, "Collect after 3pm");
  f.sqlite.close();
});

await runTest("createD1SqlAdapter checks D1 error results", async () => {
  const failing = {
    prepare() {
      return {
        bind() {
          return {
            async all() { return { success: false, error: "boom", results: [] }; },
            async run() { return { success: false, error: "boom", meta: { changes: 0 } }; },
          };
        },
      };
    },
    async batch() { return [{ success: false, error: "boom", meta: { changes: 0 } }]; },
  };
  const sql = createD1SqlAdapter(failing);
  await assert.rejects(() => sql.query("SELECT 1"), /D1 query failed/);
  await assert.rejects(() => sql.queryOne("SELECT 1"), /D1 queryOne failed/);
  await assert.rejects(() => sql.execute("UPDATE t SET x = 1"), /D1 execute failed/);
  await assert.rejects(() => sql.batch([{ sql: "UPDATE t SET x = 1" }]), /D1 batch failed/);
});

await runTest("unported routes keep existing health CORS and login cookie behavior through createOpsApp", async () => {
  const f = await fixture();
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  const app = createOpsApp({ sql, db: f.db, now: NOW });
  const health = await app.request("https://myoa.local/api/health", {
    headers: { origin: "https://requests.mycitihotel.com" },
  });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("access-control-allow-origin"), "https://requests.mycitihotel.com");
  assert.equal(health.headers.get("access-control-allow-credentials"), "true");

  const login = await app.request("https://myoa.local/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://requests.mycitihotel.com" },
    body: JSON.stringify({ mobile: "+60128881004", password: "Password!123" }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie") || "";
  assert.match(cookie, /myoa_session=/);
  assert.match(cookie, /HttpOnly/);
  f.sqlite.close();
});

async function seedRoom(db, room, tenantId) {
  await db.run(
    "INSERT INTO rooms(room_number,tenant_id,floor,room_type,occupancy_status,cleanliness_status,inspection_status,block_status,maintenance_status,updated_at) VALUES(?,?,1,'Standard','vacant','dirty','pending','none','ok',?)",
    [room, tenantId, NOW.toISOString()],
  );
}

function tenantApp(f, tenantId, eventBus) {
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  return createOpsApp({
    sql,
    db: f.db,
    eventBus: eventBus ?? createInMemoryEventBus(),
    now: NOW,
    resolveContext: async ({ request, db }) => {
      const auth = request.headers.get("authorization") ?? "";
      const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
      const me = await handleRequest(db, new Request("https://myoa.local/api/auth/me", {
        headers: { authorization: "Bearer " + token },
      }), {}, NOW);
      if (me.status !== 200) return null;
      const body = await me.json();
      return requestContextFromSessionUser(body.user, { tenantId, propertyId: tenantId + "-kl" });
    },
  });
}

await runTest("ported HK linen maintenance PCI guest-request routes work under Skyshot /ops prefix", async () => {
  const f = await fixture();
  await seedRoom(f.db, "101", "skyshot-tenant");
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  const eventBus = createInMemoryEventBus();
  const ops = createOpsApp({
    sql,
    db: f.db,
    eventBus,
    now: NOW,
    resolveContext: async ({ request, db }) => {
      const auth = request.headers.get("authorization") ?? "";
      const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
      const me = await handleRequest(db, new Request("https://myoa.local/api/auth/me", {
        headers: { authorization: "Bearer " + token },
      }), {}, NOW);
      if (me.status !== 200) return null;
      const body = await me.json();
      return requestContextFromSessionUser(body.user, { tenantId: "skyshot-tenant", propertyId: "skyshot-property" });
    },
  });
  const parent = new Hono();
  parent.route("/ops", ops);

  const rooms = await parent.request("https://skyshot.local/ops/api/rooms", {
    headers: { authorization: "Bearer " + f.tokens.hkHod },
  });
  assert.equal(rooms.status, 200);
  const roomsBody = await rooms.json();
  assert.equal(roomsBody.rooms.length, 1);
  assert.equal(roomsBody.rooms[0].room_number, "101");
  assert.equal(roomsBody.rooms[0].tenant_id, undefined);

  const assigned = await parent.request("https://skyshot.local/ops/api/rooms/101/assign", {
    method: "POST",
    headers: { authorization: "Bearer " + f.tokens.hkHod, "content-type": "application/json" },
    body: JSON.stringify({ action: "assign", assigneeUid: "fw-hk" }),
  });
  assert.equal(assigned.status, 200);

  const linen = await parent.request("https://skyshot.local/ops/api/linen/batches", {
    method: "POST",
    headers: { authorization: "Bearer " + f.tokens.hkHod, "content-type": "application/json" },
    body: JSON.stringify({ vendorName: "Sky Linen", manifestNo: "SKY-1", sentDate: "2026-12-20", sentItems: { "B.towel": 4 } }),
  });
  assert.equal(linen.status, 201);

  const pci = await parent.request("https://skyshot.local/ops/api/pci", {
    method: "POST",
    headers: { authorization: "Bearer " + f.tokens.fo, "content-type": "application/json" },
    body: JSON.stringify({ room: "101" }),
  });
  assert.equal(pci.status, 201);

  const guest = await parent.request("https://skyshot.local/ops/api/guest-requests", {
    method: "POST",
    headers: { authorization: "Bearer " + f.tokens.fo, "content-type": "application/json" },
    body: JSON.stringify({ roomNumber: "101", category: "towels", details: "Need two extra towels", priority: "normal" }),
  });
  assert.equal(guest.status, 201);

  const ticket = await parent.request("https://skyshot.local/ops/api/maintenance/tickets", {
    method: "POST",
    headers: { authorization: "Bearer " + f.tokens.mt, "content-type": "application/json" },
    body: JSON.stringify({ roomNumber: "101", title: "Leaking tap", description: "Bathroom", priority: "high" }),
  });
  assert.equal(ticket.status, 201);

  const task = await f.db.first("SELECT tenant_id FROM housekeeping_tasks WHERE room_number = ?", ["101"]);
  assert.equal(task.tenant_id, "skyshot-tenant");
  f.sqlite.close();
});

await runTest("tenant A cannot read or mutate tenant B housekeeping tasks, maintenance tickets, or PCI requests", async () => {
  const f = await fixture();
  await seedRoom(f.db, "201", "tenant-a");
  await seedRoom(f.db, "202", "tenant-b");
  const tenantA = tenantApp(f, "tenant-a");
  const tenantB = tenantApp(f, "tenant-b");

  const assigned = await opsCall(tenantA, "POST", "/api/rooms/201/assign", f.tokens.hkHod, { action: "assign", assigneeUid: "fw-hk" });
  assert.equal(assigned.status, 200);
  const assignedBody = await assigned.json();
  const taskId = assignedBody.task.id;

  const pci = await opsCall(tenantA, "POST", "/api/pci", f.tokens.fo, { room: "201" });
  assert.equal(pci.status, 201);
  const pciBody = await pci.json();

  const ticket = await opsCall(tenantA, "POST", "/api/maintenance/tickets", f.tokens.mt, {
    roomNumber: "201",
    title: "AC fault",
    description: "No cooling",
    priority: "urgent",
  });
  assert.equal(ticket.status, 201);
  const ticketBody = await ticket.json();

  const roomsB = await opsCall(tenantB, "GET", "/api/rooms", f.tokens.hkHod);
  const roomsBBody = await roomsB.json();
  assert.equal(roomsBBody.rooms.some((r) => r.room_number === "201"), false);
  assert.equal(roomsBBody.rooms.some((r) => r.room_number === "202"), true);

  const claimB = await opsCall(tenantB, "POST", "/api/housekeeping/tasks/" + taskId + "/claim", f.tokens.hk);
  assert.equal(claimB.status, 404);

  const pciListB = await opsCall(tenantB, "GET", "/api/pci", f.tokens.hkHod);
  const pciListBBody = await pciListB.json();
  assert.equal(pciListBBody.active.length, 0);

  const pciPatchB = await opsCall(tenantB, "PATCH", "/api/pci/" + pciBody.pci.id, f.tokens.hk, { action: "start" });
  assert.equal(pciPatchB.status, 404);

  const ticketsB = await opsCall(tenantB, "GET", "/api/maintenance/tickets", f.tokens.mt);
  const ticketsBBody = await ticketsB.json();
  assert.equal(ticketsBBody.tickets.length, 0);

  const resolveB = await opsCall(tenantB, "POST", "/api/maintenance/tickets/" + ticketBody.ticket.id + "/resolve", f.tokens.mt);
  assert.equal(resolveB.status, 404);

  const taskRow = await f.db.first("SELECT claimed_by, tenant_id FROM housekeeping_tasks WHERE id = ?", [taskId]);
  assert.equal(taskRow.tenant_id, "tenant-a");
  assert.equal(taskRow.claimed_by, "fw-hk");
  f.sqlite.close();
});

await runTest("OpsEventBus receives versioned HK PCI maintenance and guest-request events after DB commit", async () => {
  const f = await fixture();
  await seedRoom(f.db, "301", "myciti");
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  const eventBus = createInMemoryEventBus();
  const app = createOpsApp({ sql, db: f.db, eventBus, now: NOW });

  const assigned = await opsCall(app, "POST", "/api/rooms/301/assign", f.tokens.hkHod, { action: "assign", assigneeUid: "fw-hk" });
  assert.equal(assigned.status, 200);
  const assignedBody = await assigned.json();
  const taskId = assignedBody.task.id;
  const assignedEvent = eventBus.published.find((e) => e.topic === "room.assigned");
  assert.ok(assignedEvent);
  assert.equal(assignedEvent.version, 1);
  assert.equal(assignedEvent.tenantId, "myciti");
  assert.equal(assignedEvent.propertyId, "myciti-kl");
  assert.match(assignedEvent.idempotencyKey, /^room\.assigned:myciti:/);
  const taskAfterAssign = await f.db.first("SELECT status, claimed_by FROM housekeeping_tasks WHERE id = ?", [taskId]);
  assert.equal(taskAfterAssign.claimed_by, "fw-hk");

  const started = await opsCall(app, "POST", "/api/rooms/301/assign", f.tokens.hkHod, { action: "start" });
  assert.equal(started.status, 200);
  const startedEvent = eventBus.published.find((e) => e.topic === "cleaning.started");
  assert.ok(startedEvent);
  assert.equal(startedEvent.version, 1);
  assert.match(startedEvent.idempotencyKey, /^cleaning\.started:myciti:/);
  const taskAfterStart = await f.db.first("SELECT status FROM housekeeping_tasks WHERE id = ?", [taskId]);
  assert.equal(taskAfterStart.status, "in_progress");

  const finished = await opsCall(app, "POST", "/api/rooms/301/assign", f.tokens.hkHod, { action: "complete" });
  assert.equal(finished.status, 200);
  const finishedEvent = eventBus.published.find((e) => e.topic === "cleaning.finished");
  assert.ok(finishedEvent);
  assert.equal(finishedEvent.version, 1);
  assert.match(finishedEvent.idempotencyKey, /^cleaning\.finished:myciti:/);
  const taskAfterFinish = await f.db.first("SELECT status FROM housekeeping_tasks WHERE id = ?", [taskId]);
  assert.equal(taskAfterFinish.status, "completed");

  const pci = await opsCall(app, "POST", "/api/pci", f.tokens.fo, { room: "301" });
  assert.equal(pci.status, 201);
  const pciBody = await pci.json();
  const pciRequested = eventBus.published.find((e) => e.topic === "pci.requested");
  assert.ok(pciRequested);
  assert.equal(pciRequested.idempotencyKey, "pci.requested:myciti:" + pciBody.pci.id);
  const pciRow = await f.db.first("SELECT status FROM pci_requests WHERE id = ?", [pciBody.pci.id]);
  assert.equal(pciRow.status, "waiting");

  const pciDone = await opsCall(app, "PATCH", "/api/pci/" + pciBody.pci.id, f.tokens.hk, { action: "complete", outcome: "all_ok" });
  assert.equal(pciDone.status, 200);
  const pciCompleted = eventBus.published.find((e) => e.topic === "pci.completed");
  assert.ok(pciCompleted);
  assert.equal(pciCompleted.idempotencyKey, "pci.completed:myciti:" + pciBody.pci.id);
  const pciAfter = await f.db.first("SELECT status FROM pci_requests WHERE id = ?", [pciBody.pci.id]);
  assert.equal(pciAfter.status, "completed");

  const ticket = await opsCall(app, "POST", "/api/maintenance/tickets", f.tokens.mt, {
    roomNumber: "301",
    title: "Broken lamp",
    description: "Desk lamp",
    priority: "normal",
  });
  assert.equal(ticket.status, 201);
  const ticketBody = await ticket.json();
  const resolved = await opsCall(app, "POST", "/api/maintenance/tickets/" + ticketBody.ticket.id + "/resolve", f.tokens.mt);
  assert.equal(resolved.status, 200);
  const maintDone = eventBus.published.find((e) => e.topic === "maintenance.done");
  assert.ok(maintDone);
  assert.match(maintDone.idempotencyKey, /^maintenance\.done:myciti:/);
  const ticketAfter = await f.db.first("SELECT status FROM maintenance_tickets WHERE id = ?", [ticketBody.ticket.id]);
  assert.equal(ticketAfter.status, "resolved");

  const guest = await opsCall(app, "POST", "/api/guest-requests", f.tokens.fo, {
    roomNumber: "301",
    category: "amenities",
    details: "Need soap",
    priority: "normal",
  });
  assert.equal(guest.status, 201);
  const guestBody = await guest.json();
  const guestCreated = eventBus.published.find((e) => e.topic === "guest_request.created" && e.payload.requestId === guestBody.guestRequest.id);
  assert.ok(guestCreated);
  assert.equal(guestCreated.idempotencyKey, "guest_request.created:myciti:" + guestBody.guestRequest.id);
  const guestRow = await f.db.first("SELECT status FROM guest_requests WHERE id = ?", [guestBody.guestRequest.id]);
  assert.equal(guestRow.status, "open");

  const guestDone = await opsCall(app, "POST", "/api/guest-requests/" + guestBody.guestRequest.id + "/complete", f.tokens.fo);
  assert.equal(guestDone.status, 200);
  const guestCompleted = eventBus.published.find((e) => e.topic === "guest_request.completed");
  assert.ok(guestCompleted);
  assert.match(guestCompleted.idempotencyKey, /^guest_request\.completed:myciti:/);
  const guestAfter = await f.db.first("SELECT status FROM guest_requests WHERE id = ?", [guestBody.guestRequest.id]);
  assert.equal(guestAfter.status, "completed");
  f.sqlite.close();
});

await runTest("ported attendance roster leave OT routes work under Skyshot /ops prefix", async () => {
  const f = await fixture();
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  const eventBus = createInMemoryEventBus();
  const ops = createOpsApp({
    sql,
    db: f.db,
    eventBus,
    now: NOW,
    resolveContext: async ({ request, db }) => {
      const auth = request.headers.get("authorization") ?? "";
      const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
      const me = await handleRequest(db, new Request("https://myoa.local/api/auth/me", {
        headers: { authorization: "Bearer " + token },
      }), {}, NOW);
      if (me.status !== 200) return null;
      const body = await me.json();
      return requestContextFromSessionUser(body.user, { tenantId: "skyshot-tenant", propertyId: "skyshot-property" });
    },
  });
  const parent = new Hono();
  parent.route("/ops", ops);

  const shift = await parent.request("https://skyshot.local/ops/api/shifts", {
    method: "POST",
    headers: { authorization: "Bearer " + f.tokens.hkHod, "content-type": "application/json" },
    body: JSON.stringify({ code: "MORN", name: "Morning", department: "Housekeeping", startTime: "08:00", endTime: "17:00", breakMinutes: 60 }),
  });
  assert.equal(shift.status, 201);

  const draft = await parent.request("https://skyshot.local/ops/api/rosters/draft", {
    method: "POST",
    headers: { authorization: "Bearer " + f.tokens.hkHod, "content-type": "application/json" },
    body: JSON.stringify({ uid: "fw-hk", yearMonth: "2026-12", days: { "2026-12-20": { dayType: "W", shiftCode: "MORN" } } }),
  });
  assert.equal(draft.status, 200);
  const draftBody = await draft.json();
  assert.equal(draftBody.roster.uid, "fw-hk");
  assert.equal(draftBody.roster.tenant_id, undefined);

  const published = await parent.request("https://skyshot.local/ops/api/rosters/publish", {
    method: "POST",
    headers: { authorization: "Bearer " + f.tokens.hkHod, "content-type": "application/json" },
    body: JSON.stringify({ uids: ["fw-hk"], yearMonth: "2026-12" }),
  });
  assert.equal(published.status, 200);

  const leave = await parent.request("https://skyshot.local/ops/api/leave", {
    method: "POST",
    headers: { authorization: "Bearer " + f.tokens.hk, "content-type": "application/json" },
    body: JSON.stringify({ leaveType: "AL", startDate: "2026-12-28", endDate: "2026-12-28", days: 1, reason: "Family" }),
  });
  assert.equal(leave.status, 201);
  const leaveBody = await leave.json();
  assert.equal(leaveBody.leave.tenant_id, undefined);

  const ot = await parent.request("https://skyshot.local/ops/api/ot", {
    method: "POST",
    headers: { authorization: "Bearer " + f.tokens.hk, "content-type": "application/json" },
    body: JSON.stringify({ workDate: "2026-12-21", startTime: "18:00", endTime: "20:00", reason: "Late rooms" }),
  });
  assert.equal(ot.status, 201);

  const today = await parent.request("https://skyshot.local/ops/api/attendance/today", {
    headers: { authorization: "Bearer " + f.tokens.hk },
  });
  assert.equal(today.status, 200);

  const rosterRow = await f.db.first("SELECT tenant_id FROM rosters WHERE uid = ? AND year_month = ?", ["fw-hk", "2026-12"]);
  assert.equal(rosterRow.tenant_id, "skyshot-tenant");
  const leaveRow = await f.db.first("SELECT tenant_id FROM leave_requests WHERE id = ?", [leaveBody.leave.id]);
  assert.equal(leaveRow.tenant_id, "skyshot-tenant");
  f.sqlite.close();
});

await runTest("tenant A cannot read or mutate tenant B attendance, rosters, leave requests, or OT requests", async () => {
  const f = await fixture();
  const tenantA = tenantApp(f, "tenant-a");
  const tenantB = tenantApp(f, "tenant-b");

  const shiftA = await opsCall(tenantA, "POST", "/api/shifts", f.tokens.hkHod, {
    code: "MORN", name: "Morning", department: "Housekeeping", startTime: "08:00", endTime: "17:00",
  });
  assert.equal(shiftA.status, 201);

  const draftA = await opsCall(tenantA, "POST", "/api/rosters/draft", f.tokens.hkHod, {
    uid: "fw-hk", yearMonth: "2026-12", days: { "2026-12-20": { dayType: "W", shiftCode: "MORN" } },
  });
  assert.equal(draftA.status, 200);

  const leaveA = await opsCall(tenantA, "POST", "/api/leave", f.tokens.hk, {
    leaveType: "AL", startDate: "2026-12-28", endDate: "2026-12-28", days: 1, reason: "A leave",
  });
  assert.equal(leaveA.status, 201);
  const leaveABody = await leaveA.json();

  const otA = await opsCall(tenantA, "POST", "/api/ot", f.tokens.hk, {
    workDate: "2026-12-21", startTime: "18:00", endTime: "20:00", reason: "A OT",
  });
  assert.equal(otA.status, 201);
  const otABody = await otA.json();

  const clockA = await opsCall(tenantA, "POST", "/api/attendance/clock", f.tokens.hk, {
    action: "in", geo: { lat: 3.151217, lng: 101.696186, accuracyM: 10 },
  });
  assert.equal(clockA.status, 200);
  const clockABody = await clockA.json();

  const rostersB = await opsCall(tenantB, "GET", "/api/rosters?yearMonth=2026-12", f.tokens.hkHod);
  const rostersBBody = await rostersB.json();
  assert.equal(rostersBBody.rosters.length, 0);

  const leaveListB = await opsCall(tenantB, "GET", "/api/leave", f.tokens.hm);
  const leaveListBBody = await leaveListB.json();
  assert.equal(leaveListBBody.leaves.length, 0);

  const leaveDecideB = await opsCall(tenantB, "POST", "/api/leave/" + leaveABody.leave.id + "/approve", f.tokens.hkHod);
  assert.equal(leaveDecideB.status, 404);

  const otListB = await opsCall(tenantB, "GET", "/api/ot", f.tokens.hm);
  const otListBBody = await otListB.json();
  assert.equal(otListBBody.otRequests.length, 0);

  const otDecideB = await opsCall(tenantB, "POST", "/api/ot/" + otABody.ot.id + "/approve", f.tokens.hkHod, { reason: "cross" });
  assert.equal(otDecideB.status, 404);

  const todayB = await opsCall(tenantB, "GET", "/api/attendance/today", f.tokens.hk);
  const todayBBody = await todayB.json();
  assert.equal(todayBBody.ledger, null);

  const adjustB = await opsCall(tenantB, "PATCH", "/api/attendance/ledger/" + clockABody.ledger.id, f.tokens.hkHod, {
    clockInTime: "09:00", reason: "cross tenant",
  });
  assert.equal(adjustB.status, 404);

  const leaveRow = await f.db.first("SELECT status, tenant_id FROM leave_requests WHERE id = ?", [leaveABody.leave.id]);
  assert.equal(leaveRow.status, "pending_hod");
  assert.equal(leaveRow.tenant_id, "tenant-a");
  const otRow = await f.db.first("SELECT status, tenant_id FROM ot_requests WHERE id = ?", [otABody.ot.id]);
  assert.equal(otRow.tenant_id, "tenant-a");
  f.sqlite.close();
});

await runTest("OpsEventBus receives versioned roster.confirmed after DB commit", async () => {
  const f = await fixture();
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  const eventBus = createInMemoryEventBus();
  const app = createOpsApp({ sql, db: f.db, eventBus, now: NOW });

  const shift = await opsCall(app, "POST", "/api/shifts", f.tokens.hkHod, {
    code: "MORN", name: "Morning", department: "Housekeeping", startTime: "08:00", endTime: "17:00",
  });
  assert.equal(shift.status, 201);

  const draft = await opsCall(app, "POST", "/api/rosters/draft", f.tokens.hkHod, {
    uid: "fw-hk", yearMonth: "2026-12", days: { "2026-12-20": { dayType: "W", shiftCode: "MORN" } },
  });
  assert.equal(draft.status, 200);

  const published = await opsCall(app, "POST", "/api/rosters/publish", f.tokens.hkHod, {
    uids: ["fw-hk"], yearMonth: "2026-12",
  });
  assert.equal(published.status, 200);
  const publishedBody = await published.json();
  assert.equal(publishedBody.publishedCount, 1);

  const row = await f.db.first("SELECT status, version, tenant_id FROM rosters WHERE uid = ? AND year_month = ?", ["fw-hk", "2026-12"]);
  assert.equal(row.status, "published");
  assert.equal(row.tenant_id, "myciti");

  const confirmed = eventBus.published.find((e) => e.topic === "roster.confirmed");
  assert.ok(confirmed);
  assert.equal(confirmed.version, 1);
  assert.equal(confirmed.tenantId, "myciti");
  assert.equal(confirmed.propertyId, "myciti-kl");
  assert.equal(confirmed.idempotencyKey, "roster.confirmed:myciti:2026-12:fw-hk:" + row.version);
  assert.equal(confirmed.actorId, "fw-hk-hod");
  assert.equal(confirmed.occurredAt, NOW.toISOString());
  assert.equal(confirmed.payload.yearMonth, "2026-12");
  assert.deepEqual(confirmed.payload.uids, ["fw-hk"]);
  assert.equal(confirmed.payload.publishedCount, 1);
  assert.equal(confirmed.payload.publishedBy, "fw-hk-hod");
  f.sqlite.close();
});

const failed = results.filter((r) => !r.pass);
console.log("framework-contract: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
process.exit(failed.length ? 1 : 0);
