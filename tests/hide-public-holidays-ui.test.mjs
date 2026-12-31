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
const tmpDir = path.join(root, "tests", ".hide-public-holidays-ui");
fs.mkdirSync(tmpDir, { recursive: true });

const flagBundle = path.join(tmpDir, "uiFlags.mjs");
await esbuild.build({
  entryPoints: [path.join(root, "web", "src", "uiFlags.ts")],
  bundle: true,
  format: "esm",
  outfile: flagBundle,
  logLevel: "error",
});
const flags = await import(pathToFileURL(flagBundle).href + "?t=" + Date.now());
assert.equal(flags.SHOW_PUBLIC_HOLIDAYS_UI, false);
assert.equal(typeof flags.publicHolidayDayLabel, "function");
assert.equal(typeof flags.rosterShiftDisplay, "function");
assert.equal(flags.publicHolidayDayLabel("Public Holiday", "3.0x"), "3.0x");
assert.equal(flags.rosterShiftDisplay("ph", "PH · Christmas Day"), "Off");

const leaveBundle = path.join(tmpDir, "leaveDays.mjs");
await esbuild.build({
  entryPoints: [path.join(root, "web", "src", "leaveDays.ts")],
  bundle: true,
  format: "esm",
  outfile: leaveBundle,
  logLevel: "error",
});
const leaveDays = await import(pathToFileURL(leaveBundle).href + "?t=" + Date.now());
assert.equal(typeof leaveDays.countLeaveDays, "function");
const holidays = new Set(["2026-12-25"]);
assert.equal(leaveDays.countLeaveDays("2026-12-24", "2026-12-26", false, "Annual", holidays), 2);
assert.equal(leaveDays.countLeaveDays("2026-12-24", "2026-12-26", false, "Annual", new Set()), 3);

const staffBundle = path.join(tmpDir, "staffHoliday.mjs");
await esbuild.build({
  entryPoints: [path.join(root, "web", "src", "staffData.ts")],
  bundle: true,
  format: "esm",
  outfile: staffBundle,
  logLevel: "error",
  jsx: "automatic",
  nodePaths: [path.join(root, "web", "node_modules")],
});
const staffData = await import(pathToFileURL(staffBundle).href + "?t=" + Date.now());
assert.equal(typeof staffData.isStaffPublicHoliday, "function");
assert.equal(typeof staffData.createStaffAppState, "function");
const sa = staffData.createStaffAppState();
assert.ok(Array.isArray(sa.adminCfg.publicHolidays) && sa.adminCfg.publicHolidays.length > 0);
assert.equal(staffData.isStaffPublicHoliday(undefined, "2026-12-25", sa).isPh, true);
assert.equal(staffData.isStaffPublicHoliday(undefined, "2026-12-25", sa).name, "Christmas Day");

assert.equal(fs.existsSync(path.join(root, "server", "src", "holidays.ts")), true);
assert.equal(fs.existsSync(path.join(root, "server", "migrations", "0001_initial.sql")), true);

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
    console.info("hide-public-holidays-ui skipped chrome lookup miss", { candidates });
    throw new Error("Chrome is required to run public holiday UI tests");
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
    console.info("hide-public-holidays-ui chrome version failed", { status: versionRes.status });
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
      if (document.querySelector(".tile-card, .quick-tile, [data-testid='login-submit']")) return resolve(true);
      if (Date.now() - start > 10000) return reject(new Error("App did not render"));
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

function holidayUiHits(text) {
  const needles = [
    "Malaysia National Holidays",
    "Public Holidays",
    "public holidays",
    "National Holiday",
    "Upcoming Holiday",
    "Christmas Day",
    "Read-only national holiday list",
  ];
  return needles.filter((n) => text.includes(n));
}

