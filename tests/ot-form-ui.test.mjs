import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { createUserProfile, loginWithMobile } from "../server/src/auth.ts";
import { openMigratedSqlite } from "../server/src/local-server.ts";
import { handleRequest } from "../server/src/router.ts";
import { upsertShift } from "../server/src/rosters.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");
const tmpDir = path.join(root, "tests", ".ot-form-ui");
fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });

const NOW = new Date("2026-12-21T10:00:00.000Z");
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

const entry = path.join(tmpDir, "entry.tsx");
fs.writeFileSync(entry, `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { STAFF_PROFILES } from "../../web/src/data";
import { createStaffAppState } from "../../web/src/staffData";
import { OtPanel } from "../../web/src/screens/AttendanceScreens";
import { APP_CSS } from "../../web/src/styles";

function Harness() {
  const [staffSa, setStaffSa] = useState(() => {
    const sa = createStaffAppState();
    return {
      ...sa,
      ots: [
        ...sa.ots,
        {
          id: "ot-planned",
          staffId: "att-0007",
          name: "Siti",
          dept: "Housekeeping",
          date: "2026-12-22",
          start: "18:00",
          end: "20:00",
          hours: 2,
          reason: "Planned banquet cover",
          source: "Staff Apply",
          otType: "advance",
          dayType: "W",
          rateMultiplier: 1.5,
          createdBy: "Siti",
          createdByRole: "staff",
          createdAtMs: Date.now(),
          startMs: Date.now() + 3600000,
          status: "pending_hod",
          hmAutoApproveAtMs: null,
          hmAutoApproved: false,
          hmAck: null,
        },
        {
          id: "ot-emergency",
          staffId: "att-0007",
          name: "Siti",
          dept: "Housekeeping",
          date: "2026-12-21",
          start: "18:00",
          end: "20:00",
          hours: 2,
          reason: "Emergency floor cover",
          source: "Staff Apply",
          otType: "emergency",
          dayType: "W",
          rateMultiplier: 1.5,
          createdBy: "Siti",
          createdByRole: "staff",
          createdAtMs: Date.now(),
          startMs: Date.now() + 1800000,
          status: "pending_hod",
          hmAutoApproveAtMs: null,
          hmAutoApproved: false,
          hmAck: null,
        },
      ],
    };
  });
  const [hodSa, setHodSa] = useState(() => createStaffAppState());
  return React.createElement("div", null,
    React.createElement("div", { "data-testid": "ot-staff" },
      React.createElement(OtPanel, {
        sa: staffSa,
        setSa: setStaffSa,
        staff: STAFF_PROFILES.attendant,
        onToast: () => {},
        viewMode: "personal",
      }),
    ),
    React.createElement("div", { "data-testid": "ot-hod" },
      React.createElement(OtPanel, {
        sa: hodSa,
        setSa: setHodSa,
        staff: STAFF_PROFILES.hod,
        onToast: () => {},
        viewMode: "manager",
      }),
    ),
  );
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

const i18nBundle = path.join(tmpDir, "i18n.mjs");
await esbuild.build({
  entryPoints: [path.join(root, "web", "src", "i18nV33.ts")],
  bundle: true,
  format: "esm",
  outfile: i18nBundle,
  logLevel: "error",
});
const { tr } = await import(pathToFileURL(i18nBundle).href + "?t=" + Date.now());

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
    console.info("ot-form-ui skipped chrome lookup miss", { candidates });
    throw new Error("Chrome is required to run OT form UI tests");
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
  const version = await fetch("http://127.0.0.1:" + debugPort + "/json/version").then((r) => {
    if (!r.ok) {
      console.info("ot-form-ui chrome version failed", { status: r.status });
      throw new Error("Chrome version endpoint failed");
    }
    return r.json();
  });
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
      if (document.querySelector("[data-testid='ot-staff']") && document.querySelector("[data-testid='ot-hod']")) return resolve(true);
      if (Date.now() - start > 8000) return reject(new Error("OT form did not render"));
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

function optionTexts(rootSel) {
  return `Array.from(document.querySelectorAll(${JSON.stringify(rootSel)} + " select option")).map((o) => o.textContent.trim())`;
}

await withPage(async ({ evaluate }) => {
  await runTest("staff OT form uses Standard Planned Emergency and hides Day Type & Rate", async () => {
    const snap = await evaluate(`(() => {
      const root = document.querySelector("[data-testid='ot-staff']");
      const text = root.innerText;
      const options = ${optionTexts("[data-testid='ot-staff']")};
      return { text, options };
    })()`);
    assert.ok(snap.text.includes("Apply for Overtime"));
    assert.deepEqual(snap.options.filter((x) => ["Standard", "Planned", "Emergency"].includes(x)), ["Standard", "Planned", "Emergency"]);
    assert.equal(snap.options.includes("Standard / After-Shift OT"), false);
    assert.equal(snap.options.includes("Advance / Planned OT"), false);
    assert.equal(snap.options.includes("Emergency / Replacement Cover OT"), false);
    assert.equal(snap.text.includes("Day Type & Rate"), false);
    assert.equal(/Working Day \(1\.5x\)|Rest Day \(2\.0x\)|Off Day \(1\.5x\)|Public Holiday \(3\.0x\)/.test(snap.options.join(" ")), false);
    assert.ok(snap.text.includes("Standard"));
    assert.ok(snap.text.includes("Planned"));
    assert.ok(snap.text.includes("Emergency"));
    assert.equal(snap.text.includes("Advance / Planned OT"), false);
  });

  await runTest("manager OT form uses Standard Planned Emergency and hides Day Type & Rate", async () => {
    const snap = await evaluate(`(() => {
      const root = document.querySelector("[data-testid='ot-hod']");
      const text = root.innerText;
      const options = ${optionTexts("[data-testid='ot-hod']")};
      return { text, options };
    })()`);
    assert.ok(snap.text.includes("Create OT for Staff"));
    assert.deepEqual(snap.options.filter((x) => ["Standard", "Planned", "Emergency"].includes(x)), ["Standard", "Planned", "Emergency"]);
    assert.equal(snap.text.includes("Day Type & Rate"), false);
    assert.equal(snap.options.includes("Working Day (1.5x)"), false);
    assert.equal(snap.options.includes("Rest Day (2.0x)"), false);
    assert.equal(snap.options.includes("Off Day (1.5x)"), false);
    assert.equal(snap.options.includes("Public Holiday (3.0x)"), false);
    assert.equal(snap.options.includes("Standard / After-Shift OT"), false);
    assert.equal(snap.options.includes("Advance / Planned OT"), false);
    assert.equal(snap.options.includes("Emergency / Replacement Cover OT"), false);
  });
});

await runTest("OT type labels translate in all 8 languages", async () => {
  const langs = ["en", "ms", "hi", "ta", "si", "pa", "ne", "my"];
  for (const lang of langs) {
    for (const key of ["Standard", "Planned", "Emergency"]) {
      const value = tr(lang, key);
      assert.ok(value && String(value).trim(), lang + " missing " + key);
      if (lang !== "en") assert.notEqual(value, "", lang + " empty " + key);
    }
  }
  assert.equal(tr("en", "Standard"), "Standard");
  assert.equal(tr("en", "Planned"), "Planned");
  assert.equal(tr("en", "Emergency"), "Emergency");
  assert.equal(tr("ms", "Standard"), "Standard");
  assert.equal(tr("ms", "Planned"), "Dirancang");
  assert.equal(tr("ms", "Emergency"), "Kecemasan");
});

await runTest("POST /api/ot succeeds and backend calculates day type and rate", async () => {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  try {
    const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, canClaimOt: false, active: true, mustChangePassword: false, anywhere: true };
    const mk = (uid, role, department, extra = {}) =>
      createUserProfile(db, boot, { uid, staffCode: uid, name: extra.name || uid, mobile: extra.mobile, password: "Password!123", role, department, anywhere: true, attendanceStartsFrom: "2023-01-01", ...extra }, NOW);
    const su = await mk("su", "superuser", "", { mobile: "+60128886001" });
    await mk("hr", "hr", "HR", { mobile: "+60128886002" });
    await mk("hod", "hod", "Housekeeping", { mobile: "+60128886003" });
    await mk("hk", "staff", "Housekeeping", { mobile: "+60128886004", name: "Siti Aminah" });
    await upsertShift(db, su, { code: "HK", name: "Morning Shift", department: "Housekeeping", startTime: "08:00", endTime: "17:00", breakMinutes: 60 }, NOW);
    await db.run("UPDATE users SET default_shift_code = 'HK', pattern = 'WWWWWWW' WHERE uid = 'hk'");
    const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
    const tokens = {
      hr: await tokenOf("+60128886002"),
      hod: await tokenOf("+60128886003"),
      hk: await tokenOf("+60128886004"),
    };
    const call = async (method, pathName, token, body) => {
      const r = await handleRequest(db, new Request("https://myoa.local" + pathName, {
        method,
        headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }), {}, NOW);
      const text = await r.text();
      let parsed = null;
      try { parsed = text ? JSON.parse(text) : null; } catch (err) {
        console.info("ot-form-ui json parse failed", { pathName, status: r.status, err: String(err) });
        parsed = { raw: text };
      }
      return { status: r.status, body: parsed };
    };

    const work = await call("POST", "/api/ot", tokens.hk, { workDate: "2026-12-22", startTime: "18:00", endTime: "20:00", reason: "after shift cover", dayType: "PH", multiplier: 3 });
    assert.equal(work.status, 201, JSON.stringify(work.body));
    assert.equal(work.body.ot.day_type, "W");
    assert.equal(Number(work.body.ot.multiplier), 1.5);
    assert.equal(work.body.ot.requested_minutes, 120);

    const draft = await call("POST", "/api/rosters/draft", tokens.hod, { uid: "hk", yearMonth: "2026-12", days: { "2026-12-23": { dayType: "R" } } });
    assert.equal(draft.status, 200, JSON.stringify(draft.body));
    const published = await call("POST", "/api/rosters/publish", tokens.hod, { uids: ["hk"], yearMonth: "2026-12" });
    assert.equal(published.status, 200, JSON.stringify(published.body));
    const rest = await call("POST", "/api/ot", tokens.hk, { workDate: "2026-12-23", startTime: "18:00", endTime: "20:00", reason: "rest day cover" });
    assert.equal(rest.status, 201, JSON.stringify(rest.body));
    assert.equal(rest.body.ot.day_type, "R");
    assert.equal(Number(rest.body.ot.multiplier), 2);

    const holiday = await call("POST", "/api/holidays", tokens.hr, { date: "2026-12-24", name: "Test Holiday" });
    assert.equal(holiday.status, 201, JSON.stringify(holiday.body));
    const ph = await call("POST", "/api/ot", tokens.hk, { workDate: "2026-12-24", startTime: "18:00", endTime: "20:00", reason: "holiday cover", dayType: "W", multiplier: 1.5 });
    assert.equal(ph.status, 201, JSON.stringify(ph.body));
    assert.equal(ph.body.ot.day_type, "PH");
    assert.equal(Number(ph.body.ot.multiplier), 3);
  } finally {
    sqlite.close();
  }
});

const failed = results.filter((r) => !r.pass);
console.log("ot-form-ui: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
if (failed.length) process.exit(1);
fs.rmSync(tmpDir, { recursive: true, force: true });
