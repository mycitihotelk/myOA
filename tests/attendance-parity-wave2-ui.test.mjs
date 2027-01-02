import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");
const tmpDir = path.join(root, "tests", ".attendance-parity-wave2-ui");
fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });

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

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

console.log("\nAttendance parity wave 2 UI\n");

await runTest("multi-staff Bulk Assign and full-team Copy Last Week controls are present", async () => {
  const src = read("web/src/screens/AttendanceScreens.tsx");
  assert.ok(src.includes('data-testid="bulk-assign-staff"'));
  assert.ok(src.includes('data-testid="bulk-assign-select-all"'));
  assert.ok(src.includes('data-testid="bulk-assign-from"'));
  assert.ok(src.includes('data-testid="bulk-assign-to"'));
  assert.ok(src.includes('data-testid="bulk-assign-weekdays"'));
  assert.ok(src.includes("apiBulkAssignRoster"));
  assert.ok(src.includes('data-testid="copy-last-week-scope"'));
  assert.ok(src.includes("Entire department team"));
  assert.ok(src.includes("apiCopyLastWeekRoster"));
});

await runTest("Live Board Check punch badge and Register flagged filter are present", async () => {
  const src = read("web/src/screens/AttendanceScreens.tsx");
  assert.ok(src.includes("Check punch"));
  assert.ok(src.includes('data-testid="flagged-punches-only"'));
  assert.ok(src.includes("gpsFlagged"));
  assert.ok(src.includes("reviewRequired"));
  assert.ok(src.includes('data-testid="month-lock-period"'));
  assert.ok(src.includes('data-testid="month-unlock-reason"'));
});

await runTest("Clock Failure Log fetches real failures and has no Log Test Failure button", async () => {
  const src = read("web/src/screens/V33ParityScreens.tsx");
  const api = read("web/src/apiClient.ts");
  assert.ok(api.includes("apiListClockFailures"));
  assert.ok(api.includes("/api/attendance/failures"));
  assert.ok(src.includes("apiListClockFailures"));
  assert.ok(src.includes('data-testid="clock-failure-log"'));
  assert.equal(src.includes("Log Test Failure"), false);
  assert.ok(src.includes("distanceM"));
});

await runTest("CSV import ignores extra columns and remaps eZee default-shift headers", async () => {
  const outfile = path.join(tmpDir, "import.mjs");
  await esbuild.build({
    entryPoints: [path.join(root, "web", "src", "components", "ImportCsvXlsx.tsx")],
    bundle: true,
    format: "esm",
    outfile,
    logLevel: "error",
    jsx: "automatic",
    nodePaths: [path.join(root, "web", "node_modules")],
  });
  const mod = await import(outfile + "?t=" + Date.now());
  const remapped = mod.remapImportTable(
    ["Employee Code", "Employee Name", "Shift", "Bank", "IC", "Passport", "EPF"],
    [{ "Employee Code": "MC-0007", "Employee Name": "Siti", Shift: "HK-DAY", Bank: "Maybank", IC: "900101", Passport: "A123", EPF: "EPF1" }],
  );
  assert.equal(remapped.headers.includes("staffCode"), true);
  assert.equal(remapped.headers.includes("name"), true);
  assert.equal(remapped.headers.includes("defaultShift"), true);
  assert.equal(remapped.rows[0].staffId, "MC-0007");
  assert.equal(remapped.rows[0].defaultShift, "HK-DAY");
  const src = read("web/src/components/ImportCsvXlsx.tsx");
  assert.equal(src.includes("Unmapped column(s) rejected"), false);
  assert.ok(src.includes("apiUpdateStaffDefaultShift"));
  assert.ok(src.includes("apiUpdateUser"));
  assert.ok(src.includes("Imported "));
});

await runTest("Birthdays admin, Home birthday line, and announcement Sent/Delete are present", async () => {
  const admin = read("web/src/screens/AdminSettingsWizard.tsx");
  const home = read("web/src/App.tsx");
  const ann = read("web/src/screens/V33ParityScreens.tsx");
  assert.ok(admin.includes('data-testid="birthdays-admin"'));
  assert.ok(admin.includes('data-testid="birthday-announcements-toggle"'));
  assert.ok(admin.includes('template="staff_birthdays"'));
  assert.ok(home.includes('data-testid="home-birthday-line"'));
  assert.ok(home.includes("Today's birthdays"));
  assert.ok(ann.includes('data-testid="announcement-sent-list"'));
  assert.ok(ann.includes("apiDeleteAnnouncement"));
  assert.ok(ann.includes('data-testid="announcement-delete"'));
});

