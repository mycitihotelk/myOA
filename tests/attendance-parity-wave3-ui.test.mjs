import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");
const tmpDir = path.join(root, "tests", ".attendance-parity-wave3-ui");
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

function malaysiaYear() {
  return Number(new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 4));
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
    console.error("wave3-ui chrome missing", { candidates });
    throw new Error("Chrome is required to run Wave 3 UI tests");
  }
  return found;
}

async function withPage(htmlFile, fn) {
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
    console.error("wave3-ui chrome version failed", { status: versionRes.status });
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
  const { targetId } = await send("Target.createTarget", { url: pathToFileURL(htmlFile).href });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Runtime.enable", {}, sessionId);
  await send("Page.enable", {}, sessionId);
  const evaluate = async (expression) => {
    const out = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.text || "evaluate failed");
    return out.result.value;
  };
  try {
    await new Promise((r) => setTimeout(r, 800));
    await fn({ evaluate });
  } finally {
    ws.close();
    chrome.kill("SIGKILL");
  }
}

async function bundle(entrySource, outfile) {
  const entry = path.join(tmpDir, "entry-" + path.basename(outfile, ".js") + ".tsx");
  fs.writeFileSync(entry, entrySource);
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: "iife",
    jsx: "automatic",
    outfile,
    logLevel: "error",
    nodePaths: [path.join(root, "web", "node_modules")],
    define: { "process.env.NODE_ENV": '"development"' },
    absWorkingDir: tmpDir,
  });
  const html = path.join(tmpDir, path.basename(outfile, ".js") + ".html");
  fs.writeFileSync(html, `<!doctype html><html><body><div id="root"></div><script src="./${path.basename(outfile)}"></script></body></html>`);
  return html;
}

console.log("\nAttendance parity wave 3 UI\n");

await runTest("Leave header subtitle is empty and source no longer injects AL carried-forward text", async () => {
  const app = read("web/src/App.tsx");
  assert.ok(app.includes('{ ...SCREEN_META.leave, sub: "" }'));
  assert.equal(app.includes("leaveHeaderSubtitle(sa, meId)"), false);
  assert.equal(app.includes("AL for 2027"), false);
});

await runTest("Leave Taken year pills hide older years and keep independent totals", async () => {
  const currentYear = malaysiaYear();
  const lastYear = currentYear - 1;
  const olderYear = currentYear - 2;
  const html = await bundle(`
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { STAFF_PROFILES } from "../../web/src/data";
import { createStaffAppState } from "../../web/src/staffData";
import { LeaveModuleScreen } from "../../web/src/screens/LeaveModuleScreen";
import { createInitialState } from "../../web/src/data";
import { APP_CSS } from "../../web/src/styles";

function Harness() {
    const staff = STAFF_PROFILES.attendant;
  const [sa, setSa] = useState(() => {
    const base = createStaffAppState();
    const phoneDigits = (staff.phone || "").replace(/[^0-9]/g, "");
    const me = (base.people.find((p) => (p.phone || "").replace(/[^0-9]/g, "") === phoneDigits) || {}).id || "att-0007";
    return {
      ...base,
      leaves: [
        { id: "lv-cur", staffId: me, name: "A", dept: "Housekeeping", type: "Annual", from: "${currentYear}-01-01", to: "${currentYear}-01-01", days: 1, halfDay: "Full Day", reason: "current", status: "Approved" },
        { id: "lv-last", staffId: me, name: "A", dept: "Housekeeping", type: "Annual", from: "${lastYear}-06-01", to: "${lastYear}-06-02", days: 2, halfDay: "Full Day", reason: "last", status: "Approved" },
        { id: "lv-old", staffId: me, name: "A", dept: "Housekeeping", type: "Annual", from: "${olderYear}-06-01", to: "${olderYear}-06-01", days: 4, halfDay: "Full Day", reason: "old-year", status: "Approved" },
      ],
    };
  });
  const [state, setState] = useState(() => createInitialState());
  return React.createElement(LeaveModuleScreen, { sa, setSa, state, setState, staff, onToast: () => {} });
}
const style = document.createElement("style");
style.textContent = APP_CSS;
document.head.appendChild(style);
createRoot(document.getElementById("root")).render(React.createElement(Harness));
`, path.join(tmpDir, "leave.js"));
  await withPage(html, async ({ evaluate }) => {
    const currentBtn = await evaluate(`document.querySelector('[data-testid="leave-taken-year-current"]')?.innerText || ""`);
    const lastBtn = await evaluate(`document.querySelector('[data-testid="leave-taken-year-last"]')?.innerText || ""`);
    const takenText = await evaluate(`document.querySelector('[data-testid="leave-taken"]')?.innerText || ""`);
    assert.match(currentBtn, new RegExp(String(currentYear)));
    assert.match(lastBtn, new RegExp(String(lastYear)));
    assert.equal(takenText.includes("old-year"), false);
    assert.equal(takenText.includes(String(olderYear) + "-06-01"), false);
    await evaluate(`document.querySelector('[data-testid="leave-taken-year-last"]').click()`);
    await new Promise((r) => setTimeout(r, 100));
    const afterLast = await evaluate(`document.querySelector('[data-testid="leave-taken"]')?.innerText || ""`);
    assert.ok(afterLast.includes("last") || afterLast.includes(String(lastYear)));
    assert.equal(afterLast.includes("old-year"), false);
  });
});

