import assert from "node:assert/strict";
import { createUserProfile } from "../src/auth.ts";
import { klParts } from "../src/db.ts";
import { openMigratedSqlite } from "../src/local-server.ts";
import worker from "../src/index.ts";
import { isValidSlotId, slotCookieName } from "../src/test-rig-slot.ts";
import type { MyoaEnv } from "../src/types.ts";

const NOW = new Date();
const results: Array<{ name: string; pass: boolean; error?: string }> = [];

async function runTest(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log("  [PASS] " + name);
  } catch (err) {
    results.push({ name, pass: false, error: err instanceof Error ? err.message : String(err) });
    console.error("  [FAIL] " + name + ": " + (err instanceof Error ? err.stack : err));
  }
}

function sqliteD1(sqlite: { prepare: (sql: string) => { all: (...params: never[]) => unknown[]; get: (...params: never[]) => unknown; run: (...params: never[]) => { changes: number } }; exec: (sql: string) => void }): D1Database {
  const makeStmt = (sql: string, params: unknown[] = []) => {
    const bound = {
      bind: (...next: unknown[]) => makeStmt(sql, next),
      all: async () => {
        const stmt = sqlite.prepare(sql);
        const rows = stmt.all(...(params as never[])).map((row) => ({ ...(row as Record<string, unknown>) }));
        return { success: true, results: rows, meta: { changes: 0 } };
      },
      first: async () => {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...(params as never[]));
        return row ? { ...(row as Record<string, unknown>) } : null;
      },
      run: async () => {
        const stmt = sqlite.prepare(sql);
        const res = stmt.run(...(params as never[]));
        return { success: true, results: [], meta: { changes: Number(res.changes ?? 0) } };
      },
    };
    return bound;
  };
  return {
    prepare: (sql: string) => makeStmt(sql),
    exec: async (sql: string) => {
      sqlite.exec(sql);
      return { count: 0, duration: 0 };
    },
    batch: async (statements: Array<{ all: () => Promise<unknown>; run: () => Promise<unknown> }>) => {
      const out = [];
      sqlite.exec("BEGIN");
      try {
        for (const stmt of statements) {
          out.push(await stmt.run());
        }
        sqlite.exec("COMMIT");
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
      return out;
    },
  } as unknown as D1Database;
}

async function fixture(enabled: boolean) {
  const opened = openMigratedSqlite(":memory:");
  const boot = {
    uid: "u-boot",
    role: "superuser" as const,
    department: "" as const,
    name: "Boot",
    mobile: null,
    email: null,
    staffCode: null,
    extraViewDepts: [],
    canActAsHm: false,
    canClaimOt: false,
    active: true,
    mustChangePassword: false,
    anywhere: true,
  };
  const mk = (uid: string, role: "superuser" | "admin" | "hm" | "staff", department: "" | "Housekeeping" | "Management", extra: { mobile: string; name: string; nickname?: string }) =>
    createUserProfile(
      opened.db,
      boot,
      { uid, staffCode: uid, name: extra.name, mobile: extra.mobile, password: "Password!123", role, department, nickname: extra.nickname },
      NOW,
    );
  await mk("rig-su", "superuser", "", { mobile: "+60129991001", name: "Super User" });
  await mk("rig-hm", "hm", "Management", { mobile: "+60129991002", name: "Hotel Manager" });
  await mk("rig-admin", "admin", "Management", { mobile: "+60129991003", name: "Admin User" });
  await mk("rig-hk", "staff", "Housekeeping", { mobile: "+60129991004", name: "HK Staff", nickname: "<script>alert(1)</script>" });
  await mk("rig-hk2", "staff", "Housekeeping", { mobile: "+60129991005", name: "HK Staff Two", nickname: "Mei" });
  const env: MyoaEnv = {
    DB: sqliteD1(opened.sqlite),
    TEST_RIG_ENABLED: enabled ? "true" : undefined,
  };
  const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request("https://myoa-test.local" + path, init), env);
  const login = async (mobile: string) => {
    const res = await call("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mobile, password: "Password!123" }),
    });
    const body = await res.json() as { token?: string };
    const cookie = res.headers.get("set-cookie") || "";
    return { res, token: body.token || "", cookie };
  };
  return { ...opened, env, call, login };
}

function cookieHeaderFromSetCookie(setCookie: string): string {
  return setCookie.split(";")[0] || "";
}

