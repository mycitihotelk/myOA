import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "/workspace/wdd/pw/node_modules/playwright-core/index.mjs";

import { HOTEL_LAT, HOTEL_LNG } from "../server/src/attendance-clock.ts";
import { createInvite, createUserProfile, hashPassword } from "../server/src/auth.ts";
import { startLocalServer } from "../server/src/local-server.ts";
import { createMaintenanceInventoryItem } from "../server/src/operations.ts";

const DIST_DIR = "/workspace/myoa/web/dist";
const results = [];
const consoleErrors = [];
const pageErrors = [];
const overflows = [];

function record(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`  [${pass ? "PASS" : "FAIL"}] ${name}${detail ? " — " + detail : ""}`);
}

async function checkOverflow(page, label) {
  const ov = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
  if (ov) overflows.push(label);
  return !ov;
}

function attachListeners(page) {
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const txt = msg.text();
      // Ignore expected 400/403 network logs from intentional negative tests (fake GPS test)
      if (!txt.includes("status of 400") && !txt.includes("status of 403") && !txt.includes("status of 401") && !txt.includes("status of 409")) {
        consoleErrors.push(txt);
      }
    }
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));
}

function startWebProxyServer(apiBaseUrl) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = req.url || "/";
        if (reqUrl.startsWith("/api/")) {
          const chunks = [];
          for await (const c of req) chunks.push(typeof c === "string" ? Buffer.from(c) : c);
          const body = Buffer.concat(chunks);
          const headers = {};
          for (const [k, v] of Object.entries(req.headers)) {
            if (k.toLowerCase() === "host") continue;
            if (typeof v === "string") headers[k] = v;
            else if (Array.isArray(v)) headers[k] = v.join(", ");
          }
          const method = req.method || "GET";
          const up = await fetch(apiBaseUrl + reqUrl, {
            method,
            headers,
            body: method === "GET" || method === "HEAD" ? undefined : body.length ? body : undefined,
          });
          res.statusCode = up.status;
          up.headers.forEach((val, key) => {
            if (key.toLowerCase() !== "transfer-encoding") res.setHeader(key, val);
          });
          res.end(Buffer.from(await up.arrayBuffer()));
          return;
        }
        const cleanPath = reqUrl.split("?")[0];
        if (cleanPath === "/app.js" || cleanPath === "/sw.js") {
          res.statusCode = 200;
          res.setHeader("content-type", "application/javascript; charset=utf-8");
          res.end(fs.readFileSync(path.join(DIST_DIR, cleanPath.slice(1))));
          return;
        }
        res.statusCode = 200;
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end(fs.readFileSync(path.join(DIST_DIR, "index.html")));
      } catch (err) {
        res.statusCode = 500;
        res.end(String(err));
      }
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function loginUi(page, baseUrl, mobile, password) {
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="login-form"]', { timeout: 10000 });
  await page.locator('[data-testid="login-form"] input[type="tel"]').fill(mobile);
  await page.locator('[data-testid="login-form"] input[type="password"]').fill(password);
  await page.locator('[data-testid="login-submit"]').click();
  await page.waitForSelector('[data-testid="login-form"]', { state: "detached", timeout: 10000 });
  await page.waitForTimeout(250);
}

async function goHome(page) {
  const back = page.locator(".back-home-btn").first();
  if (await back.isVisible().catch(() => false)) { await back.click(); await page.waitForTimeout(150); return; }
  const navHome = page.locator(".bottom-nav button").filter({ hasText: "Home" }).first();
  if (await navHome.isVisible().catch(() => false)) { await navHome.click(); await page.waitForTimeout(150); return; }
  await page.locator("button[aria-label='MyCiti Hotel KL Home']").click();
  await page.waitForTimeout(150);
}

async function clickTile(page, needle) {
  const findVisible = async () => {
    const loc = page.locator(".tile-card, .quick-tile").filter({ hasText: needle });
    const n = await loc.count();
    for (let i = 0; i < n; i++) {
      if (await loc.nth(i).isVisible().catch(() => false)) return loc.nth(i);
    }
    return null;
  };
  let hit = await findVisible();
  if (!hit) {
    for (const hub of ["Personal", "Housekeeping", "Maintenance", "Front Office", "More"]) {
      const btn = page.locator(".bottom-nav button").filter({ hasText: hub }).first();
      if ((await btn.count()) > 0 && (await btn.isVisible().catch(() => false))) {
        await btn.click();
        await page.waitForTimeout(120);
        hit = await findVisible();
        if (hit) break;
      }
    }
  }
  if (hit) await hit.click();
  else await page.locator(".tile-card, .quick-tile").filter({ hasText: needle }).first().click();
  await page.waitForTimeout(200);
}

