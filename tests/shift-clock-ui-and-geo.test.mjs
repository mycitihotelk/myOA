import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { createUserProfile, loginWithMobile } from "../server/src/auth.ts";
import { HOTEL_LAT, HOTEL_LNG, haversineMetres } from "../server/src/attendance-clock.ts";
import { klDateTimeToUtc } from "../server/src/db.ts";
import { openMigratedSqlite } from "../server/src/local-server.ts";
import { handleRequest } from "../server/src/router.ts";
import { upsertShift } from "../server/src/rosters.ts";
import { injectSlotHtml } from "../server/src/test-rig-slot.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");
const tmpDir = path.join(root, "tests", ".shift-clock-ui-and-geo");
fs.mkdirSync(tmpDir, { recursive: true });

const WIFI_MSG = "Clock-in failed — you are not connected to Hotel Staff Wi-Fi. What to do: Connect your phone to Staff Wi-Fi (on iPhone, turn off iCloud Private Relay) and try again.";
const GPS_MSG = "Clock-in failed — your phone's GPS location could not be read. What to do: Turn on Location / GPS, allow location access for MyOA in your browser or phone settings, and try again.";
const FAKE_MSG = "Clock-in failed — a mock or fake GPS app was detected on your phone. What to do: Turn off any mock location or VPN/GPS-spoofing app and try again.";
const HOTEL_GEO = { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 };
const FAR_LAT = HOTEL_LAT + 0.1;
const FAR_LNG = HOTEL_LNG;
const FAR_DISTANCE = haversineMetres(FAR_LAT, FAR_LNG, HOTEL_LAT, HOTEL_LNG);
const OUTSIDE_MSG = "Clock-in failed — you are outside the hotel area (" + FAR_DISTANCE + "m away, limit 120m). What to do: Move inside the hotel premises, connect to Staff Wi-Fi, wait a few seconds for GPS to refresh, and try again.";
const WEAK_MSG = "Clock-in failed — your GPS signal is too weak (400m accuracy). What to do: Connect to Staff Wi-Fi or step closer to a window/lobby for a clearer GPS signal, then try again.";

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

function at(date, hhmm) {
  return klDateTimeToUtc(date, hhmm);
}

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/local/bin/google-chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    console.info("shift-clock-ui skipped chrome lookup miss", { candidates });
    throw new Error("Chrome is required to run Shift Clock UI tests");
  }
  return found;
}