await runTest("production mode hides rig routes and keeps a real clock", async () => {
  const f = await fixture(false);
  for (const path of ["/rig", "/rig-api/state", "/rig-api/clock", "/rig-api/check-step?step=M1.1", "/rig-api/guided-steps", "/slot/1/api/auth/me"]) {
    const res = await f.call(path);
    assert.equal(res.status, 404, path);
  }
  const health = await f.call("/api/health");
  assert.equal(health.status, 200);
  const body = await health.json() as { timestamp: string };
  const delta = Math.abs(Date.parse(body.timestamp) - Date.now());
  assert.ok(delta < 5000, "health timestamp drifted by " + delta);
});

await runTest("unauthenticated and non-manager rig writes are rejected", async () => {
  const f = await fixture(true);
  const clock = await f.call("/rig-api/clock", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "advance", minutes: 30 }),
  });
  assert.equal(clock.status, 401);
  const quick = await f.call("/rig-api/quick-login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slotId: "1", uid: "rig-hk" }),
  });
  assert.equal(quick.status, 401);
  const staff = await f.login("+60129991004");
  const denied = await f.call("/rig-api/clock", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + staff.token },
    body: JSON.stringify({ action: "advance", minutes: 30 }),
  });
  assert.equal(denied.status, 403);
});

await runTest("manager clock advance shifts app time, ticks scheduler, and reset returns to live", async () => {
  const f = await fixture(true);
  const hm = await f.login("+60129991002");
  const auth = { authorization: "Bearer " + hm.token, "content-type": "application/json" };
  const beforeDuty = await f.call("/api/on-duty", { headers: { authorization: "Bearer " + hm.token } });
  assert.equal(beforeDuty.status, 200);
  const beforeBody = await beforeDuty.json() as { at: string; atMytDate: string };
  const startDate = beforeBody.atMytDate;

  const today = klParts(new Date()).date;
  const stamp = new Date().toISOString();
  await f.db.run(
    `INSERT INTO attendance_daily_ledger
      (id, tenant_id, uid, work_date, day_type, shift_code, shift_start, shift_end, break_minutes, clock_in_at, clock_in_time, clock_in_flags, clock_out_flags, created_at, updated_at)
     VALUES (?, 'myciti', 'rig-hk', ?, 'W', 'HK-AM', '09:00', '17:00', 60, ?, '09:05', '[]', '[]', ?, ?)`,
    ["ledger-rig-hk", today, stamp, stamp, stamp],
  );

  let lastClock: { simulatedNowIso: string; offsetMinutes: number } | null = null;
  for (let i = 0; i < 48; i += 1) {
    const adv = await f.call("/rig-api/clock", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ action: "advance", minutes: 30 }),
    });
    assert.equal(adv.status, 200, "advance " + i);
    const payload = await adv.json() as { clock: { simulatedNowIso: string; offsetMinutes: number }; scheduler?: { autoClose?: { closedPunches?: number } } };
    lastClock = payload.clock;
  }
  assert.ok(lastClock);
  assert.equal(lastClock.offsetMinutes, 1440);

  const afterDuty = await f.call("/api/on-duty", { headers: { authorization: "Bearer " + hm.token } });
  assert.equal(afterDuty.status, 200);
  const afterBody = await afterDuty.json() as { at: string; atMytDate: string };
  assert.notEqual(afterBody.atMytDate, startDate);
  const health = await f.call("/api/health");
  const healthBody = await health.json() as { timestamp: string };
  assert.equal(healthBody.timestamp.slice(0, 16), lastClock.simulatedNowIso.slice(0, 16));

  const todayAtt = await f.call("/api/attendance/today", { headers: { authorization: "Bearer " + (await f.login("+60129991004")).token } });
  assert.equal(todayAtt.status, 200);
  const attBody = await todayAtt.json() as { workDate: string };
  assert.equal(attBody.workDate, afterBody.atMytDate);

  const closed = await f.db.first<{ clock_out_at: string | null; auto_closed: number }>(
    "SELECT clock_out_at, auto_closed FROM attendance_daily_ledger WHERE id = ?",
    ["ledger-rig-hk"],
  );
  assert.ok(closed);
  assert.ok(closed.clock_out_at, "expected midnight auto clock-out after advancing past the next day");
  assert.equal(closed.auto_closed, 1);

  const bad = await f.call("/rig-api/clock", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ action: "advance", minutes: 10081 }),
  });
  assert.equal(bad.status, 400);

  const reset = await f.call("/rig-api/clock", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ action: "reset" }),
  });
  assert.equal(reset.status, 200);
  const resetBody = await reset.json() as { clock: { offsetMinutes: number } };
  assert.equal(resetBody.clock.offsetMinutes, 0);
});

