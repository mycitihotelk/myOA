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
const tmpDir = path.join(root, "tests", ".add-new-user-modal");
fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });

const entry = path.join(tmpDir, "entry.tsx");
fs.writeFileSync(entry, `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { createInitialState, STAFF_PROFILES } from "../../web/src/data";
import { createStaffAppState } from "../../web/src/staffData";
import { AdminSettingsWizard } from "../../web/src/screens/AdminSettingsWizard";
import { APP_CSS } from "../../web/src/styles";

function Harness() {
  const [state, setState] = useState(() => createInitialState());
  const [sa, setSa] = useState(() => createStaffAppState());
  const setSaSafe = (updater) => {
    if (window.__failAddUser) throw new Error("forced add failure");
    setSa(updater);
  };
  return React.createElement(AdminSettingsWizard, {
    state,
    setState,
    sa,
    setSa: setSaSafe,
    staff: STAFF_PROFILES.admin,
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
    console.info("add-new-user-modal skipped chrome lookup miss", { candidates });
    throw new Error("Chrome is required to run Add New User modal tests");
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
      console.info("add-new-user-modal chrome version failed", { status: r.status });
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
      if (document.querySelector("[data-testid='admin-settings-tile-roles']")) return resolve(true);
      if (Date.now() - start > 8000) return reject(new Error("Admin settings tiles did not render"));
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

const helpers = `
  const waitFor = (sel, timeout = 4000) => new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      const el = document.querySelector(sel);
      if (el) return resolve(el);
      if (Date.now() - start > timeout) return reject(new Error("missing " + sel));
      setTimeout(tick, 40);
    };
    tick();
  });
  const fill = (sel, value) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error("missing field " + sel);
    const proto = el.tagName === "SELECT" ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