async function withPage(fn) {
  const userData = fs.mkdtempSync(path.join(tmpDir, "chrome-"));
  const chrome = spawn(chromePath(), [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--remote-debugging-port=0",
    "--user-data-dir=" + userData,
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  chrome.stderr.on("data", (d) => { stderr += d.toString(); });
  const debugPort = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Chrome debug port timeout: " + stderr)), 15000);
    const onData = (buf) => {
      const m = String(buf).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(t);
        chrome.stderr.off("data", onData);
        resolve(Number(m[1]));
      }
    };
    chrome.stderr.on("data", onData);
    chrome.on("exit", (code) => {
      clearTimeout(t);
      reject(new Error("Chrome exited " + code + " " + stderr));
    });
  });
  const versionRes = await fetch("http://127.0.0.1:" + debugPort + "/json/version");
  if (!versionRes.ok) {
    console.info("shift-clock-ui chrome version failed", { status: versionRes.status });
    throw new Error("Chrome version endpoint failed");
  }
  const version = await versionRes.json();
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", () => reject(new Error("Chrome websocket failed")));
  });
  let nextId = 0;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { targetId } = await send("Target.createTarget", { url: pathToFileURL(path.join(tmpDir, "index.html")).href });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Runtime.enable", {}, sessionId);
  await send("Page.enable", {}, sessionId);
  const evaluate = async (expression) => {
    const out = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.text || "evaluate failed");
    return out.result.value;
  };
  await evaluate(`new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (document.querySelector("[data-testid='clock-card']")) return resolve(true);
      if (Date.now() - start > 10000) return reject(new Error("Shift Clock card did not render"));
      setTimeout(tick, 50);
    };
    tick();
  })`);
  try {
    await fn({ evaluate });
  } finally {
    ws.close();
    chrome.kill("SIGKILL");
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

async function fixture() {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  const boot = {
    uid: "u-boot",
    role: "superuser",
    department: "",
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
  const mk = (uid, role, department, extra = {}) =>
    createUserProfile(
      db,
      boot,
      {
        uid,
        staffCode: uid,
        name: extra.name || uid,
        mobile: extra.mobile,
        password: "Password!123",
        role,
        department,
        anywhere: extra.anywhere === true,
        attendanceStartsFrom: "2023-01-01",
        ...extra,
      },
      at("2026-12-29", "08:00"),
    );
  const su = await mk("su", "superuser", "", { mobile: "+60128886001" });
  const hm = await mk("hm", "hm", "Management", { mobile: "+60128886002" });
  const staff = await mk("hkgeo", "staff", "Housekeeping", { mobile: "+60128886003", name: "Geo Staff", anywhere: false });
  const away = await mk("hkaway", "staff", "Housekeeping", { mobile: "+60128886004", name: "Away Staff", anywhere: true });
  await upsertShift(db, su, { code: "HK_M3", name: "HK M3", department: "Housekeeping", startTime: "09:00", endTime: "19:00", breakMinutes: 60 }, at("2026-12-29", "08:00"));
  await db.run("UPDATE users SET default_shift_code = 'HK_M3', pattern = 'WWWWWWW' WHERE uid IN ('hkgeo','hkaway')");
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", at("2026-12-29", "08:00"))).token;
  const tokens = {
    staff: await tokenOf("+60128886003"),
    away: await tokenOf("+60128886004"),
    hm: await tokenOf("+60128886002"),
  };
  const call = async (method, pathName, token, body, when, headers = {}) => {
    const r = await handleRequest(
      db,
      new Request("https://myoa.local" + pathName, {
        method,
        headers: {
          ...(token ? { authorization: "Bearer " + token } : {}),
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      { cronSecret: "test-cron" },
      when,
    );
    const text = await r.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch (err) {
      console.info("shift-clock-ui json parse failed", err instanceof Error ? err.message : String(err));
      parsed = { raw: text };
    }
    return { status: r.status, body: parsed };
  };
  return { db, sqlite, su, hm, staff, away, tokens, call };
}

const entry = path.join(tmpDir, "entry.tsx");
fs.writeFileSync(entry, `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { STAFF_PROFILES } from "../../web/src/data";
import { createStaffAppState } from "../../web/src/staffData";
import { ClockCard } from "../../web/src/screens/AttendanceScreens";
import { APP_CSS } from "../../web/src/styles";

function Harness() {
  const [sa, setSa] = useState(() => {
    const s = createStaffAppState();
    return {
      ...s,
      hotelWifi: { active: true, ips: ["203.0.113.20"], lastSyncAt: null },
      people: s.people.map((p) => p.id === "att-0007" ? {
        ...p,
        clockIn: undefined,
        clockOut: undefined,
        shift: "HK_M3 09:00–19:00",
        defaultShift: "HK_M3 09:00–19:00",
        status: "Not in yet",
      } : p),
    };
  });
  return React.createElement(ClockCard, {
    sa,
    setSa,
    staff: { ...STAFF_PROFILES.attendant, id: "att-0007" },
    onToast: () => {},
    online: true,
  });
}

const style = document.createElement("style");
style.textContent = APP_CSS;
document.head.appendChild(style);
createRoot(document.getElementById("root")).render(React.createElement(Harness));
`);

const bundlePath = path.join(tmpDir, "app.js");
await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: "iife",
  jsx: "automatic",
  outfile: bundlePath,
  logLevel: "error",
  nodePaths: [path.join(root, "web", "node_modules")],
  define: { "process.env.NODE_ENV": '"development"' },
});
fs.writeFileSync(path.join(tmpDir, "index.html"), `<!doctype html><html><body><div id="root"></div><script src="./app.js"></script></body></html>`);

console.log("\nRunning Shift Clock UI and geo hard-block tests...\n");

await withPage(async ({ evaluate }) => {
  await runTest("Shift Clock card shows only SHIFT type and time below Not clocked in yet", async () => {
    const snap = await evaluate(`(() => {
      const card = document.querySelector("[data-testid='clock-card']");
      return {
        text: card ? card.innerText : "",
        html: card ? card.innerHTML : "",
        pills: card ? [...card.querySelectorAll(".pill")].map((el) => el.innerText) : [],
        hint: card ? card.querySelector("[data-testid='clock-wifi-hint']") : "missing-card",
      };
    })()`);
    assert.match(snap.text, /Not clocked in yet/);
    assert.match(snap.text, /SHIFT HK_M3 09:00–19:00/);
    assert.equal(snap.text.includes("Auto shift break"), false);
    assert.equal(snap.text.includes("On shift 0h 00m"), false);
    assert.equal(snap.text.includes("Attendance details"), false);
    assert.equal(snap.hint, null);
    assert.equal(snap.html.includes("clock-wifi-hint"), false);
    assert.equal(snap.text.includes("Connect to Staff Wi-Fi"), false);
    assert.equal(snap.pills.includes("Not In"), false);
    assert.equal(/\bNot In\b/.test(snap.text), false);
  });

  await runTest("clock-in preview shows only Confirm Clock in and Cancel", async () => {
    await evaluate(`(() => {
      const btn = [...document.querySelectorAll("[data-testid='clock-card'] button")].find((el) => el.innerText.trim() === "Clock in");
      if (!btn) throw new Error("Clock in button missing");
      btn.click();
    })()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector(".clock-preview")) return resolve(true);
        if (Date.now() - start > 5000) return reject(new Error("Clock preview did not open"));
        setTimeout(tick, 50);
      };
      tick();
    })`);
    const preview = await evaluate(`(() => {
      const box = document.querySelector(".clock-preview");
      return {
        text: box ? box.innerText : "",
        html: box ? box.innerHTML : "",
        buttons: box ? [...box.querySelectorAll("button")].map((el) => el.innerText.trim()) : [],
      };
    })()`);
    assert.deepEqual(preview.buttons, ["Confirm Clock in", "Cancel"]);
    assert.equal(preview.text.includes("No selfie"), false);
    assert.equal(preview.html.includes("selfie"), false);
    assert.equal(preview.text.includes("Clock in now? Time stamped by server."), false);
    assert.equal(preview.text.includes("120m geofence"), false);
    assert.equal(preview.text.includes("Clock-In Location:"), false);
    assert.equal(preview.text.includes("Hotel GPS"), false);
  });
});

await runTest("test-rig slot HTML injects hotel GPS coordinates", () => {
  const html = injectSlotHtml("<html><script src=\"/app.js\"></script></html>", "1");
  assert.match(html, /__MYOA_SLOT_HOTEL_GEO__/);
  assert.match(html, /3\.151217/);
  assert.match(html, /101\.696186/);
});

await runTest("clock_in hard-blocks GPS and Wi-Fi failures with exact reason and solution", async () => {
  const f = await fixture();
  try {
    const when = at("2026-12-30", "09:05");
    const punch = (geo, headers = {}) => f.call("POST", "/api/attendance/clock", f.tokens.staff, { action: "in", geo }, when, headers);
    const noPunch = async () => {
      const row = await f.db.first("SELECT clock_in_at FROM attendance_daily_ledger WHERE uid = ?", [f.staff.uid]);
      assert.equal(row?.clock_in_at ?? null, null);
    };

    const missing = await punch({});
    assert.equal(missing.status, 403);
    assert.equal(missing.body.error, "GPS_REQUIRED");
    assert.equal(missing.body.message, GPS_MSG);
    assert.ok(await f.db.first("SELECT id FROM clock_failures WHERE uid = ? AND reason_code = 'GPS_REQUIRED'", [f.staff.uid]));
    await noPunch();

    const weak = await punch({ lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 400 });
    assert.equal(weak.status, 403);
    assert.equal(weak.body.error, "BAD_GPS_ACCURACY");
    assert.equal(weak.body.message, WEAK_MSG);
    assert.ok(await f.db.first("SELECT id FROM clock_failures WHERE uid = ? AND reason_code = 'BAD_GPS_ACCURACY'", [f.staff.uid]));
    await noPunch();

    const fake = await punch({ ...HOTEL_GEO, isMocked: true });
    assert.equal(fake.status, 403);
    assert.equal(fake.body.error, "FAKE_GPS");
    assert.equal(fake.body.message, FAKE_MSG);
    assert.ok(await f.db.first("SELECT id FROM clock_failures WHERE uid = ? AND reason_code = 'FAKE_GPS'", [f.staff.uid]));
    await noPunch();

    const outside = await punch({ lat: FAR_LAT, lng: FAR_LNG, accuracyM: 10 });
    assert.equal(outside.status, 403);
    assert.equal(outside.body.error, "OUTSIDE_GEOFENCE");
    assert.equal(outside.body.message, OUTSIDE_MSG);
    assert.ok(await f.db.first("SELECT id FROM clock_failures WHERE uid = ? AND reason_code = 'OUTSIDE_GEOFENCE'", [f.staff.uid]));
    await noPunch();

    const wifiWrite = await f.db.run(
      "INSERT INTO settings (key, value_json, updated_at) VALUES ('hotel_wifi_ips', ?, ?)",
      [JSON.stringify(["203.0.113.20"]), when.toISOString()],
    );
    assert.equal(wifiWrite.changes, 1);
    const offWifi = await punch(HOTEL_GEO, { "cf-connecting-ip": "198.51.100.7" });
    assert.equal(offWifi.status, 403);
    assert.equal(offWifi.body.error, "NOT_ON_HOTEL_WIFI");
    assert.equal(offWifi.body.message, WIFI_MSG);
    assert.ok(await f.db.first("SELECT id FROM clock_failures WHERE uid = ? AND reason_code = 'NOT_ON_HOTEL_WIFI'", [f.staff.uid]));
    await noPunch();

    const onWifi = await punch(HOTEL_GEO, { "cf-connecting-ip": "203.0.113.20" });
    assert.equal(onWifi.status, 200);
    assert.equal(onWifi.body.ledger.clock_in_time, "09:05");

    const away = await f.call("POST", "/api/attendance/clock", f.tokens.away, { action: "in", geo: {} }, when, { "cf-connecting-ip": "198.51.100.7" });
    assert.equal(away.status, 200);
    assert.ok(away.body.flags.includes("anywhere_exempt"));
  } finally {
    f.sqlite.close();
  }
});

await runTest("ot_in hard-blocks GPS and Wi-Fi failures and does not record the OT punch", async () => {
  const f = await fixture();
  try {
    const day = "2026-12-30";
    const inn = await f.call("POST", "/api/attendance/clock", f.tokens.staff, { action: "in", geo: HOTEL_GEO }, at(day, "09:05"));
    assert.equal(inn.status, 200);
    const out = await f.call("POST", "/api/attendance/clock", f.tokens.staff, { action: "out", geo: HOTEL_GEO }, at(day, "19:05"));
    assert.equal(out.status, 200);
    const created = await f.call("POST", "/api/ot", f.tokens.staff, { workDate: day, startTime: "19:30", endTime: "21:00", reason: "geo" }, at(day, "19:10"));
    assert.equal(created.status, 201);
    const otId = created.body.ot.id;
    await f.db.run("UPDATE ot_requests SET status = 'approved' WHERE id = ?", [otId]);
    const otPunch = (geo, headers = {}) => f.call("POST", "/api/ot/" + otId + "/clock", f.tokens.staff, { action: "ot_in", geo }, at(day, "19:30"), headers);

    const missing = await otPunch({});
    assert.equal(missing.status, 403);
    assert.equal(missing.body.error, "GPS_REQUIRED");
    assert.equal(missing.body.message, GPS_MSG);
    assert.equal((await f.db.first("SELECT ot_clock_in_at FROM ot_requests WHERE id = ?", [otId])).ot_clock_in_at, null);

    const weak = await otPunch({ lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 400 });
    assert.equal(weak.status, 403);
    assert.equal(weak.body.error, "BAD_GPS_ACCURACY");
    assert.equal(weak.body.message, WEAK_MSG);

    const fake = await otPunch({ ...HOTEL_GEO, isMocked: true });
    assert.equal(fake.status, 403);
    assert.equal(fake.body.error, "FAKE_GPS");
    assert.equal(fake.body.message, FAKE_MSG);

    const outside = await otPunch({ lat: FAR_LAT, lng: FAR_LNG, accuracyM: 10 });
    assert.equal(outside.status, 403);
    assert.equal(outside.body.error, "OUTSIDE_GEOFENCE");
    assert.equal(outside.body.message, OUTSIDE_MSG);

    const wifiWrite = await f.db.run(
      "INSERT INTO settings (key, value_json, updated_at) VALUES ('hotel_wifi_ips', ?, ?)",
      [JSON.stringify(["203.0.113.20"]), at(day, "19:30").toISOString()],
    );
    assert.equal(wifiWrite.changes, 1);
    const offWifi = await otPunch(HOTEL_GEO, { "cf-connecting-ip": "198.51.100.7" });
    assert.equal(offWifi.status, 403);
    assert.equal(offWifi.body.error, "NOT_ON_HOTEL_WIFI");
    assert.equal(offWifi.body.message, WIFI_MSG);
    assert.equal((await f.db.first("SELECT ot_clock_in_at FROM ot_requests WHERE id = ?", [otId])).ot_clock_in_at, null);
    assert.ok(await f.db.first("SELECT id FROM clock_failures WHERE uid = ? AND action = 'ot_in' AND reason_code = 'NOT_ON_HOTEL_WIFI'", [f.staff.uid]));

    const ok = await otPunch(HOTEL_GEO, { "cf-connecting-ip": "203.0.113.20" });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.ot.ot_clock_in_at);
  } finally {
    f.sqlite.close();
  }
});

await runTest("clock_out stays allowed and flagged when GPS is missing so staff are not trapped", async () => {
  const f = await fixture();
  try {
    const inn = await f.call("POST", "/api/attendance/clock", f.tokens.staff, { action: "in", geo: HOTEL_GEO }, at("2026-12-30", "09:05"));
    assert.equal(inn.status, 200);
    const out = await f.call("POST", "/api/attendance/clock", f.tokens.staff, { action: "out", geo: {} }, at("2026-12-30", "19:05"));
    assert.equal(out.status, 200);
    assert.equal(out.body.gpsFlagged, true);
    assert.ok(await f.db.first("SELECT id FROM clock_failures WHERE uid = ? AND action = 'out' AND reason_code = 'GPS_REQUIRED'", [f.staff.uid]));
    const row = await f.db.first("SELECT clock_out_at FROM attendance_daily_ledger WHERE uid = ?", [f.staff.uid]);
    assert.ok(row?.clock_out_at);
  } finally {
    f.sqlite.close();
  }
});

const failed = results.filter((r) => !r.pass);
console.log("TOTAL", results.length, "PASS", results.length - failed.length, "FAIL", failed.length);
if (failed.length) process.exitCode = 1;