await runTest("slot cookies stay isolated and invalid slot paths return 400", async () => {
  const f = await fixture(true);
  const hm = await f.login("+60129991002");
  const auth = { authorization: "Bearer " + hm.token, "content-type": "application/json" };
  const login1 = await f.call("/rig-api/quick-login", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ slotId: "1", uid: "rig-hk" }),
  });
  assert.equal(login1.status, 200);
  const cookie1 = cookieHeaderFromSetCookie(login1.headers.get("set-cookie") || "");
  assert.match(cookie1, /^myoa_session_1=/);
  const login2 = await f.call("/rig-api/quick-login", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ slotId: "2", uid: "rig-hk2" }),
  });
  assert.equal(login2.status, 200);
  const cookie2 = cookieHeaderFromSetCookie(login2.headers.get("set-cookie") || "");
  assert.match(cookie2, /^myoa_session_2=/);

  const me1 = await f.call("/slot/1/api/auth/me", { headers: { cookie: cookie1 + "; " + cookie2 } });
  assert.equal(me1.status, 200);
  const me1Body = await me1.json() as { user: { uid: string } };
  assert.equal(me1Body.user.uid, "rig-hk");

  const me2 = await f.call("/slot/2/api/auth/me", { headers: { cookie: cookie1 + "; " + cookie2 } });
  assert.equal(me2.status, 200);
  const me2Body = await me2.json() as { user: { uid: string } };
  assert.equal(me2Body.user.uid, "rig-hk2");

  const bleed = await f.call("/slot/2/api/auth/me", { headers: { cookie: cookie1 } });
  assert.equal(bleed.status, 401);

  const invalid = await f.call("/slot/bad id/api/auth/me");
  assert.equal(invalid.status, 400);
  const malformed = await f.call("/slot/%/api/auth/me");
  assert.equal(malformed.status, 400);
});

await runTest("slot and root API mutations appear in the action feed and XSS stays escaped in the UI source", async () => {
  const f = await fixture(true);
  const hm = await f.login("+60129991002");
  const auth = { authorization: "Bearer " + hm.token, "content-type": "application/json" };
  const slotLogin = await f.call("/rig-api/quick-login", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ slotId: "1", uid: "rig-hk" }),
  });
  const slotCookie = cookieHeaderFromSetCookie(slotLogin.headers.get("set-cookie") || "");
  const slotPunch = await f.call("/slot/1/api/attendance/clock", {
    method: "POST",
    headers: { cookie: slotCookie, "content-type": "application/json" },
    body: JSON.stringify({ action: "in", geo: { indoorFallback: true } }),
  });
  assert.ok(slotPunch.status === 200 || slotPunch.status === 400 || slotPunch.status === 403 || slotPunch.status === 409);

  const rootLogin = await f.login("+60129991005");
  const rootPunch = await f.call("/api/attendance/clock", {
    method: "POST",
    headers: { authorization: "Bearer " + rootLogin.token, "content-type": "application/json" },
    body: JSON.stringify({ action: "in", geo: { indoorFallback: true } }),
  });
  assert.ok(rootPunch.status >= 200);

  const state = await f.call("/rig-api/state", { headers: { authorization: "Bearer " + hm.token } });
  assert.equal(state.status, 200);
  const body = await state.json() as { feed: Array<{ path: string; slotId: string | null; actorNickname: string; changes: string[] }> };
  const slotEvent = body.feed.find((item) => item.path === "/api/attendance/clock" && item.slotId === "1");
  const rootEvent = body.feed.find((item) => item.path === "/api/attendance/clock" && item.slotId === null);
  assert.ok(slotEvent, "slot mutation missing from feed");
  assert.ok(rootEvent, "root mutation missing from feed");
  assert.ok(Array.isArray(slotEvent.changes));
  assert.ok(slotEvent.actorNickname.includes("<script>alert(1)</script>"));

  const js = await f.call("/rig/rig.js");
  assert.equal(js.status, 200);
  const source = await js.text();
  assert.equal(source.includes("innerHTML"), false);
  assert.match(source, /textContent/);
  const html = await f.call("/rig");
  assert.equal(html.status, 200);
  const htmlText = await html.text();
  assert.equal(htmlText.includes("<script>alert(1)</script>"), false);
});

