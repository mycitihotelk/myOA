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
const tmpDir = path.join(root, "tests", ".end-shift-check-ui");
fs.mkdirSync(tmpDir, { recursive: true });

const entry = path.join(tmpDir, "entry.tsx");
fs.writeFileSync(entry, `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { createInitialState, STAFF_PROFILES } from "../../web/src/data";
import { EndShiftCheck } from "../../web/src/screens/FloorStores";
import { APP_CSS } from "../../web/src/styles";

function Harness() {
  const [state, setState] = useState(() => {
    const s = createInitialState();
    return {
      ...s,
      floorStores: s.floorStores.map((st) => st.floor === 3 ? {
        ...st,
        endShiftUid: "Siti",
        endShiftName: "Siti",
        dirty: { ...st.dirty, "B.towel": Math.max(1, st.dirty["B.towel"] || 0) },
        stained: { ...st.stained, "P.case": Math.max(1, st.stained["P.case"] || 0) },
      } : st),
    };
  });
  return React.createElement(EndShiftCheck, {
    state,
    setState,
    staff: { ...STAFF_PROFILES.attendant, id: "Siti" },
    onToast: () => {},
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
    console.info("end-shift-check-ui skipped chrome lookup miss", { candidates });
    throw new Error("Chrome is required to run End Shift UI tests");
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
      console.info("end-shift-check-ui chrome version failed", { status: r.status });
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
      if (document.querySelector("[data-testid='end-shift-check']")) return resolve(true);
      if (Date.now() - start > 8000) return reject(new Error("End Shift screen did not render"));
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

await withPage(async ({ evaluate }) => {
  await runTest("steppers decrement and increment counted quantity and recalculate variance", async () => {
    const item = await evaluate(`(() => {
      const row = document.querySelector("[data-testid='end-shift-clean'] [data-testid^='end-shift-row-clean-']");
      if (!row) return null;
      const id = row.getAttribute("data-testid").replace("end-shift-row-clean-", "");
      return { id, qty: Number(document.querySelector("[data-testid='end-shift-qty-clean-" + id + "']").value), variance: document.querySelector("[data-testid='end-shift-var-clean-" + id + "']").textContent };
    })()`);
    assert.ok(item && item.id, "expected a visible clean item");
    const startQty = item.qty;
    await evaluate(`document.querySelector("[data-testid='end-shift-inc-clean-${item.id}']").click()`);
    const afterInc = await evaluate(`({
      qty: Number(document.querySelector("[data-testid='end-shift-qty-clean-${item.id}']").value),
      variance: document.querySelector("[data-testid='end-shift-var-clean-${item.id}']").textContent,
      summary: document.querySelector("[data-testid='end-shift-variance']").innerText,
    })`);
    assert.equal(afterInc.qty, startQty + 1);
    assert.equal(afterInc.variance, "+1");
    assert.match(afterInc.summary, /Variance found/);
    await evaluate(`document.querySelector("[data-testid='end-shift-dec-clean-${item.id}']").click()`);
    const afterDec = await evaluate(`({
      qty: Number(document.querySelector("[data-testid='end-shift-qty-clean-${item.id}']").value),
      variance: document.querySelector("[data-testid='end-shift-var-clean-${item.id}']").textContent,
    })`);
    assert.equal(afterDec.qty, startQty);
    assert.equal(afterDec.variance, "0");
    for (let i = 0; i < startQty + 2; i++) {
      await evaluate(`document.querySelector("[data-testid='end-shift-dec-clean-${item.id}']").click()`);
    }
    const floored = await evaluate(`Number(document.querySelector("[data-testid='end-shift-qty-clean-${item.id}']").value)`);
    assert.equal(floored, 0);
    await evaluate(`(() => {
      const input = document.querySelector("[data-testid='end-shift-qty-clean-${item.id}']");
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(input, String(${startQty}));
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    const typed = await evaluate(`Number(document.querySelector("[data-testid='end-shift-qty-clean-${item.id}']").value)`);
    assert.equal(typed, startQty);
  });

  await runTest("checkboxes sit to the right of the variance pill on every visible item", async () => {
    const report = await evaluate(`(() => {
      const cats = ["clean", "dirty", "stained"];
      const rows = [];
      for (const cat of cats) {
        for (const row of document.querySelectorAll("[data-testid='end-shift-" + cat + "'] [data-testid^='end-shift-row-']")) {
          const pill = row.querySelector("[data-testid^='end-shift-var-']");
          const box = row.querySelector("input[type='checkbox']");
          const after = !!(pill && box && (pill.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING));
          rows.push({
            cat,
            id: row.getAttribute("data-testid"),
            hasPill: !!pill,
            hasBox: !!box,
            after,
            label: box ? box.getAttribute("aria-label") : "",
            stepper: !!row.querySelector(".stepper .step-btn"),
          });
        }
      }
      return rows;
    })()`);
    assert.ok(report.length > 0, "expected visible item rows");
    assert.ok(report.some((r) => r.cat === "clean"));
    assert.ok(report.some((r) => r.cat === "dirty"));
    assert.ok(report.some((r) => r.cat === "stained"));
    for (const row of report) {
      assert.equal(row.hasPill, true, row.id + " missing variance pill");
      assert.equal(row.hasBox, true, row.id + " missing checkbox");
      assert.equal(row.after, true, row.id + " checkbox is not to the right of variance");
      assert.equal(row.stepper, true, row.id + " missing stepper");
      assert.match(row.label, /^Checked (clean|dirty|stained) /);
    }
  });

  await runTest("submit stays disabled until every visible item is ticked", async () => {
    const start = await evaluate(`({
      disabled: document.querySelector("[data-testid='end-shift-submit']").disabled,
      progress: document.querySelector("[data-testid='end-shift-progress']").innerText,
      boxes: document.querySelectorAll("[data-testid='end-shift-check'] input[type='checkbox']").length,
    })`);
    assert.equal(start.disabled, true);
    assert.match(start.progress, /0 \/ /);
    assert.ok(start.boxes > 0);
    await evaluate(`document.querySelectorAll("[data-testid='end-shift-check'] input[type='checkbox']").forEach((el) => el.click())`);
    const allOn = await evaluate(`({
      disabled: document.querySelector("[data-testid='end-shift-submit']").disabled,
      progress: document.querySelector("[data-testid='end-shift-progress']").innerText,
      checked: [...document.querySelectorAll("[data-testid='end-shift-check'] input[type='checkbox']")].every((el) => el.checked),
    })`);
    assert.equal(allOn.checked, true);
    assert.equal(allOn.disabled, false);
    assert.match(allOn.progress, new RegExp(start.boxes + " / " + start.boxes));
    await evaluate(`document.querySelector("[data-testid='end-shift-check'] input[type='checkbox']").click()`);
    const oneOff = await evaluate(`document.querySelector("[data-testid='end-shift-submit']").disabled`);
    assert.equal(oneOff, true);
    await evaluate(`document.querySelector("[data-testid='end-shift-check'] input[type='checkbox']").click()`);
    const restored = await evaluate(`document.querySelector("[data-testid='end-shift-submit']").disabled`);
    assert.equal(restored, false);
  });

  await runTest("variance still requires a note after every item is ticked", async () => {
    const item = await evaluate(`document.querySelector("[data-testid='end-shift-clean'] [data-testid^='end-shift-inc-']").getAttribute("data-testid")`);
    await evaluate(`document.querySelector("[data-testid='${item}']").click()`);
    const blocked = await evaluate(`document.querySelector("[data-testid='end-shift-submit']").disabled`);
    assert.equal(blocked, true);
    await evaluate(`(() => {
      const area = document.querySelector("[data-testid='end-shift-check'] textarea");
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
      setter.call(area, "One extra found");
      area.dispatchEvent(new Event("input", { bubbles: true }));
      area.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    const enabled = await evaluate(`document.querySelector("[data-testid='end-shift-submit']").disabled`);
    assert.equal(enabled, false);
    await evaluate(`document.querySelector("[data-testid='end-shift-check'] input[type='checkbox']").click()`);
    const unticked = await evaluate(`document.querySelector("[data-testid='end-shift-submit']").disabled`);
    assert.equal(unticked, true);
  });
});

fs.rmSync(tmpDir, { recursive: true, force: true });
const fail = results.filter((r) => !r.pass).length;
console.log("end-shift-check-ui: " + (results.length - fail) + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