await runTest("Manage Shifts shows half day, night allowance, colour and paid hours preview", async () => {
  const html = await bundle(`
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { STAFF_PROFILES } from "../../web/src/data";
import { createStaffAppState } from "../../web/src/staffData";
import { ManageShiftsPanel } from "../../web/src/components/ManageShiftsPanel";
import { APP_CSS } from "../../web/src/styles";

function Harness() {
  const [sa, setSa] = useState(() => createStaffAppState());
  const staff = STAFF_PROFILES.hm;
  return React.createElement(ManageShiftsPanel, { sa, setSa, staff, onToast: () => {} });
}
const style = document.createElement("style");
style.textContent = APP_CSS;
document.head.appendChild(style);
createRoot(document.getElementById("root")).render(React.createElement(Harness));
`, path.join(tmpDir, "shifts.js"));
  await withPage(html, async ({ evaluate }) => {
    await evaluate(`document.querySelector('[data-testid="shift-add-btn"]').click()`);
    await new Promise((r) => setTimeout(r, 150));
    const half = await evaluate(`Boolean(document.querySelector('[data-testid="shift-form-half-day"]'))`);
    const night = await evaluate(`Boolean(document.querySelector('[data-testid="shift-form-night-allowance"]'))`);
    const color = await evaluate(`Boolean(document.querySelector('[data-testid="shift-form-color"]'))`);
    const paid = await evaluate(`document.querySelector('[data-testid="shift-form-paid-hours"]')?.innerText || ""`);
    assert.equal(half, true);
    assert.equal(night, true);
    assert.equal(color, true);
    assert.match(paid, /Paid hours preview/);
    assert.match(paid, /8/);
  });
});

await runTest("Bulk Attendance Start Date UI renders cleanly", async () => {
  const html = await bundle(`
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { STAFF_PROFILES } from "../../web/src/data";
import { createStaffAppState } from "../../web/src/staffData";
import { V33AdminOpsPanel } from "../../web/src/screens/V33ParityScreens";
import { APP_CSS } from "../../web/src/styles";

function Harness() {
  const [sa, setSa] = useState(() => createStaffAppState());
  const staff = STAFF_PROFILES.admin;
  return React.createElement(V33AdminOpsPanel, { sa, setSa, staff, onToast: () => {} });
}
const style = document.createElement("style");
style.textContent = APP_CSS;
document.head.appendChild(style);
createRoot(document.getElementById("root")).render(React.createElement(Harness));
`, path.join(tmpDir, "bulk.js"));
  await withPage(html, async ({ evaluate }) => {
    const panel = await evaluate(`Boolean(document.querySelector('[data-testid="attendance-start-bulk"]'))`);
    const allMissing = await evaluate(`Boolean(document.querySelector('[data-testid="attendance-start-bulk-all-missing"]'))`);
    const btn = await evaluate(`document.querySelector('[data-testid="attendance-start-bulk-btn"]')?.innerText || ""`);
    assert.equal(panel, true);
    assert.equal(allMissing, true);
    assert.match(btn, /Set from first clock-in/);
  });
});

await runTest("service worker handles push and notification clicks", async () => {
  const sw = read("web/public/sw.js");
  assert.ok(sw.includes('addEventListener("push"'));
  assert.ok(sw.includes('addEventListener("notificationclick"'));
  const home = read("web/src/components/PhoneAlertsBanner.tsx");
  assert.ok(home.includes("Allow phone alerts?"));
  assert.ok(home.includes("/api/push/subscribe") || read("web/src/apiClient.ts").includes("/api/push/subscribe"));
});

const failed = results.filter((r) => !r.pass);
console.log("\nWave3 UI " + (results.length - failed.length) + "/" + results.length + " passed");
if (failed.length) process.exit(1);