await runTest("rig workbench keeps three active phones, thumbnail switching, XSS escaping, and MYT feed times", async () => {
  const f = await fixture(true);
  const html = await f.call("/rig");
  assert.equal(html.status, 200);
  const htmlText = await html.text();
  assert.match(htmlText, /id="phone-thumbs"/);
  assert.match(htmlText, /phone-parked/);
  assert.match(htmlText, /phone-head-row/);
  assert.match(htmlText, /\.phone-head select \{ width: 100%; min-width: 0; \}/);
  assert.match(htmlText, /calc\(\(100% - 24px\) \/ 3\)/);
  assert.match(htmlText, /data-stage="2"/);
  const addPhoneIdx = htmlText.indexOf('id="add-phone"');
  const addStaffIdx = htmlText.indexOf('id="add-phone-staff"');
  assert.ok(addPhoneIdx >= 0, "add-phone button missing");
  assert.ok(addStaffIdx > addPhoneIdx, "add-phone-staff must sit beside add-phone");
  assert.match(htmlText, /id="add-phone-staff"><option value="">Manual login<\/option>/);
  const js = await f.call("/rig/rig.js");
  assert.equal(js.status, 200);
  const source = await js.text();
  assert.equal(source.includes("innerHTML"), false);
  assert.match(source, /textContent/);
  assert.match(source, /const activeSlots = \[\]/);
  assert.match(source, /const ACTIVE_SLOT_LIMIT = 3/);
  assert.match(source, /function activateSlot\(slotId\)/);
  assert.match(source, /function layoutPhones\(\)/);
  assert.match(source, /phone-parked/);
  assert.match(source, /data-stage/);
  const layout = source.match(/function layoutPhones\(\) \{[\s\S]*?\n\}/);
  assert.ok(layout, "layoutPhones missing from rig.js");
  assert.equal(layout[0].includes("appendChild"), false);
  assert.match(source, /Not signed in/);
  assert.match(source, /activeSlots\[ACTIVE_SLOT_LIMIT - 1\] = slotId/);
  const activate = source.match(/function activateSlot\(slotId\) \{[\s\S]*?\n\}/);
  assert.ok(activate, "activateSlot missing from rig.js");
  assert.equal(activate[0].includes("iframe"), false);
  assert.equal(activate[0].includes(".src"), false);
  const formatter = source.match(/function formatFeedTimeMyt\(iso\) \{[\s\S]*?\n\}/);
  assert.ok(formatter, "formatFeedTimeMyt missing from rig.js");
  const formatFeedTimeMyt = new Function(formatter[0] + "; return formatFeedTimeMyt;")() as (iso: string) => string;
  assert.equal(formatFeedTimeMyt("2026-12-31T05:14:52.677Z"), "31 Dec, 13:14:52 MYT");
  assert.equal(formatFeedTimeMyt(""), "");
});