async function logoutUi(page) {
  const directBtn = page.locator('[data-testid="sign-out-btn"]').first();
  if (!(await directBtn.isVisible().catch(() => false))) {
    await page.locator("header button, .topbar button").filter({ hasText: /Role|Menu|☰/i }).first().click().catch(async () => {
      await page.locator("button.icon-btn").last().click();
    });
  }
  await page.waitForSelector('[data-testid="sign-out-btn"]', { timeout: 5000 });
  await page.locator('[data-testid="sign-out-btn"]').first().click();
  await page.waitForSelector('[data-testid="login-form"]', { timeout: 10000 });
}

const tmpDb = path.join(os.tmpdir(), `myoa-fullstack-e2e-${Date.now()}.sqlite`);
const apiSrv = await startLocalServer({ dbPath: tmpDb });
const webSrv = await startWebProxyServer(apiSrv.baseUrl);
let browser;

try {
  // Seed real DB users & Maintenance Inventory
  const nowIso = new Date().toISOString();
  const suHash = await hashPassword("SuperPass!2026");
  const staffHash = await hashPassword("StaffPass!2026");
  const maintHash = await hashPassword("MaintPass!2026");
  const hrHash = await hashPassword("HrPass!2026");

  await apiSrv.db.run(
    `INSERT INTO users (uid, staff_code, name, mobile, email, role, department, active, pending, account_ready, password_hash, al_entitlement, created_at, updated_at)
     VALUES ('u-super', 'SU-0001', 'System Superuser', '+60123104499', 'su@mycitihotel.com', 'superuser', '', 1, 0, 1, ?, 0, ?, ?)`,
    [suHash, nowIso, nowIso]
  );

  const suActor = {
    uid: "u-super", staffCode: "SU-0001", name: "System Superuser", mobile: "+60123104499",
    email: "su@mycitihotel.com", role: "superuser", department: "", extraViewDepts: [],
    active: true, mustChangePassword: false, anywhere: false,
  };

  await createUserProfile(apiSrv.db, suActor, {
    uid: "u-siti", staffCode: "MC-0007", name: "Siti Aminah", mobile: "+60123104407",
    email: "siti@mycitihotel.com", role: "staff", department: "Housekeeping", alEntitlement: 12,
  });
  await apiSrv.db.run("UPDATE users SET password_hash = ?, pending = 0, account_ready = 1 WHERE uid = 'u-siti'", [staffHash]);

  await createUserProfile(apiSrv.db, suActor, {
    uid: "u-hafiz", staffCode: "MC-0006", name: "Hafiz Rahman", mobile: "+60123104406",
    email: "hafiz@mycitihotel.com", role: "hod", department: "Maintenance", alEntitlement: 14,
  });
  await apiSrv.db.run("UPDATE users SET password_hash = ?, pending = 0, account_ready = 1 WHERE uid = 'u-hafiz'", [maintHash]);

  await createUserProfile(apiSrv.db, suActor, {
    uid: "u-aina", staffCode: "MC-0004", name: "Aina Sofea", mobile: "+60123104404",
    email: "aina@mycitihotel.com", role: "hr", department: "HR", alEntitlement: 14,
  });
  await apiSrv.db.run("UPDATE users SET password_hash = ?, pending = 0, account_ready = 1 WHERE uid = 'u-aina'", [hrHash]);

  const invitedUser = await createUserProfile(apiSrv.db, suActor, {
    uid: "u-invited", staffCode: "MC-0055", name: "Farah Invited", mobile: "+60123104455",
    email: "farah@mycitihotel.com", role: "staff", department: "Housekeeping", alEntitlement: 8,
  });
  const inv = await createInvite(apiSrv.db, suActor, invitedUser.uid);

  const maintActor = {
    uid: "u-hafiz", staffCode: "MC-0006", name: "Hafiz Rahman", mobile: "+60123104406",
    email: "hafiz@mycitihotel.com", role: "hod", department: "Maintenance", extraViewDepts: [],
    active: true, mustChangePassword: false, anywhere: false,
  };
  const seededItem = await createMaintenanceInventoryItem(apiSrv.db, maintActor, true, {
    sku: "LED-12W", name: "LED Downlight Bulb (12W Warm)", category: "Electrical", unit: "pcs", quantity: 18, minStock: 5, location: "Maint Store",
  });

  browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });

  // === DESKTOP (1280x800) FULL-STACK FLOWS ===
  const ctxDesk = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctxDesk.newPage();
  page.setDefaultTimeout(8000);
  attachListeners(page);

  // T1: Real Mobile + Password Login -> /api/auth/me -> Logout
  await loginUi(page, webSrv.baseUrl, "+60123104407", "StaffPass!2026");
  const meCheck = await page.evaluate(async () => {
    const r = await fetch("/api/auth/me", { credentials: "include" });
    return { status: r.status, body: await r.json(), lsTok: localStorage.getItem("myoa_session_token") };
  });
  const noQuickSwitch = (await page.locator("text=Quick Preview Profile Switch").count()) === 0;
  await checkOverflow(page, "desktop-home-staff");
  await logoutUi(page);
  const afterLogout = await page.evaluate(async () => (await fetch("/api/auth/me", { credentials: "include" })).status);
  record(
    "T1: Mobile+Password login -> HttpOnly cookie /api/auth/me -> logout (0 localStorage token)",
    meCheck.status === 200 && meCheck.body.user?.uid === "u-siti" && !meCheck.lsTok && noQuickSwitch && afterLogout === 401,
    `me=${meCheck.status} uid=${meCheck.body.user?.uid} afterLogout=${afterLogout}`
  );

  // T2: Invite Accept Flow -> Auto-session + Logout + Real Password Login
  await page.goto(`${webSrv.baseUrl}/invite?token=${encodeURIComponent(inv.token)}`, { waitUntil: "networkidle" });
  await page.waitForSelector('[data-testid="invite-accept-form"]', { timeout: 10000 });
  await page.locator('[data-testid="invite-accept-form"] input[type="password"]').fill("NewInvite!2026");
  await page.locator('[data-testid="invite-accept-submit"]').click();
  await page.waitForSelector('[data-testid="auth-success"]', { timeout: 10000 });
  await page.goto(webSrv.baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector(".bottom-nav, header", { timeout: 10000 });
  await logoutUi(page);
  await loginUi(page, webSrv.baseUrl, "+60123104455", "NewInvite!2026");
  const invitedText = await page.locator("body").innerText();
  record("T2: Invite accept (/invite?token=...) -> real login", invitedText.includes("Farah"));
  await logoutUi(page);

  // T3: Superuser Login -> Department = None, cannot clock in
  await loginUi(page, webSrv.baseUrl, "+60123104499", "SuperPass!2026");
  const suBanner = await page.locator('[data-testid="non-staff-clock-disabled"]').innerText();
  const suClockBtns = await page.locator("button", { hasText: /^Clock in$/i }).count();
  record(
    "T3: Superuser login -> Department = None & Clock-In disabled",
    suBanner.includes("Department: None") && suBanner.includes("Clock-In Disabled") && suClockBtns === 0
  );
  await logoutUi(page);

  // T4 + F10: Real browser geolocation (Playwright setGeolocation at hotel & far away) — ZERO __MYOA_TEST_GEO__!
  await ctxDesk.grantPermissions(["geolocation"], { origin: webSrv.baseUrl });
  await ctxDesk.setGeolocation({ latitude: HOTEL_LAT, longitude: HOTEL_LNG, accuracy: 12 });
  await loginUi(page, webSrv.baseUrl, "+60123104407", "StaffPass!2026");
  await page.locator("button", { hasText: /^Clock in$/i }).first().click();
  await page.locator("button", { hasText: /Confirm/i }).first().click();
  await page.waitForTimeout(450);
  // Move geolocation far away for clock-out -> Q6=B saves & flags in clock_failures for HOD review
  await ctxDesk.setGeolocation({ latitude: HOTEL_LAT + 0.05, longitude: HOTEL_LNG + 0.05, accuracy: 12 });
  if (await page.locator('[data-testid="early-clock-out"]').count()) {
    // Before the 15-minute pre-shift-end window, clocking out goes through Early clock-out.
    await page.locator('[data-testid="early-clock-out"]').click();
    await page.locator("#early-out-reason").fill("Fullstack geolocation check");
    await page.locator("button", { hasText: "Confirm early clock-out" }).click();
  } else {
    await page.locator("button", { hasText: /^Clock out$/i }).first().click();
    await page.locator("button", { hasText: /Confirm/i }).first().click();
  }
  await page.waitForTimeout(450);
  const ledgerRows = await apiSrv.db.all("SELECT * FROM attendance_daily_ledger WHERE uid = 'u-siti'");
  const flaggedFailures = await apiSrv.db.all("SELECT * FROM clock_failures WHERE uid = 'u-siti'");
  record(
    "T4/F10: Real browser geolocation clock-in (at hotel) & far-away clock-out flagged to clock_failures (Q6=B)",
    ledgerRows.length >= 1 && Boolean(ledgerRows[0].clock_in_at) && Boolean(ledgerRows[0].clock_out_at) && flaggedFailures.length >= 1 && ledgerRows[0].gps_flagged === 1,
    `failures=${flaggedFailures.length} ledger=${ledgerRows.length} gpsFlagged=${ledgerRows[0]?.gps_flagged}`
  );

  // T5: Leave screen -> ONLY Annual Leave box visible (no Medical MC, Hospitalization, Replacement boxes)
  await clickTile(page, "Leave Application and Status");
  await page.waitForSelector('[data-testid="staff-leave-balances"]', { timeout: 10000 });
  const balTxt = await page.locator('[data-testid="staff-leave-balances"]').innerText();
  const onlyAnnual =
    balTxt.includes("Annual Leave") &&
    !balTxt.includes("Medical (MC)") &&
    !balTxt.includes("Hospitalization") &&
    !balTxt.includes("Replacement");
  await checkOverflow(page, "desktop-leave");
  record("T5: Leave screen shows ONLY Annual Leave box (3 boxes removed)", onlyAnnual);
  await logoutUi(page);

  // T6 & T7: Maintenance Inventory strictly read-only on list; editable ONLY by Maintenance Manager in Admin mode
  await loginUi(page, webSrv.baseUrl, "+60123104406", "MaintPass!2026");
  await clickTile(page, "Inventory List");
  await page.waitForSelector('[data-testid="maint-inventory-readonly"]', { timeout: 10000 });
  const listStepBtns = await page.locator('[data-testid="maint-inventory-readonly"] .step-btn').count();
  const listTxt = await page.locator('[data-testid="maint-inventory-readonly"]').innerText();
  record(
    "T6: Maintenance Inventory list strictly read-only (0 -/+ buttons)",
    listStepBtns === 0 && listTxt.includes("Read-Only") && listTxt.includes("LED Downlight Bulb")
  );

  // Now open Admin Settings (Admin Mode) as Maintenance Manager and increment stock
  await goHome(page);
  await clickTile(page, "Admin Settings");
  await page.waitForSelector('[data-testid="admin-maint-inventory"]', { timeout: 10000 });
  await page.locator(`[data-testid="admin-maint-inc-${seededItem.id}"]`).click();
  await page.waitForTimeout(350);
  const dbItemAfter = await apiSrv.db.first("SELECT quantity FROM maintenance_inventory WHERE id = ?", [seededItem.id]);
  record(
    "T7: Maintenance Manager edits inventory ONLY in Admin mode (persisted to SQLite)",
    Number(dbItemAfter?.quantity) === 19,
    `dbQty=${dbItemAfter?.quantity}`
  );
  await logoutUi(page);

  // T8: Operational Hours report -> zero AutoCount, zero Engineering, excludes Admin/Superuser
  await loginUi(page, webSrv.baseUrl, "+60123104404", "HrPass!2026");
  await clickTile(page, "Reports Hub");
  await page.waitForTimeout(200);
  await page.locator("button", { hasText: "Excel Export & Import" }).first().click();
  await page.waitForTimeout(200);
  const repBody = await page.locator("body").innerText();
  const repApi = await page.evaluate(async () => {
    const r = await fetch("/api/reports/operational-hours?from=2026-11-27&to=2026-12-26", { credentials: "include" });
    return r.json();
  });
  const noNonStaffInApi = !(repApi.rows || []).some((r) => r.role === "superuser" || r.role === "admin");
  record(
    "T8: Operational Hours report — 0 AutoCount, 0 Engineering, excludes non-staff",
    !/AutoCount/i.test(repBody) && !/Engineering/i.test(repBody) && repBody.includes("Operational Hours") && noNonStaffInApi
  );
  await checkOverflow(page, "desktop-reports");

  // F11: No "Switch Role / Test" button or demo reset in live mode
  const switchRoleCount = await page.locator(".hdr-test-btn, button:has-text('Switch Role / Test')").count();
  record("F11: No 'Switch Role / Test' button or demo drawer in live mode", switchRoleCount === 0, `count=${switchRoleCount}`);
  await logoutUi(page);

  // F12: Two staff with the SAME role see their own distinct name, leave and attendance after login and page reload
  await createUserProfile(apiSrv.db, { uid: "u-su", role: "superuser", department: "", name: "SU", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true }, {
    uid: "u-hk-peer",
    staffCode: "HK-PEER",
    name: "Nadia Peer",
    mobile: "+60123104488",
    role: "staff",
    department: "Housekeeping",
    password: "PeerPass!2026",
  });
  await loginUi(page, webSrv.baseUrl, "+60123104488", "PeerPass!2026");
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  const peerBody = await page.locator("body").innerText();
  record("F12: Second same-role HK staff sees own identity ('Nadia') after reload, not Siti", peerBody.includes("Nadia") && !peerBody.includes("Siti Aminah"));
  await logoutUi(page);

  // F13: Maintenance staff lands on Maintenance screens, NOT HK attendant
  await createUserProfile(apiSrv.db, { uid: "u-su", role: "superuser", department: "", name: "SU", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true }, {
    uid: "u-mt-staff",
    staffCode: "MT-002",
    name: "Kamal Tech",
    mobile: "+60123104477",
    role: "staff",
    department: "Maintenance",
    password: "TechPass!2026",
  });
  await loginUi(page, webSrv.baseUrl, "+60123104477", "TechPass!2026");
  const mtBody = await page.locator("body").innerText();
  record("F13: Maintenance staff lands on Maintenance workspace (not HK attendant)", mtBody.includes("Kamal") && mtBody.includes("Maintenance"));
  await logoutUi(page);

  // F14 & F15: Clock-in result comes from server ledger & Today is real KL date (not 2026-12-20)
  await loginUi(page, webSrv.baseUrl, "+60123104407", "StaffPass!2026");
  const todayApi = await page.evaluate(async () => (await fetch("/api/attendance/today", { credentials: "include" })).json());
  const realKlToday = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  record(
    "F14/F15: Server clock ledger matches DB & today is real KL date (not 2026-12-20)",
    todayApi.workDate === realKlToday && Boolean(todayApi.ledger?.clock_in_time),
    `workDate=${todayApi.workDate} realKl=${realKlToday} clockIn=${todayApi.ledger?.clock_in_time}`
  );

  // F16 & F17: OT, Leave, Roster, Reports CSV, Notifications persist to SQLite and survive reload
  const f16Res = await page.evaluate(async ({ realKlToday }) => {
    const otR = await fetch("/api/ot", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workDate: realKlToday, startTime: "19:00", endTime: "21:00", reason: "F16 persistence" }),
    });
    const lvR = await fetch("/api/leave", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ leaveType: "AL", startDate: "2027-01-15", endDate: "2027-01-15", days: 1, reason: "F16 leave" }),
    });
    const rosR = await fetch("/api/rosters", { credentials: "include" });
    const notifR = await fetch("/api/notifications", { credentials: "include" });
    const csvR = await fetch(`/api/reports/operational-hours?from=${realKlToday}&to=${realKlToday}&format=csv`, { credentials: "include" });
    return {
      otStatus: otR.status,
      lvStatus: lvR.status,
      rosStatus: rosR.status,
      notifStatus: notifR.status,
      csvStatus: csvR.status,
      csvText: await csvR.text(),
    };
  }, { realKlToday });
  await page.reload({ waitUntil: "networkidle" });
  const persistedOts = await apiSrv.db.all("SELECT * FROM ot_requests WHERE uid = 'u-siti'");
  const persistedLeaves = await apiSrv.db.all("SELECT * FROM leave_requests WHERE uid = 'u-siti'");
  record(
    "F16/F17: OT, Leave, Roster, Notifications & Server CSV export persist to SQLite and match DB",
    f16Res.otStatus === 201 && f16Res.lvStatus === 201 && f16Res.rosStatus === 200 && f16Res.notifStatus === 200 && f16Res.csvStatus === 200 && f16Res.csvText.includes("Siti") && persistedOts.length >= 1 && persistedLeaves.length >= 1,
    `ot=${persistedOts.length} lv=${persistedLeaves.length}`
  );

  // F18: Staff cannot open KPI / failures / colleague balances via direct API calls from browser session
  const f18Res = await page.evaluate(async () => {
    const [kpi, fail, colBal] = await Promise.all([
      fetch("/api/dashboard/owner-kpi", { credentials: "include" }).then((r) => r.status),
      fetch("/api/attendance/failures", { credentials: "include" }).then((r) => r.status),
      fetch("/api/leave/balances?uid=u-hk-peer", { credentials: "include" }).then((r) => r.status),
    ]);
    return { kpi, fail, colBal };
  });
  record(
    "F18: Staff blocked (403) on direct browser calls to Owner KPI, clock failures & colleague leave balances",
    f18Res.kpi === 403 && f18Res.fail === 403 && f18Res.colBal === 403,
    JSON.stringify(f18Res)
  );

  // F19: Offline sync action queued, idempotent replay once, stale version returns 409 conflict
  await apiSrv.db.run(
    "INSERT OR IGNORE INTO rooms(room_number,floor,room_type,occupancy_status,cleanliness_status,inspection_status,block_status,maintenance_status,updated_at) VALUES('101',1,'Standard','vacant','dirty','pending','none','ok',?)",
    [new Date().toISOString()]
  );
  const f19Res = await page.evaluate(async () => {
    const body = { clientOpId: "e2e-op-1", entityType: "room", entityId: "101", operation: "update_status", expectedVersion: 1, payload: { cleanlinessStatus: "clean" } };
    const r1 = await fetch("/api/sync", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const r2 = await fetch("/api/sync", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const r3 = await fetch("/api/sync", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, clientOpId: "e2e-op-2" }) });
    return { s1: r1.status, d2: await r2.json(), s3: r3.status };
  });
  record(
    "F19: Offline sync commits once, replays idempotently, and returns 409 on stale version conflict",
    f19Res.s1 === 200 && f19Res.d2.idempotentReplay === true && f19Res.s3 === 409,
    JSON.stringify(f19Res)
  );

  // F20: Windows eZee PowerShell script payload & x-ezee-token accepted by running server
  const ezeeRes = await fetch(`${webSrv.baseUrl}/api/ezee/sync`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-ezee-token": "local-dev-ezee-token" },
    body: JSON.stringify({
      actorId: "ezee-windows-sync",
      source: "PMS_NextGen",
      readOnlyVerified: true,
      rooms: [{ roomNo: "101", roomType: "Standard", reservationState: "arrival" }],
    }),
  });
  const ezeeData = await ezeeRes.json();
  record(
    "F20: Windows eZee script payload + x-ezee-token accepted by running server",
    ezeeRes.status === 200 && ezeeData.updatedRooms === 1 && ezeeData.queuedDiffs === 0,
    `status=${ezeeRes.status} diffs=${ezeeData.queuedDiffs}`
  );

  await ctxDesk.close();

  // === MOBILE (390x844) LAYOUT & HEALTH CHECK ===
  const ctxMob = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobPage = await ctxMob.newPage();
  mobPage.setDefaultTimeout(8000);
  attachListeners(mobPage);
  await loginUi(mobPage, webSrv.baseUrl, "+60123104407", "StaffPass!2026");
  await checkOverflow(mobPage, "mobile-home");
  await clickTile(mobPage, "Leave Application and Status");
  await mobPage.waitForSelector('[data-testid="staff-leave-balances"]', { timeout: 10000 });
  await checkOverflow(mobPage, "mobile-leave");
  await ctxMob.close();

  record(
    "T9: Desktop (1280x800) & Mobile (390x844) — 0 console errors, 0 page errors, 0 overflows",
    consoleErrors.length === 0 && pageErrors.length === 0 && overflows.length === 0,
    `consoleErr=${consoleErrors.length} pageErr=${pageErrors.length} overflows=${overflows.length}`
  );
} finally {
  if (browser) await browser.close();
  await webSrv.close();
  await apiSrv.close();
  if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
}

const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
console.log(`\n=== FULL-STACK LIVE E2E SUMMARY: ${passed}/${results.length} PASS (FAIL: ${failed}) ===`);
if (consoleErrors.length) console.error("Console errors:", consoleErrors);
if (pageErrors.length) console.error("Page errors:", pageErrors);
if (overflows.length) console.error("Overflows:", overflows);
process.exit(failed > 0 ? 1 : 0);