`;

await withPage(async ({ evaluate }) => {
  await evaluate(`document.querySelector("[data-testid='admin-settings-tile-roles'] button").click()`);
  await evaluate(`new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (document.querySelector("[data-testid='users-table']") && document.querySelector("[data-testid='add-new-user-pill']")) return resolve(true);
      if (Date.now() - start > 4000) return reject(new Error("Staff directory did not render"));
      setTimeout(tick, 40);
    };
    tick();
  })`);

  await runTest("Add New User form stays closed until the pill opens the modal", async () => {
    const closed = await evaluate(`({
      pill: document.querySelector("[data-testid='add-new-user-pill']") && document.querySelector("[data-testid='add-new-user-pill']").textContent.trim(),
      modal: !!document.querySelector("[data-testid='add-new-user-modal']"),
      form: !!document.querySelector("[data-testid='new-staff-nickname']"),
      table: !!document.querySelector("[data-testid='users-table']"),
    })`);
    assert.equal(closed.pill, "Add New User");
    assert.equal(closed.modal, false);
    assert.equal(closed.form, false);
    assert.equal(closed.table, true);
  });

  await runTest("pill opens the existing Add New User fields in a scrollable modal", async () => {
    await evaluate(`document.querySelector("[data-testid='add-new-user-pill']").click()`);
    const opened = await evaluate(`(() => {
      const modal = document.querySelector("[data-testid='add-new-user-modal']");
      const card = document.querySelector("[data-testid='add-new-user-form']");
      return {
        modal: !!modal,
        dialog: modal && modal.getAttribute("role") === "dialog",
        cardClass: card && card.className,
        overflow: card && getComputedStyle(card).overflowY,
        nickname: !!document.querySelector("[data-testid='new-staff-nickname']"),
        mobile: !!document.querySelector("[data-testid='new-staff-mobile']"),
        email: !!document.querySelector("[data-testid='new-staff-email']"),
        start: !!document.querySelector("[data-testid='new-staff-start-date']"),
        gender: !!document.querySelector("[data-testid='new-staff-gender']"),
        roles: !!document.querySelector("[data-testid='add-user-roles-group']"),
        submit: document.querySelector("[data-testid='add-new-user-submit']") && document.querySelector("[data-testid='add-new-user-submit']").textContent.trim(),
        close: !!document.querySelector("[data-testid='add-new-user-close']"),
        cancel: !!document.querySelector("[data-testid='add-new-user-cancel']"),
      };
    })()`);
    assert.equal(opened.modal, true);
    assert.equal(opened.dialog, true);
    assert.match(opened.cardClass, /modal-card/);
    assert.equal(opened.overflow, "auto");
    assert.equal(opened.nickname, true);
    assert.equal(opened.mobile, true);
    assert.equal(opened.email, true);
    assert.equal(opened.start, true);
    assert.equal(opened.gender, true);
    assert.equal(opened.roles, true);
    assert.equal(opened.submit, "+ Add Staff Manually");
    assert.equal(opened.close, true);
    assert.equal(opened.cancel, true);
  });

  await runTest("Cancel, close, Escape, and backdrop dismiss the modal", async () => {
    await evaluate(`document.querySelector("[data-testid='add-new-user-cancel']").click()`);
    assert.equal(await evaluate(`!!document.querySelector("[data-testid='add-new-user-modal']")`), false);
    await evaluate(`document.querySelector("[data-testid='add-new-user-pill']").click()`);
    await evaluate(`document.querySelector("[data-testid='add-new-user-close']").click()`);
    assert.equal(await evaluate(`!!document.querySelector("[data-testid='add-new-user-modal']")`), false);
    await evaluate(`document.querySelector("[data-testid='add-new-user-pill']").click()`);
    await evaluate(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    assert.equal(await evaluate(`!!document.querySelector("[data-testid='add-new-user-modal']")`), false);
    await evaluate(`document.querySelector("[data-testid='add-new-user-pill']").click()`);
    await evaluate(`document.querySelector("[data-testid='add-new-user-modal']").click()`);
    assert.equal(await evaluate(`!!document.querySelector("[data-testid='add-new-user-modal']")`), false);
  });

  await runTest("failed submit keeps the modal open with the error message", async () => {
    await evaluate(`window.__failAddUser = true`);
    await evaluate(`document.querySelector("[data-testid='add-new-user-pill']").click()`);
    await evaluate(`(() => { ${helpers}
      fill("input[placeholder='Staff Code (e.g. MC-0025)']", "MC-0099");
      fill("input[placeholder='Full Name']", "Modal Fail User");
      fill("[data-testid='new-staff-mobile']", "0191234099");
    })()`);
    await evaluate(`document.querySelector("[data-testid='add-new-user-submit']").click()`);
    const failed = await evaluate(`({
      modal: !!document.querySelector("[data-testid='add-new-user-modal']"),
      error: document.querySelector("[data-testid='add-new-user-error']") && document.querySelector("[data-testid='add-new-user-error']").textContent,
    })`);
    assert.equal(failed.modal, true);
    assert.match(String(failed.error || ""), /forced add failure/);
    await evaluate(`window.__failAddUser = false`);
    await evaluate(`document.querySelector("[data-testid='add-new-user-cancel']").click()`);
  });

  await runTest("successful create closes the modal and adds the staff row", async () => {
    await evaluate(`document.querySelector("[data-testid='add-new-user-pill']").click()`);
    await evaluate(`(() => { ${helpers}
      fill("input[placeholder='Staff Code (e.g. MC-0025)']", "MC-0098");
      fill("input[placeholder='Full Name']", "Modal Success User");
      fill("[data-testid='new-staff-nickname']", "ModalUser");
      fill("[data-testid='new-staff-mobile']", "0191234098");
      fill("[data-testid='new-staff-email']", "modal.user@myciti.test");
    })()`);
    await evaluate(`document.querySelector("[data-testid='add-new-user-submit']").click()`);
    const created = await evaluate(`({
      modal: !!document.querySelector("[data-testid='add-new-user-modal']"),
      row: Array.from(document.querySelectorAll("[data-testid='users-table'] [data-testid^='user-row-']")).some((row) => row.textContent.includes("MC-0098") && row.textContent.includes("Modal Success User")),
    })`);
    assert.equal(created.modal, false);
    assert.equal(created.row, true);
  });

  await runTest("staff rows stay compact and Edit opens the Edit Staff modal with existing fields", async () => {
    const rowId = await evaluate(`(() => {
      const row = document.querySelector("[data-testid='users-table'] [data-testid^='user-row-']");
      return row ? row.getAttribute("data-testid").replace("user-row-", "") : "";
    })()`);
    assert.ok(rowId, "expected a staff row");
    const compact = await evaluate(`(() => {
      const row = document.querySelector("[data-testid='user-row-${rowId}']");
      const code = document.querySelector("[data-testid='user-code-${rowId}']");
      const actions = Array.from(row.querySelectorAll(".ud-actions .btn"));
      return {
        nicknameInput: !!row.querySelector("[data-testid='nickname-input-${rowId}']"),
        alField: !!row.querySelector("[data-testid='al-entitled-${rowId}']"),
        otCheck: !!row.querySelector("[data-testid='can-claim-ot-${rowId}']"),
        resign: !!row.querySelector("[data-testid='resign-date-${rowId}']"),
        edit: !!document.querySelector("[data-testid='edit-staff-${rowId}']"),
        codeNowrap: code && getComputedStyle(code).whiteSpace,
        actionNowrap: actions.length > 0 && actions.every((btn) => getComputedStyle(btn).whiteSpace === "nowrap"),
        actionLabels: actions.map((btn) => btn.textContent.trim()),
      };
    })()`);
    assert.equal(compact.nicknameInput, false);
    assert.equal(compact.alField, false);
    assert.equal(compact.otCheck, false);
    assert.equal(compact.resign, false);
    assert.equal(compact.edit, true);
    assert.equal(compact.codeNowrap, "nowrap");
    assert.equal(compact.actionNowrap, true);
    assert.ok(compact.actionLabels.includes("Edit"));
    assert.ok(compact.actionLabels.includes("Edit Roles"));
    await evaluate(`document.querySelector("[data-testid='edit-staff-${rowId}']").click()`);
    const opened = await evaluate(`(() => {
      const modal = document.querySelector("[data-testid='edit-staff-modal']");
      const card = document.querySelector("[data-testid='edit-staff-form']");
      return {
        modal: !!modal,
        dialog: modal && modal.getAttribute("role") === "dialog",
        cardClass: card && card.className,
        overflow: card && getComputedStyle(card).overflowY,
        nickname: !!document.querySelector("[data-testid='nickname-input-${rowId}']"),
        mobile: !!document.querySelector("[data-testid='edit-staff-mobile']"),
        email: !!document.querySelector("[data-testid='edit-staff-email']"),
        invite: !!document.querySelector("[data-testid='edit-staff-invite-whatsapp']"),
        reset: !!document.querySelector("[data-testid='edit-staff-password-reset']"),
        saveNick: !!document.querySelector("[data-testid='nickname-save-${rowId}']"),
        al: !!document.querySelector("[data-testid='al-entitled-${rowId}']"),
        gender: !!document.querySelector("[data-testid='gender-${rowId}']"),
        start: !!document.querySelector("[data-testid='start-date-${rowId}']"),
        leave: !!document.querySelector("[data-testid='leave-2027-${rowId}']"),
        ot: !!document.querySelector("[data-testid='can-claim-ot-${rowId}']"),
        resign: !!document.querySelector("[data-testid='resign-date-${rowId}']"),
        close: !!document.querySelector("[data-testid='edit-staff-close']"),
        cancel: !!document.querySelector("[data-testid='edit-staff-cancel']"),
      };
    })()`);
    assert.equal(opened.modal, true);
    assert.equal(opened.dialog, true);
    assert.match(opened.cardClass, /modal-card/);
    assert.equal(opened.overflow, "auto");
    assert.equal(opened.nickname, true);
    assert.equal(opened.mobile, true);
    assert.equal(opened.email, true);
    assert.equal(opened.invite, true);
    assert.equal(opened.reset, true);
    assert.equal(opened.saveNick, true);
    assert.equal(opened.al, true);
    assert.equal(opened.gender, true);
    assert.equal(opened.start, true);
    assert.equal(opened.leave, true);
    assert.equal(opened.ot, true);
    assert.equal(opened.resign, true);
    assert.equal(opened.close, true);
    assert.equal(opened.cancel, true);
    await evaluate(`document.querySelector("[data-testid='edit-staff-cancel']").click()`);
    assert.equal(await evaluate(`!!document.querySelector("[data-testid='edit-staff-modal']")`), false);
  });
});

const failed = results.filter((r) => !r.pass);
console.log("add-new-user-modal: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
fs.rmSync(tmpDir, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
