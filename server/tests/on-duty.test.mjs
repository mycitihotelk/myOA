import assert from "node:assert/strict";
import { Hono } from "hono";
import { createUserProfile, loginWithMobile } from "../src/auth.ts";
import { createOpsApp } from "../src/app.ts";
import { requestContextFromSessionUser } from "../src/framework/context.ts";
import { createSqlAdapterFromSqlDatabase } from "../src/framework/db.ts";
import { createInMemoryEventBus } from "../src/framework/event-bus.ts";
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

function placeholderCount(sql) {
  return (String(sql).match(/\?/g) || []).length;
}

function wrapPortableSqlAdapter(inner, tenantIds) {
  const check = (sql, params) => {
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
  };
  return {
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
  await mk("od-su", "superuser", "", { mobile: "+60128883001", name: "Super User" });
  await mk("od-admin", "admin", "Management", { mobile: "+60128883002", name: "Admin User" });
  await mk("od-hm", "hm", "Management", { mobile: "+60128883003", name: "Hotel Manager" });
  await mk("od-hk-hod", "hod", "Housekeeping", { mobile: "+60128883004", name: "HK Manager" });
  await mk("od-day", "staff", "Housekeeping", { mobile: "+60128883005", name: "Day Staff", nickname: "Ayu" });
  await mk("od-night", "staff", "Housekeeping", { mobile: "+60128883006", name: "Night Staff", nickname: "Mei" });
  await mk("od-eve", "staff", "Front Office", { mobile: "+60128883007", name: "Evening Staff", nickname: "Raj" });
  await mk("od-ot", "staff", "Housekeeping", { mobile: "+60128883008", name: "OT Staff", nickname: "Siti" });
  await mk("od-fo", "staff", "Front Office", { mobile: "+60128883009", name: "FO Staff" });
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60128883001"),
    admin: await tokenOf("+60128883002"),
    hm: await tokenOf("+60128883003"),
    hod: await tokenOf("+60128883004"),
    day: await tokenOf("+60128883005"),
    fo: await tokenOf("+60128883009"),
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

async function seedDutyWorld(app, tokens) {
  const shifts = [
    { code: "MORN", name: "Morning", department: "Housekeeping", startTime: "08:00", endTime: "17:00", breakMinutes: 60 },
    { code: "NIGHT", name: "Night", department: "Housekeeping", startTime: "22:00", endTime: "07:00", breakMinutes: 60, overnight: true },
    { code: "EVE", name: "Evening", department: "Front Office", startTime: "15:00", endTime: "23:00", breakMinutes: 60 },
  ];
  for (const shift of shifts) {
    const created = await opsCall(app, "POST", "/api/shifts", tokens.hm, shift);
    assert.equal(created.status, 201, "shift " + shift.code + " " + (await created.clone().text()));
  }
  const drafts = [
    { uid: "od-day", days: { "2026-12-20": { dayType: "W", shiftCode: "MORN" }, "2026-12-19": { dayType: "R" } } },
    { uid: "od-night", days: { "2026-12-19": { dayType: "W", shiftCode: "NIGHT" }, "2026-12-20": { dayType: "R" } } },
    { uid: "od-eve", days: { "2026-12-20": { dayType: "W", shiftCode: "EVE" }, "2026-12-19": { dayType: "R" } } },
    { uid: "od-ot", days: { "2026-12-20": { dayType: "R" }, "2026-12-19": { dayType: "R" } } },
  ];
  for (const draft of drafts) {
    const saved = await opsCall(app, "POST", "/api/rosters/draft", tokens.hm, { uid: draft.uid, yearMonth: "2026-12", days: draft.days });
    assert.equal(saved.status, 200, "draft " + draft.uid + " " + (await saved.clone().text()));
  }
  const published = await opsCall(app, "POST", "/api/rosters/publish", tokens.hm, { uids: drafts.map((d) => d.uid), yearMonth: "2026-12" });
  assert.equal(published.status, 200, await published.clone().text());
  const ot = await opsCall(app, "POST", "/api/ot", tokens.hm, {
    targetUid: "od-ot",
    workDate: "2026-12-20",
    startTime: "18:00",
    endTime: "21:00",
    reason: "Evening cover",
  });
  assert.equal(ot.status, 201, await ot.clone().text());
  const otBody = await ot.json();
  assert.equal(otBody.ot.status, "approved");
}

function ids(snapshot) {
  return (snapshot.staff || []).map((person) => person.userId).sort();
}

await runTest("non-manager staff receive HTTP 403; HOD/HM/Admin/Superuser receive HTTP 200", async () => {
  const f = await fixture();
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  const app = createOpsApp({ sql, db: f.db, now: NOW });
  const staffDenied = await opsCall(app, "GET", "/api/on-duty", f.tokens.day);
  assert.equal(staffDenied.status, 403);
  const foDenied = await opsCall(app, "GET", "/api/on-duty", f.tokens.fo);
  assert.equal(foDenied.status, 403);
  for (const token of [f.tokens.hod, f.tokens.hm, f.tokens.admin, f.tokens.su]) {
    const ok = await opsCall(app, "GET", "/api/on-duty", token);
    assert.equal(ok.status, 200, await ok.clone().text());
  }
  const unauth = await opsCall(app, "GET", "/api/on-duty", null);
  assert.equal(unauth.status, 401);
  f.sqlite.close();
});

await runTest("returns daytime shift, overnight shift across midnight, and approved OT at the requested MYT time", async () => {
  const f = await fixture();
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  const app = createOpsApp({ sql, db: f.db, now: NOW });
  await seedDutyWorld(app, f.tokens);

  const morning = await opsCall(app, "GET", "/api/on-duty?at=" + encodeURIComponent("2026-12-20T02:00:00.000Z"), f.tokens.hm);
  assert.equal(morning.status, 200);
  const morningBody = await morning.json();
  assert.equal(morningBody.atMytTime, "10:00");
  assert.deepEqual(ids(morningBody), ["od-day"]);
  const day = morningBody.staff.find((person) => person.userId === "od-day");
  assert.equal(day.displayName, "Ayu");
  assert.equal(day.department, "Housekeeping");
  assert.equal(day.type, "shift");
  assert.equal(day.shiftCode, "MORN");
  assert.equal(day.shiftWindow, "08:00–17:00");
  assert.equal(day.clockStatus, "scheduled");

  const overnight = await opsCall(app, "GET", "/api/on-duty?at=" + encodeURIComponent("2026-12-19T18:00:00.000Z"), f.tokens.hod);
  assert.equal(overnight.status, 200);
  const overnightBody = await overnight.json();
  assert.equal(overnightBody.atMytTime, "02:00");
  assert.equal(overnightBody.atMytDate, "2026-12-20");
  assert.deepEqual(ids(overnightBody), ["od-night"]);
  const night = overnightBody.staff[0];
  assert.equal(night.displayName, "Mei");
  assert.equal(night.shiftCode, "NIGHT");
  assert.equal(night.shiftWindow, "22:00–07:00");

  const otAt = await opsCall(app, "GET", "/api/on-duty?at=" + encodeURIComponent("2026-12-20T11:00:00.000Z"), f.tokens.su);
  assert.equal(otAt.status, 200);
  const otBody = await otAt.json();
  assert.equal(otBody.atMytTime, "19:00");
  assert.ok(ids(otBody).includes("od-ot"));
  assert.ok(ids(otBody).includes("od-eve"));
  const otPerson = otBody.staff.find((person) => person.userId === "od-ot");
  assert.equal(otPerson.displayName, "Siti");
  assert.equal(otPerson.type, "ot");
  assert.equal(otPerson.otWindow, "18:00–21:00");
  assert.equal(otPerson.clockStatus, "on_ot");
  assert.ok(otBody.totalOnOt >= 1);
  assert.ok(otBody.departments.some((dept) => dept.department === "Housekeeping" && dept.otCount >= 1));
  f.sqlite.close();
});

await runTest("stepping +8h switches daytime crew to evening crew plus OT and fills cameOnDuty / wentOffDuty", async () => {
  const f = await fixture();
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  const app = createOpsApp({ sql, db: f.db, now: NOW });
  await seedDutyWorld(app, f.tokens);
  const at = "2026-12-20T10:00:00.000Z";
  const compareAt = "2026-12-20T02:00:00.000Z";
  const stepped = await opsCall(app, "GET", "/api/on-duty?at=" + encodeURIComponent(at) + "&compareAt=" + encodeURIComponent(compareAt), f.tokens.hm);
  assert.equal(stepped.status, 200);
  const body = await stepped.json();
  assert.equal(body.atMytTime, "18:00");
  assert.deepEqual(ids(body), ["od-eve", "od-ot"]);
  assert.equal(body.staff.find((person) => person.userId === "od-day"), undefined);
  const came = body.cameOnDuty.map((person) => person.userId).sort();
  const went = body.wentOffDuty.map((person) => person.userId).sort();
  assert.deepEqual(came, ["od-eve", "od-ot"]);
  assert.deepEqual(went, ["od-day"]);
  f.sqlite.close();
});

await runTest("live now includes unscheduled clocked-in staff and tags clock status", async () => {
  const f = await fixture();
  const sql = createSqlAdapterFromSqlDatabase(f.db);
  const app = createOpsApp({ sql, db: f.db, now: NOW });
  await seedDutyWorld(app, f.tokens);
  const inserted = await f.db.run(
    `INSERT INTO attendance_daily_ledger (
      id, tenant_id, uid, work_date, day_type, shift_code, shift_start, shift_end, break_minutes,
      clock_in_at, clock_in_time, clock_in_flags, clock_out_flags, created_at, updated_at
    ) VALUES (?, 'myciti', ?, '2026-12-20', 'R', NULL, NULL, NULL, 60, ?, '10:00', '[]', '[]', ?, ?)`,
    ["led-od-fo", "od-fo", NOW.toISOString(), NOW.toISOString(), NOW.toISOString()],
  );
  if (!inserted || inserted.changes !== 1) throw new Error("failed to insert live ledger");
  const live = await opsCall(app, "GET", "/api/on-duty", f.tokens.hm);
  assert.equal(live.status, 200);
  const body = await live.json();
  assert.equal(body.live, true);
  const fo = body.staff.find((person) => person.userId === "od-fo");
  assert.ok(fo, "unscheduled clocked-in staff missing");
  assert.equal(fo.isClockedIn, true);
  assert.equal(fo.clockStatus, "clocked_in");
  f.sqlite.close();
});

await runTest("Skyshot /ops mount isolates tenants and uses portable SqlAdapter queries", async () => {
  const f = await fixture();
  const inner = createSqlAdapterFromSqlDatabase(f.db);
  const sql = wrapPortableSqlAdapter(inner, ["tenant_a", "tenant_b"]);
  const eventBus = createInMemoryEventBus();
  const resolveSkyshotContext = async ({ request, db }) => {
    const tenantId = String(request.headers.get("x-tenant-id") || "").trim();
    const propertyId = String(request.headers.get("x-property-id") || "").trim();
    if (!tenantId || !propertyId) {
      console.error("on_duty_test.missing_tenant_header");
      return null;
    }
    const auth = request.headers.get("authorization") ?? "";
    const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
    if (!token) {
      console.error("on_duty_test.missing_auth");
      return null;
    }
    const me = await handleRequest(db, new Request("https://myoa.local/api/auth/me", {
      headers: { authorization: "Bearer " + token },
    }), {}, NOW);
    if (me.status !== 200) {
      console.error("on_duty_test.auth_rejected", me.status);
      return null;
    }
    const body = await me.json();
    return requestContextFromSessionUser(body.user, { tenantId, propertyId });
  };
  const ops = createOpsApp({ sql, db: f.db, eventBus, now: NOW, resolveContext: resolveSkyshotContext });
  const parent = new Hono();
  parent.route("/ops", ops);

  const hostCall = async (method, path, token, tenantId, body) => {
    const headers = { "x-tenant-id": tenantId, "x-property-id": tenantId + "-kl" };
    if (token) headers.authorization = "Bearer " + token;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await parent.request("https://skyshot.local/ops" + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    return { status: response.status, data };
  };

  const shiftA = await hostCall("POST", "/api/shifts", f.tokens.hm, "tenant_a", {
    code: "MORN", name: "Morning", department: "Housekeeping", startTime: "08:00", endTime: "17:00", breakMinutes: 60,
  });
  assert.equal(shiftA.status, 201);
  const draftA = await hostCall("POST", "/api/rosters/draft", f.tokens.hm, "tenant_a", {
    uid: "od-day", yearMonth: "2026-12", days: { "2026-12-20": { dayType: "W", shiftCode: "MORN" } },
  });
  assert.equal(draftA.status, 200);
  const pubA = await hostCall("POST", "/api/rosters/publish", f.tokens.hm, "tenant_a", { uids: ["od-day"], yearMonth: "2026-12" });
  assert.equal(pubA.status, 200);

  const staffDenied = await hostCall("GET", "/api/on-duty", f.tokens.day, "tenant_a");
  assert.equal(staffDenied.status, 403);
  const hodOk = await hostCall("GET", "/api/on-duty?at=" + encodeURIComponent("2026-12-20T02:00:00.000Z"), f.tokens.hod, "tenant_a");
  assert.equal(hodOk.status, 200);
  assert.deepEqual((hodOk.data.staff || []).map((person) => person.userId), ["od-day"]);

  const tenantB = await hostCall("GET", "/api/on-duty?at=" + encodeURIComponent("2026-12-20T02:00:00.000Z"), f.tokens.hm, "tenant_b");
  assert.equal(tenantB.status, 200);
  assert.equal((tenantB.data.staff || []).length, 0);
  assert.equal((tenantB.data.staff || []).some((person) => person.userId === "od-day"), false);
  f.sqlite.close();
});

const failed = results.filter((row) => !row.pass);
console.log("on-duty tests: " + (results.length - failed.length) + "/" + results.length + " passed");
if (failed.length) process.exit(1);