await runTest("rig staff dropdowns survive polling and parked thumbnails stay compact", async () => {
  const f = await fixture(true);
  const html = await f.call("/rig");
  assert.equal(html.status, 200);
  const htmlText = await html.text();
  const toolbar = htmlText.match(/<div class="toolbar">[\s\S]*?<\/div>/);
  assert.ok(toolbar, "phones toolbar missing");
  assert.match(toolbar[0], /id="add-phone"/);
  assert.match(toolbar[0], /id="add-phone-staff"/);
  assert.ok(toolbar[0].indexOf('id="add-phone"') < toolbar[0].indexOf('id="add-phone-staff"'));
  const js = await f.call("/rig/rig.js");
  assert.equal(js.status, 200);
  const source = await js.text();
  const signatureFn = source.match(/function staffSignature\(list\) \{[\s\S]*?\n\}/);
  assert.ok(signatureFn, "staffSignature missing from rig.js");
  const staffSignature = new Function(signatureFn[0] + "; return staffSignature;")() as (list: Array<Record<string, string>>) => string;
  assert.equal(
    staffSignature([
      { uid: "u1", nickname: "Mei", name: "HK Staff", role: "staff", department: "Housekeeping" },
      { uid: "u2", nickname: "Siti", name: "HK Staff Two", role: "staff", department: "Housekeeping" },
    ]),
    "u1|Mei|HK Staff|staff|Housekeeping;u2|Siti|HK Staff Two|staff|Housekeeping",
  );
  const rebuild = source.match(/function rebuildStaffSelect\(select, signature\) \{[\s\S]*?\n\}/);
  assert.ok(rebuild, "rebuildStaffSelect missing from rig.js");
  assert.match(rebuild[0], /document\.activeElement === select/);
  assert.match(rebuild[0], /select\.dataset\.staffSig === signature/);
  assert.match(rebuild[0], /lastStaffSignature === signature/);
  assert.match(rebuild[0], /staff signature unchanged/);
  assert.match(rebuild[0], /select is focused/);
  const refresh = source.match(/function refreshStaffSelects\(\) \{[\s\S]*?\n\}/);
  assert.ok(refresh, "refreshStaffSelects missing from rig.js");
  assert.match(refresh[0], /staffSignature\(staff\)/);
  assert.match(refresh[0], /rebuildStaffSelect/);
  assert.match(refresh[0], /lastStaffSignature = signature/);
  assert.equal(refresh[0].includes("staffOptions("), false);
  assert.equal(refresh[0].includes("clear("), false);
  const thumbs = source.match(/function renderThumbs\(\) \{[\s\S]*?\n\}/);
  assert.ok(thumbs, "renderThumbs missing from rig.js");
  assert.match(thumbs[0], /parkedPhones\(\)/);
  assert.match(thumbs[0], /phones\.length <= ACTIVE_SLOT_LIMIT/);
  assert.match(source, /function parkedPhones\(\) \{[\s\S]*?!activeSlots\.includes\(phone\.slotId\)/);
  assert.match(thumbs[0], /for \(const phone of parked\)/);
  assert.equal(thumbs[0].includes("for (const phone of phones)"), false);
  assert.match(source, /id="add-phone-staff"|getElementById\("add-phone-staff"\)/);
  assert.match(source, /\/rig-api\/quick-login/);
  assert.match(source, /pendingUid/);
});

await runTest("rig phones keep a true 390x844 viewport scaled with CSS transform and a two-row slot header", async () => {
  const ui = await import("../src/test-rig-ui.ts");
  assert.equal(typeof ui.TEST_RIG_HTML, "string");
  assert.equal(typeof ui.TEST_RIG_JS, "string");
  const f = await fixture(true);
  const html = await f.call("/rig");
  assert.equal(html.status, 200);
  const htmlText = await html.text();
  assert.equal(htmlText, ui.TEST_RIG_HTML);
  assert.match(htmlText, /phone-viewport/);
  assert.match(htmlText, /\.phone-viewport \{ width: 100%; overflow: hidden; position: relative; \}/);
  assert.match(htmlText, /\.phone iframe \{ width: 390px; height: 844px; border: 0; background: white; display: block; transform-origin: top left; \}/);
  assert.match(htmlText, /390/);
  assert.match(htmlText, /844/);
  assert.match(htmlText, /scale/);
  assert.match(htmlText, /phone-head-row/);
  assert.match(htmlText, /phone-head-actions/);
  assert.match(htmlText, /\.phone-head \{ display: flex; flex-direction: column;/);
  assert.match(htmlText, /\.phone-head select \{ width: 100%; min-width: 0; \}/);
  assert.match(htmlText, /overflow-wrap: anywhere; word-break: break-word;/);
  const js = await f.call("/rig/rig.js");
  assert.equal(js.status, 200);
  const source = await js.text();
  assert.equal(source, ui.TEST_RIG_JS);
  assert.match(source, /phone-viewport/);
  assert.match(source, /ResizeObserver/);
  assert.match(source, /layoutPhones\(\)/);
  assert.match(source, /Math\.min\(1, viewportWidth \/ 390\)/);
  assert.match(source, /iframe\.style\.transform = "scale\(" \+ scale \+ "\)"/);
  assert.match(source, /Math\.round\(844 \* scale\)/);
  assert.match(source, /phone-head-row/);
  assert.match(source, /phone-head-actions/);
  assert.match(source, /window\.addEventListener\("resize"/);
  const scaleFn = source.match(/function scalePhoneViewport\(phone\) \{[\s\S]*?\n\}/);
  assert.ok(scaleFn, "scalePhoneViewport missing from rig.js");
  assert.match(scaleFn[0], /viewport\.clientWidth/);
  assert.match(scaleFn[0], /rig_phone_scale_skipped/);
  const layout = source.match(/function layoutPhones\(\) \{[\s\S]*?\n\}/);
  assert.ok(layout, "layoutPhones missing from rig.js");
  assert.match(layout[0], /scalePhoneViewports\(\)/);
});

await runTest("rig tabs mint isolated slot ids that stay valid and keep cookies apart", async () => {
  const ui = await import("../src/test-rig-ui.ts");
  assert.equal(typeof ui.TEST_RIG_JS, "string");
  const source = ui.TEST_RIG_JS;
  assert.match(source, /sessionStorage\.getItem\("myoa_rig_tab_id"\)/);
  assert.match(source, /sessionStorage\.setItem\("myoa_rig_tab_id"/);
  assert.match(source, /function randomRigTabId\(\)/);
  assert.match(source, /function readRigTabId\(\)/);
  assert.match(source, /function makeSlotId\(tabId, slotNumber\)/);
  assert.match(source, /tabId \+ "-" \+ slotNumber/);
  assert.match(source, /"Slot " \+ slotNumber/);
  assert.match(source, /slotLabel\(phone\)/);
  const makeFn = source.match(/function makeSlotId\(tabId, slotNumber\) \{[\s\S]*?\n\}/);
  assert.ok(makeFn, "makeSlotId missing from rig.js");
  const makeSlotId = new Function(makeFn[0] + "; return makeSlotId;")() as (tabId: string, slotNumber: number) => string;
  const tabA = "t8k3p2";
  const tabB = "q1w2e3";
  const slotA1 = makeSlotId(tabA, 1);
  const slotB1 = makeSlotId(tabB, 1);
  assert.equal(slotA1, "t8k3p2-1");
  assert.equal(slotB1, "q1w2e3-1");
  assert.equal(isValidSlotId(slotA1), true);
  assert.equal(isValidSlotId(slotB1), true);
  assert.equal(isValidSlotId(makeSlotId(tabA, 6)), true);
  assert.equal(slotCookieName(slotA1), "myoa_session_t8k3p2-1");
  assert.equal(slotCookieName(slotB1), "myoa_session_q1w2e3-1");
  assert.notEqual(slotA1, slotB1);

  const f = await fixture(true);
  const hm = await f.login("+60129991002");
  const auth = { authorization: "Bearer " + hm.token, "content-type": "application/json" };
  const loginA = await f.call("/rig-api/quick-login", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ slotId: slotA1, uid: "rig-hk" }),
  });
  assert.equal(loginA.status, 200);
  const cookieA = cookieHeaderFromSetCookie(loginA.headers.get("set-cookie") || "");
  assert.match(cookieA, /^myoa_session_t8k3p2-1=/);
  const loginB = await f.call("/rig-api/quick-login", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ slotId: slotB1, uid: "rig-hk2" }),
  });
  assert.equal(loginB.status, 200);
  const cookieB = cookieHeaderFromSetCookie(loginB.headers.get("set-cookie") || "");
  assert.match(cookieB, /^myoa_session_q1w2e3-1=/);

  const meA = await f.call("/slot/" + slotA1 + "/api/auth/me", { headers: { cookie: cookieA + "; " + cookieB } });
  assert.equal(meA.status, 200);
  const meABody = await meA.json() as { user: { uid: string } };
  assert.equal(meABody.user.uid, "rig-hk");

  const meB = await f.call("/slot/" + slotB1 + "/api/auth/me", { headers: { cookie: cookieA + "; " + cookieB } });
  assert.equal(meB.status, 200);
  const meBBody = await meB.json() as { user: { uid: string } };
  assert.equal(meBBody.user.uid, "rig-hk2");

  const bleedA = await f.call("/slot/" + slotA1 + "/api/auth/me", { headers: { cookie: cookieB } });
  assert.equal(bleedA.status, 401);
  const bleedB = await f.call("/slot/" + slotB1 + "/api/auth/me", { headers: { cookie: cookieA } });
  assert.equal(bleedB.status, 401);
});

const failed = results.filter((r) => !r.pass);
console.log("TOTAL " + results.length + " PASS " + (results.length - failed.length) + " FAIL " + failed.length);
if (failed.length) process.exit(1);