await runTest("My Performance rows show actual clock times and status badges", async () => {
  const src = read("web/src/screens/ReportsAndAuditScreens.tsx");
  assert.ok(src.includes("Clock In"));
  assert.ok(src.includes("Clock Out"));
  assert.ok(src.includes('tx("On Time")'));
  assert.ok(src.includes('tx("Upcoming")'));
  assert.ok(src.includes("On shift"));
  const appBundle = path.join(tmpDir, "app.js");
  await esbuild.build({
    entryPoints: [path.join(root, "web", "src", "App.tsx")],
    bundle: true,
    format: "iife",
    jsx: "automatic",
    outfile: appBundle,
    logLevel: "error",
    nodePaths: [path.join(root, "web", "node_modules")],
    define: { "process.env.NODE_ENV": '"development"', "import.meta.env.VITE_API_BASE": '""' },
  });
  fs.writeFileSync(path.join(tmpDir, "index.html"), `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script src="./app.js"></script></body></html>`);
  const chromePath = [process.env.CHROME_PATH, "/usr/local/bin/google-chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => fs.existsSync(p));
  if (!chromePath) {
    console.error("wave2-ui chrome missing");
    throw new Error("Chrome is required to verify My Performance rows");
  }
  const userData = fs.mkdtempSync(path.join(tmpDir, "chrome-"));
  const chrome = spawn(chromePath, ["--headless=new", "--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage", "--remote-debugging-port=0", "--user-data-dir=" + userData, "--window-size=390,844", "about:blank"], { stdio: ["ignore", "pipe", "pipe"] });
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
    console.error("wave2-ui chrome version failed", versionRes.status);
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
  try {
    const { targetId } = await send("Target.createTarget", { url: pathToFileURL(path.join(tmpDir, "index.html")).href });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Runtime.enable", {}, sessionId);
    await send("Page.enable", {}, sessionId);
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
    const evaluate = async (expression) => {
      const out = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (out.exceptionDetails) throw new Error(out.exceptionDetails.text || "evaluate failed");
      return out.result.value;
    };
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector(".tile-card, .quick-tile, [data-testid='login-submit']")) return resolve(true);
        if (Date.now() - start > 10000) return reject(new Error("App did not render"));
        setTimeout(tick, 50);
      };
      tick();
    })`);
    await evaluate(`(() => {
      const btn = document.querySelector("button[aria-label='Switch Role or Test Controls']");
      if (!btn) throw new Error("Switch Role button missing");
      btn.click();
    })()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector(".drawer-panel .role-pill-btn")) return resolve(true);
        if (Date.now() - start > 5000) return reject(new Error("Role drawer did not open"));
        setTimeout(tick, 50);
      };
      tick();
    })`);
    await evaluate(`(() => {
      const pill = [...document.querySelectorAll(".drawer-panel .role-pill-btn")].find((el) => el.innerText.includes("Siti"));
      if (!pill) throw new Error("Siti role pill missing");
      pill.click();
    })()`);
    await evaluate(`new Promise((resolve) => setTimeout(resolve, 250))`);
    await evaluate(`(() => {
      const personal = [...document.querySelectorAll(".bottom-nav button")].find((el) => /Personal|Home/.test(el.innerText));
      if (personal) personal.click();
    })()`);
    await evaluate(`new Promise((resolve) => setTimeout(resolve, 200))`);
    await evaluate(`(() => {
      const tile = [...document.querySelectorAll(".tile-card, .quick-tile")].find((el) => /My Performance/.test(el.innerText));
      if (!tile) throw new Error("My Performance tile missing");
      tile.click();
    })()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid^='performance-day-']")) return resolve(true);
        if (Date.now() - start > 8000) return reject(new Error("My Performance day rows did not render"));
        setTimeout(tick, 50);
      };
      tick();
    })`);
    const view = await evaluate(`(() => {
      const rows = [...document.querySelectorAll("[data-testid^='performance-day-']")].map((el) => ({
        id: el.getAttribute("data-testid"),
        text: el.innerText,
        status: el.querySelector("[data-testid^='performance-status-']")?.innerText || "",
      }));
      const punched = rows.find((r) => /In \\d{2}:\\d{2}/.test(r.text) && /Out \\d{2}:\\d{2}/.test(r.text));
      const today = rows.find((r) => r.id === "performance-day-2026-12-20");
      const future = rows.find((r) => (r.id || "") > "performance-day-2026-12-20");
      return { rows, punched, today, future };
    })()`);
    assert.ok(view.punched, JSON.stringify(view.rows.slice(0, 8)));
    assert.match(view.punched.text, /In \d{2}:\d{2}/);
    assert.match(view.punched.text, /Out \d{2}:\d{2}/);
    assert.match(view.punched.status, /On Time|Late|Early-Out/);
    assert.equal(/\bwork\b/.test(view.punched.status), false);
    assert.ok(view.today, "today row missing");
    assert.match(view.today.text, /In 07:56/);
    assert.match(view.today.text, /On shift/);
    assert.ok(view.future, "future row missing");
    assert.match(view.future.status, /Upcoming/);
  } finally {
    ws.close();
    chrome.kill("SIGKILL");
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

fs.rmSync(tmpDir, { recursive: true, force: true });
const failed = results.filter((r) => !r.pass);
console.log("\nWave2 UI " + (results.length - failed.length) + "/" + results.length + " passed");
if (failed.length) process.exit(1);
