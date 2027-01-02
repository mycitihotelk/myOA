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
const tmpDir = path.join(root, "tests", ".staff-shift-manager-ui");
fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });

const appBundle = path.join(tmpDir, "app.js");
await esbuild.build({
  entryPoints: [path.join(root, "web", "src", "App.tsx")],
  bundle: true,
  format: "iife",
  jsx: "automatic",
  outfile: appBundle,
  logLevel: "error",
  nodePaths: [path.join(root, "web", "node_modules")],
  define: {
    "process.env.NODE_ENV": '"development"',
    "import.meta.env.VITE_API_BASE": '""',
  },
});
fs.writeFileSync(path.join(tmpDir, "index.html"), `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script src="./app.js"></script></body></html>`);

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
    console.error("staff-shift-manager-ui chrome missing", { candidates });
    throw new Error("Chrome is required to run Staff Shift Manager UI tests");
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
    "--window-size=390,844",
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
    console.error("staff-shift-manager-ui chrome version failed", { status: versionRes.status });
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
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  try {
    await fn({ evaluate });
  } finally {
    ws.close();
    chrome.kill("SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 150));
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

async function switchRole(evaluate, name) {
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
    const pill = [...document.querySelectorAll(".drawer-panel .role-pill-btn")].find((el) => el.innerText.includes(${JSON.stringify(name)}));
    if (!pill) throw new Error("Role pill missing for " + ${JSON.stringify(name)});
    pill.click();
  })()`);
  await evaluate(`new Promise((resolve) => setTimeout(resolve, 250))`);
  await evaluate(`(() => {
    const personal = [...document.querySelectorAll(".bottom-nav button")].find((el) => /Personal|Home/.test(el.innerText));
    if (personal) personal.click();
  })()`);
  await evaluate(`new Promise((resolve) => setTimeout(resolve, 200))`);
}

async function openAdminSettings(evaluate) {
  await evaluate(`(() => {
    const more = [...document.querySelectorAll(".bottom-nav button")].find((el) => /More/.test(el.innerText));
    if (more) more.click();
  })()`);
  await evaluate(`new Promise((resolve) => setTimeout(resolve, 200))`);
  await evaluate(`(() => {
    const tile = [...document.querySelectorAll(".tile-card, .quick-tile")].find((el) => /Admin Settings/.test(el.innerText));
    if (!tile) throw new Error("Admin Settings tile missing");
    tile.click();
  })()`);
  await evaluate(`new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (document.querySelector("[data-testid^='admin-settings-tile-'], [data-testid='maint-inventory-setup-card']")) return resolve(true);
      if (Date.now() - start > 8000) return reject(new Error("Admin Settings tiles did not render"));
      setTimeout(tick, 50);
    };
    tick();
  })`);
}

await withPage(async ({ evaluate }) => {
  await runTest("hod and hm see Staff Shift Manager monthly team grid while staff does not", async () => {
    await switchRole(evaluate, "Farah");
    const hodHome = await evaluate(`(() => {
      const tiles = [...document.querySelectorAll(".tile-card, .quick-tile")].map((el) => el.innerText);
      return { hasTile: tiles.some((t) => /Staff Shift Manager/.test(t)), tiles };
    })()`);
    assert.equal(hodHome.hasTile, true, hodHome.tiles.join(" | "));
    await evaluate(`(() => {
      const tile = [...document.querySelectorAll(".tile-card, .quick-tile")].find((el) => /Staff Shift Manager/.test(el.innerText));
      if (!tile) throw new Error("HOD Staff Shift Manager tile missing");
      tile.click();
    })()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='staff-shift-grid']")) return resolve(true);
        if (Date.now() - start > 8000) return reject(new Error("HOD staff shift grid did not render"));
        setTimeout(tick, 50);
      };
      tick();
    })`);
    const hodGrid = await evaluate(`(() => {
      const grid = document.querySelector("[data-testid='staff-shift-grid'] .duty-cal-grid");
      const dows = grid ? [...grid.querySelectorAll(".duty-cal-dow")].map((el) => el.innerText) : [];
      const tiles = grid ? [...grid.querySelectorAll("button.duty-cal-day")] : [];
      const pills = [...document.querySelectorAll("[data-testid^='staff-shift-pill-']")].map((el) => {
        const style = getComputedStyle(el);
        return { text: el.innerText.trim(), wrap: style.whiteSpace, width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height };
      });
      const person = document.querySelector("[data-testid='staff-shift-person']");
      return {
        month: document.querySelector("[data-testid='staff-shift-month']")?.textContent || "",
        monthPills: [...document.querySelectorAll("[data-testid^='staff-shift-month-']")].map((el) => el.innerText),
        dows,
        tileCount: tiles.length,
        pills,
        personText: person ? person.options[person.selectedIndex]?.text || "" : "",
        manage: Boolean(document.querySelector("[data-testid='manage-shifts-btn']")),
        locked: Boolean(document.querySelector("[data-testid='staff-shift-dept-locked']")),
        viewport: window.innerWidth,
      };
    })()`);
    assert.match(hodGrid.month, /^\d{4}-\d{2}$/);
    assert.equal(hodGrid.dows.length, 7, hodGrid.dows.join(","));
    assert.equal(hodGrid.tileCount >= 28, true, "tiles=" + hodGrid.tileCount);
    assert.equal(hodGrid.pills.some((p) => p.text === "Siti"), true, hodGrid.pills.map((p) => p.text).join(","));
    assert.equal(hodGrid.pills.every((p) => p.wrap === "nowrap" && p.width > 24 && p.height < 48), true, JSON.stringify(hodGrid.pills));
    assert.equal(hodGrid.manage, true);
    assert.equal(hodGrid.locked, true);
    assert.equal(hodGrid.viewport, 390);

    await switchRole(evaluate, "Harvinder");
    const hmHome = await evaluate(`(() => {
      const tiles = [...document.querySelectorAll(".tile-card, .quick-tile")].map((el) => el.innerText);
      return tiles.some((t) => /Staff Shift Manager/.test(t));
    })()`);
    assert.equal(hmHome, true);
    await evaluate(`(() => {
      const tile = [...document.querySelectorAll(".tile-card, .quick-tile")].find((el) => /Staff Shift Manager/.test(el.innerText));
      if (!tile) throw new Error("HM Staff Shift Manager tile missing");
      tile.click();
    })()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='staff-shift-grid']")) return resolve(true);
        if (Date.now() - start > 8000) return reject(new Error("HM staff shift grid did not render"));
        setTimeout(tick, 50);
      };
      tick();
    })`);

    await switchRole(evaluate, "Siti");
    const staffHome = await evaluate(`(() => {
      const tiles = [...document.querySelectorAll(".tile-card, .quick-tile")].map((el) => el.innerText);
      return { hasTile: tiles.some((t) => /Staff Shift Manager/.test(t)), tiles };
    })()`);
    assert.equal(staffHome.hasTile, false, staffHome.tiles.join(" | "));
  });

  await runTest("7-column Mon-Sun tile calendar renders at 390px without letter-by-letter names", async () => {
    await switchRole(evaluate, "Farah");
    await evaluate(`(() => {
      const tile = [...document.querySelectorAll(".tile-card, .quick-tile")].find((el) => /Staff Shift Manager/.test(el.innerText));
      if (!tile) throw new Error("Staff Shift Manager tile missing");
      tile.click();
    })()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='staff-shift-grid'] .duty-cal-grid")) return resolve(true);
        if (Date.now() - start > 8000) return reject(new Error("Tile calendar did not render"));
        setTimeout(tick, 50);
      };
      tick();
    })`);
    const layout = await evaluate(`(() => {
      const grid = document.querySelector("[data-testid='staff-shift-grid'] .duty-cal-grid");
      const cols = grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length : 0;
      const names = [...document.querySelectorAll("[data-testid^='staff-shift-pill-'], [data-testid='staff-shift-person'] option")].map((el) => el.innerText.trim());
      const letterWrap = names.some((n) => n.includes("\\n") || /^[A-Za-z]$/.test(n));
      return {
        cols,
        names,
        letterWrap,
        width: window.innerWidth,
        legend: document.body.innerText.includes("On Duty") && document.body.innerText.includes("Off Day"),
        monthPills: [...document.querySelectorAll(".month-pill")].map((el) => el.innerText),
      };
    })()`);
    assert.equal(layout.width, 390);
    assert.equal(layout.cols, 7, "columns=" + layout.cols);
    assert.equal(layout.letterWrap, false, layout.names.join("|"));
    assert.equal(layout.legend, true);
    assert.equal(layout.monthPills.length, 3, layout.monthPills.join("|"));
  });

  await runTest("clicking a cell opens the shift picker and saving updates the calendar cell", async () => {
    await switchRole(evaluate, "Farah");
    await evaluate(`(() => {
      const tile = [...document.querySelectorAll(".tile-card, .quick-tile")].find((el) => /Staff Shift Manager/.test(el.innerText));
      if (!tile) throw new Error("Staff Shift Manager tile missing");
      tile.click();
    })()`);
    await evaluate(`(() => {
      const pill = document.querySelector("[data-testid='staff-shift-pill-att-0007']");
      if (pill) pill.click();
      const sel = document.querySelector("[data-testid='staff-shift-person']");
      if (sel) {
        const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
        desc.set.call(sel, "att-0007");
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
    })()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='staff-shift-cell-att-0007-2026-12-21']")) return resolve(true);
        if (Date.now() - start > 8000) return reject(new Error("Staff shift cell did not render"));
        setTimeout(tick, 50);
      };
      tick();
    })`);
    await evaluate(`document.querySelector("[data-testid='staff-shift-cell-att-0007-2026-12-21']").click()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='staff-shift-modal']")) return resolve(true);
        if (Date.now() - start > 4000) return reject(new Error("Shift picker modal did not open"));
        setTimeout(tick, 40);
      };
      tick();
    })`);
    const modal = await evaluate(`(() => {
      const root = document.querySelector("[data-testid='staff-shift-modal']");
      return {
        text: root ? root.innerText : "",
        day: Boolean(document.querySelector("[data-testid='staff-shift-mode-day']")),
        permanent: Boolean(document.querySelector("[data-testid='staff-shift-mode-permanent']")),
        picker: Boolean(document.querySelector("[data-testid='staff-shift-picker']")),
      };
    })()`);
    assert.equal(modal.day, true);
    assert.equal(modal.permanent, true);
    assert.equal(modal.picker, true);
    assert.match(modal.text, /This day only/);
    assert.match(modal.text, /Permanently/);
    await evaluate(`(() => {
      const sel = document.querySelector("[data-testid='staff-shift-picker']");
      const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
      desc.set.call(sel, "HK-NIGHT");
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      document.querySelector("[data-testid='staff-shift-mode-day']").click();
    })()`);
    await evaluate(`document.querySelector("[data-testid='staff-shift-save']").click()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        const cell = document.querySelector("[data-testid='staff-shift-cell-att-0007-2026-12-21']");
        if (cell && /HK-NIGHT/.test(cell.textContent) && !document.querySelector("[data-testid='staff-shift-modal']")) return resolve(true);
        if (Date.now() - start > 4000) return reject(new Error("Calendar cell did not update after save: " + (cell ? cell.textContent : "missing")));
        setTimeout(tick, 40);
      };
      tick();
    })`);
  });

  await runTest("admin lands on guided setup tiles with accurate count and maint manager stays on the list", async () => {
    await switchRole(evaluate, "Irfan");
    await openAdminSettings(evaluate);
    const admin = await evaluate(`(() => {
      const tiles = [...document.querySelectorAll("[data-testid^='admin-settings-tile-']")];
      return {
        count: tiles.length,
        text: document.body.innerText,
        openMaint: Boolean(document.querySelector("[data-testid='admin-settings-tile-maint_inventory']")),
        schema: /View D1 Schema Map/.test(document.body.innerText),
        staleNine: /9 Guided Setup Wizards/.test(document.body.innerText),
      };
    })()`);
    assert.equal(admin.openMaint, true);
    assert.equal(admin.count, 14, "visible admin tiles=" + admin.count);
    assert.equal(admin.staleNine, false, admin.text.slice(0, 400));
    assert.match(admin.text, /14 Guided Setup Wizards/);
    assert.equal(admin.schema, true);
    assert.equal(Boolean(await evaluate(`Boolean(document.querySelector("[data-testid='admin-settings-tile-staff_shift_manager']"))`)), true);

    await switchRole(evaluate, "Hafiz");
    await openAdminSettings(evaluate);
    const maint = await evaluate(`(() => {
      return {
        text: document.body.innerText,
        tiles: [...document.querySelectorAll("[data-testid^='admin-settings-tile-']")].map((el) => el.getAttribute("data-testid")),
        setupCard: Boolean(document.querySelector("[data-testid='maint-inventory-setup-card']")),
        schema: /View D1 Schema Map/.test(document.body.innerText),
        staleNine: /9 Guided Setup Wizards/.test(document.body.innerText),
        openedSection12: /Maintenance Manager Admin Mode Active/.test(document.body.innerText),
      };
    })()`);
    assert.equal(maint.setupCard, true, maint.text.slice(0, 400));
    assert.deepEqual(maint.tiles, ["admin-settings-tile-staff_shift_manager", "admin-settings-tile-shifts", "admin-settings-tile-maint_inventory", "admin-settings-tile-hod_resets"]);
    assert.equal(maint.schema, false);
    assert.equal(maint.staleNine, false);
    assert.equal(maint.openedSection12, false);
    await evaluate(`document.querySelector("[data-testid='admin-settings-tile-staff_shift_manager'] button").click()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='admin-staff-shift-manager'] [data-testid='staff-shift-grid']")) return resolve(true);
        if (Date.now() - start > 8000) return reject(new Error("Maintenance Manager Staff Shift Manager did not render in Admin"));
        setTimeout(tick, 50);
      };
      tick();
    })`);

    await switchRole(evaluate, "Farah");
    await openAdminSettings(evaluate);
    const hodAdmin = await evaluate(`(() => {
      return {
        tiles: [...document.querySelectorAll("[data-testid^='admin-settings-tile-']")].map((el) => el.getAttribute("data-testid")),
        schema: /View D1 Schema Map/.test(document.body.innerText),
        restricted: /Admin Settings Restricted/.test(document.body.innerText),
      };
    })()`);
    assert.equal(hodAdmin.restricted, false, hodAdmin.tiles.join(","));
    assert.deepEqual(hodAdmin.tiles, ["admin-settings-tile-staff_shift_manager", "admin-settings-tile-shifts", "admin-settings-tile-hod_resets"]);
    assert.equal(hodAdmin.schema, false);
    await evaluate(`document.querySelector("[data-testid='admin-settings-tile-staff_shift_manager'] button").click()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='admin-staff-shift-manager'] [data-testid='staff-shift-grid']")) return resolve(true);
        if (Date.now() - start > 8000) return reject(new Error("HOD Staff Shift Manager did not render in Admin"));
        setTimeout(tick, 50);
      };
      tick();
    })`);
  });
});

const failed = results.filter((r) => !r.pass);
console.log("staff-shift-manager-ui: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
try {
  fs.rmSync(tmpDir, { recursive: true, force: true });
} catch (err) {
  console.error("staff-shift-manager-ui cleanup failed", err instanceof Error ? err.message : String(err));
}
process.exit(failed.length ? 1 : 0);