await withPage(async ({ evaluate }) => {
  await runTest("SHOW_PUBLIC_HOLIDAYS_UI is false", async () => {
    assert.equal(flags.SHOW_PUBLIC_HOLIDAYS_UI, false);
  });

  await runTest("staff home hides the national holidays tile and holiday notices", async () => {
    const snap = await evaluate(`(() => {
      const text = document.body.innerText;
      const tiles = [...document.querySelectorAll(".tile-card, .quick-tile")].map((el) => el.innerText);
      return { text, tiles, holidayTile: tiles.some((t) => /Malaysia National Holidays|Public Holiday/i.test(t)) };
    })()`);
    assert.equal(snap.holidayTile, false, "holiday tile still visible: " + snap.tiles.join(" | "));
    assert.deepEqual(holidayUiHits(snap.text), []);
    assert.match(snap.text, /Leave Application and Status/);
  });

  await runTest("leave apply screen hides public holiday notices and still shows working days", async () => {
    await evaluate(`(() => {
      const tile = [...document.querySelectorAll(".tile-card")].find((el) => /Leave Application and Status/.test(el.innerText));
      if (!tile) throw new Error("Leave tile missing");
      tile.click();
    })()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector("[data-testid='leave-days-preview']")) return resolve(true);
        if (Date.now() - start > 8000) return reject(new Error("Leave apply preview did not render"));
        setTimeout(tick, 50);
      };
      tick();
    })`);
    const snap = await evaluate(`(() => {
      const preview = document.querySelector("[data-testid='leave-days-preview']");
      return { preview: preview ? preview.innerText : "", text: document.body.innerText };
    })()`);
    assert.match(snap.preview, /Working days/);
    assert.equal(/public holiday/i.test(snap.preview), false, snap.preview);
    assert.deepEqual(holidayUiHits(snap.text), []);
    await evaluate(`(() => {
      const tab = [...document.querySelectorAll("button")].find((el) => /Entitlements/.test(el.innerText));
      if (tab) tab.click();
    })()`);
    await evaluate(`new Promise((resolve) => setTimeout(resolve, 150))`);
    const entitlements = await evaluate(`document.body.innerText`);
    assert.equal(/Repl \(PH\)/.test(entitlements), false, entitlements.slice(0, 300));
  });

  await runTest("shift roster calendar hides PH badges and holiday names", async () => {
    await evaluate(`(() => {
      const back = document.querySelector("[data-testid='nav-back-btn']");
      if (back) back.click();
    })()`);
    await evaluate(`new Promise((resolve) => setTimeout(resolve, 200))`);
    await evaluate(`(() => {
      const tile = [...document.querySelectorAll(".tile-card")].find((el) => /Shift & Roster/.test(el.innerText));
      if (!tile) throw new Error("Shift & Roster tile missing");
      tile.click();
    })()`);
    await evaluate(`new Promise((resolve, reject) => {
      const start = Date.now();
      const tick = () => {
        if (document.querySelector(".duty-cal-grid")) return resolve(true);
        if (Date.now() - start > 8000) return reject(new Error("Roster calendar did not render"));
        setTimeout(tick, 50);
      };
      tick();
    })`);
    const snap = await evaluate(`(() => {
      const cal = document.querySelector(".duty-cal-grid");
      const legend = document.querySelector(".duty-legend");
      return {
        cal: cal ? cal.innerText : "",
        legend: legend ? legend.innerText : "",
        text: document.body.innerText,
        phCells: [...document.querySelectorAll(".duty-cal-time")].map((el) => el.textContent).filter((t) => t === "PH" || /^PH/.test(t || "")),
      };
    })()`);
    assert.equal(snap.phCells.length, 0, "PH calendar badges: " + snap.phCells.join(","));
    assert.equal(/\bPH\b/.test(snap.cal), false, snap.cal);
    assert.equal(/holiday/i.test(snap.legend), false, snap.legend);
    assert.deepEqual(holidayUiHits(snap.text), []);
  });

  await runTest("every role home hides national holiday tiles and notices", async () => {
    const roles = ["Siti", "Yuva", "Nurul", "Farah", "Amir", "Zainab", "Hafiz", "Aina", "Harvinder", "Irfan"];
    for (const name of roles) {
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
      await evaluate(`new Promise((resolve) => setTimeout(resolve, 200))`);
      await evaluate(`(() => {
        const personal = [...document.querySelectorAll(".bottom-nav button")].find((el) => /Personal|Home/.test(el.innerText));
        if (personal) personal.click();
      })()`);
      await evaluate(`new Promise((resolve) => setTimeout(resolve, 150))`);
      const snap = await evaluate(`(() => {
        const tiles = [...document.querySelectorAll(".tile-card, .quick-tile")].map((el) => el.innerText);
        return { text: document.body.innerText, holidayTile: tiles.some((t) => /Malaysia National Holidays|Public Holiday/i.test(t)) };
      })()`);
      assert.equal(snap.holidayTile, false, name + " still sees a holiday tile");
      assert.deepEqual(holidayUiHits(snap.text), [], name + " still sees holiday UI: " + holidayUiHits(snap.text).join(","));
    }
  });

  await runTest("admin settings hides the public holidays management section", async () => {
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
      const pill = [...document.querySelectorAll(".drawer-panel .role-pill-btn")].find((el) => /Irfan/.test(el.innerText));
      if (!pill) throw new Error("Admin role pill missing");
      pill.click();
    })()`);
    await evaluate(`new Promise((resolve) => setTimeout(resolve, 250))`);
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
        if (document.querySelector("[data-testid^='admin-settings-tile-']")) return resolve(true);
        if (Date.now() - start > 8000) return reject(new Error("Admin Settings tiles did not render"));
        setTimeout(tick, 50);
      };
      tick();
    })`);
    const snap = await evaluate(`(() => {
      const tiles = [...document.querySelectorAll("[data-testid^='admin-settings-tile-']")].map((el) => el.getAttribute("data-testid") + ":" + el.innerText);
      return {
        tiles,
        holidaysTile: !!document.querySelector("[data-testid='admin-settings-tile-holidays']"),
        panel: !!document.querySelector("[data-testid='admin-public-holidays-section'], [data-admin-national-holidays], [data-national-holidays]"),
        text: document.body.innerText,
      };
    })()`);
    assert.equal(snap.holidaysTile, false, snap.tiles.join(" | "));
    assert.equal(snap.panel, false);
    assert.equal(/Public Holidays|Malaysia National Holidays/.test(snap.text), false, snap.text.slice(0, 400));
  });
});

const failed = results.filter((r) => !r.pass);
console.log("hide-public-holidays-ui: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
fs.rmSync(tmpDir, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
