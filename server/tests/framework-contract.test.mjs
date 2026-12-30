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
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60128881001"),
    hm: await tokenOf("+60128881002"),
    hkHod: await tokenOf("+60128881003"),
    hk: await tokenOf("+60128881004"),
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

const failed = results.filter((r) => !r.pass);
console.log("framework-contract: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
process.exit(failed.length ? 1 : 0);
