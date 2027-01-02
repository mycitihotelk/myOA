import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");
const tmpDir = path.join(root, "tests", ".manage-shifts-ui");
fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });

const entry = path.join(tmpDir, "entry.tsx");
fs.writeFileSync(entry, `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { STAFF_PROFILES } from "../../web/src/data";
import { createStaffAppState } from "../../web/src/staffData";
import { AttendanceHub } from "../../web/src/screens/AttendanceScreens";
import { APP_CSS } from "../../web/src/styles";

function Harness() {
  const [role, setRole] = useState("hod");
  const [sa, setSa] = useState(() => createStaffAppState());
  const staff = STAFF_PROFILES[role];
  window.__setManageRole = (next) => setRole(next);
  window.__manageSa = sa;
  return React.createElement(AttendanceHub, {
    sa,
    setSa,
    staff,
    onToast: () => {},
    tab: "roster",
    setTab: () => {},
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
  absWorkingDir: tmpDir,
});

fs.writeFileSync(path.join(tmpDir, "index.html"), `<!doctype html><html><body><div id="root"></div><script src="./app.js"></script></body></html>`);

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
    console.error("manage-shifts-ui chrome missing", { candidates });
    throw new Error("Chrome is required to run Manage Shifts UI tests");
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
    console.error("manage-shifts-ui chrome version failed", { status: versionRes.status });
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
      if (document.querySelector(".shift-roster-panel")) return resolve(true);
      if (Date.now() - start > 8000) return reject(new Error("Shift and Roster screen did not render"));
      setTimeout(tick, 50);
    };
    tick();
  })`);
  try {
    await fn({ evaluate });
  } finally {
    ws.close();
    chrome.kill("SIGKILL");
  }
}

await withPage(async ({ evaluate }) => {
  await runTest("hod and hm see Manage Shifts while staff does not", async () => {
    await evaluate(`window.__setManageRole("hod")`);
    await evaluate(`new Promise((r) => setTimeout(r, 50))`);
    assert.equal(await evaluate(`Boolean(document.querySelector("[data-testid='manage-shifts-btn']"))`), true);
    await evaluate(`window.__setManageRole("hm")`);
    await evaluate(`new Promise((r) => setTimeout(r, 50))`);
    assert.equal(await evaluate(`Boolean(document.querySelector("[data-testid='manage-shifts-btn']"))`), true);
    await evaluate(`window.__setManageRole("attendant")`);
    await evaluate(`new Promise((r) => setTimeout(r, 50))`);
    assert.equal(await evaluate(`Boolean(document.querySelector("[data-testid='manage-shifts-btn']"))`), false);
  });

  await runTest("hod is locked to own department and hm can manage all departments", async () => {
    await evaluate(`window.__setManageRole("hod")`);
    await evaluate(`new Promise((r) => setTimeout(r, 80))`);
    await evaluate(`document.querySelector("[data-testid='manage-shifts-btn']").click()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='shifts-management']")) return resolve(true);
        if (Date.now() - start > 4000) return reject(new Error("HOD manage shifts panel did not open"));
        setTimeout(tick, 40);
      };
      tick();
    })`);
    assert.equal(await evaluate(`Boolean(document.querySelector("[data-testid='shift-row-HK-DAY']"))`), true);
    assert.equal(await evaluate(`Boolean(document.querySelector("[data-testid='shift-row-FO-DAY']"))`), false);
    await evaluate(`document.querySelector("[data-testid='shift-add-btn']").click()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='shift-form-dept']")) return resolve(true);
        if (Date.now() - start > 4000) return reject(new Error("HOD add shift form did not open"));
        setTimeout(tick, 40);
      };
      tick();
    })`);
    assert.equal(await evaluate(`document.querySelector("[data-testid='shift-form-dept']").disabled`), true);
    assert.equal(await evaluate(`document.querySelector("[data-testid='shift-form-dept']").value`), "Housekeeping");
    await evaluate(`document.querySelector("[data-testid='shift-form-cancel']").click()`);
    await evaluate(`document.querySelector("[data-testid='manage-shifts-close']").click()`);

    await evaluate(`window.__setManageRole("hm")`);
    await evaluate(`new Promise((r) => setTimeout(r, 80))`);
    await evaluate(`document.querySelector("[data-testid='manage-shifts-btn']").click()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='shift-row-FO-DAY']") && document.querySelector("[data-testid='shift-row-HK-DAY']")) return resolve(true);
        if (Date.now() - start > 4000) return reject(new Error("HM manage shifts panel did not show all departments"));
        setTimeout(tick, 40);
      };
      tick();
    })`);
    await evaluate(`document.querySelector("[data-testid='shift-add-btn']").click()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='shift-form-dept']")) return resolve(true);
        if (Date.now() - start > 4000) return reject(new Error("HM add shift form did not open"));
        setTimeout(tick, 40);
      };
      tick();
    })`);
    assert.equal(await evaluate(`document.querySelector("[data-testid='shift-form-dept']").disabled`), false);
    const hmDepts = await evaluate(`Array.from(document.querySelector("[data-testid='shift-form-dept']").options).map((o) => o.value)`);
    assert.equal(hmDepts.includes("Housekeeping"), true);
    assert.equal(hmDepts.includes("Front Office"), true);
    await evaluate(`document.querySelector("[data-testid='shift-form-cancel']").click()`);
    await evaluate(`document.querySelector("[data-testid='manage-shifts-close']").click()`);
  });

  await runTest("creating a shift updates shift definitions in UI state", async () => {
    await evaluate(`window.__setManageRole("hod")`);
    await evaluate(`new Promise((r) => setTimeout(r, 80))`);
    await evaluate(`document.querySelector("[data-testid='manage-shifts-btn']").click()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='shift-add-btn']")) return resolve(true);
        if (Date.now() - start > 4000) return reject(new Error("Manage shifts panel did not open for create"));
        setTimeout(tick, 40);
      };
      tick();
    })`);
    await evaluate(`document.querySelector("[data-testid='shift-add-btn']").click()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='shift-form-code']")) return resolve(true);
        if (Date.now() - start > 4000) return reject(new Error("Add shift form did not open"));
        setTimeout(tick, 40);
      };
      tick();
    })`);
    await evaluate(`
      const setNative = (el, value) => {
        const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, "value");
        desc.set.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };
      setNative(document.querySelector("[data-testid='shift-form-code']"), "HKNEW");
      setNative(document.querySelector("[data-testid='shift-form-name']"), "HK New Shift");
    `);
    await evaluate(`document.querySelector("[data-testid='shift-form-save']").click()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        const codes = (window.__manageSa && window.__manageSa.adminCfg && window.__manageSa.adminCfg.shiftDefs || []).map((s) => s.code);
        if (codes.includes("HKNEW") && document.querySelector("[data-testid='shift-row-HKNEW']")) return resolve(true);
        if (Date.now() - start > 4000) return reject(new Error("New shift did not appear in UI state: " + codes.join(",")));
        setTimeout(tick, 40);
      };
      tick();
    })`);
  });
});

const failed = results.filter((r) => !r.pass);
console.log("manage-shifts-ui: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
process.exit(failed.length ? 1 : 0);
