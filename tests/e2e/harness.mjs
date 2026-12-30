import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const TESTS_DIR = path.resolve(E2E_DIR, "..");
const REPO_ROOT = path.resolve(TESTS_DIR, "..");
const WEB_SRC = path.resolve(REPO_ROOT, "web", "src");
const WEB_DIST = path.resolve(REPO_ROOT, "web", "dist");
const WEB_DIST_PREFIX = WEB_DIST.endsWith(path.sep) ? WEB_DIST : WEB_DIST + path.sep;
const SERVER_SRC = path.resolve(REPO_ROOT, "server", "src");
const WINDOWS_DEPLOY = path.resolve(REPO_ROOT, "windows-deploy");
const WINDOWS_DEPLOY_PREFIX = WINDOWS_DEPLOY.endsWith(path.sep) ? WINDOWS_DEPLOY : WINDOWS_DEPLOY + path.sep;
const SERVER_WINDOWS_SYNC = path.resolve(REPO_ROOT, "server", "windows-sync");
const TMP_DIR = path.resolve(TESTS_DIR, ".tmp-fixtures");
const SCREENSHOT_DIR = path.resolve(TESTS_DIR, ".tmp-screenshots");
const WINDOWS_VERIFY = path.resolve(TESTS_DIR, "verify-windows-deploy.mjs");

function resolveFromRepo(specifier) {
  const searchPaths = [
    E2E_DIR,
    TESTS_DIR,
    REPO_ROOT,
    path.resolve(REPO_ROOT, "web"),
    path.resolve(REPO_ROOT, "server"),
    process.cwd(),
  ];
  try {
    return require.resolve(specifier, { paths: searchPaths });
  } catch (err) {
    throw new Error("Cannot resolve " + specifier + " from this checkout: " + (err && err.message ? err.message : String(err)));
  }
}

export async function createHarness() {
  const { chromium } = require(resolveFromRepo("playwright-core"));
  const ESBUILD_MAIN = resolveFromRepo("esbuild/lib/main.js");
  const ESBUILD_PKG = path.resolve(ESBUILD_MAIN, "..", "..");
  const NODE_MODULES = path.resolve(ESBUILD_PKG, "..");
  const ESBUILD_MAIN_URL = pathToFileURL(ESBUILD_MAIN).href;

  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  const DIST_INDEX = path.resolve(WEB_DIST, "index.html");
  const DIST_APP_JS = path.resolve(WEB_DIST, "app.js");
  if (!fs.existsSync(DIST_INDEX) || !fs.existsSync(DIST_APP_JS)) {
    throw new Error("Missing web/dist build artifacts at " + WEB_DIST + ". Build web/ before running this rig.");
  }
  const PREVIEW_DIR = path.resolve(TMP_DIR, "preview");
  fs.mkdirSync(PREVIEW_DIR, { recursive: true });
  for (const name of fs.readdirSync(WEB_DIST)) {
    fs.copyFileSync(path.join(WEB_DIST, name), path.join(PREVIEW_DIR, name));
  }
  const PREVIEW_HTML = path.resolve(PREVIEW_DIR, "MyCiti-Integrated-Staff-App-Preview.html");
  {
    let previewHtml = fs.readFileSync(path.join(PREVIEW_DIR, "index.html"), "utf8");
    if (!previewHtml.includes('src="/app.js"')) {
      throw new Error("web/dist/index.html is missing the /app.js script tag required to build a file preview.");
    }
    previewHtml = previewHtml
      .replaceAll('href="/', 'href="./')
      .replaceAll('src="/', 'src="./');
    fs.writeFileSync(PREVIEW_HTML, previewHtml);
  }
  const HTML_URL = pathToFileURL(PREVIEW_HTML).href;

  const goodEntCsv = path.join(TMP_DIR, "entitlements_good.csv");
  fs.writeFileSync(goodEntCsv, "staffCode,name,annualTotal,mcTotal,hospTotal,maternityTotal,paternityTotal\nMC-0007,Siti Aminah,16,14,60,98,0\n");
  const badCsv = path.join(TMP_DIR, "bad_columns.csv");
  fs.writeFileSync(badCsv, "wrongCol1,wrongCol2\nfoo,bar\n");

  let passCount = 0, failCount = 0;
  const sectionStats = {};
  function record(section, kind, name, ok, detail = "") {
    if (!sectionStats[section]) sectionStats[section] = { pass: 0, fail: 0 };
    if (ok) { passCount++; sectionStats[section].pass++; }
    else { failCount++; sectionStats[section].fail++; console.log("[FAIL] (" + section + " / " + kind + ") " + name + (detail ? " — " + detail : "")); }
  }

  const chromePath = fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : "";
  if (!chromePath) {
    throw new Error("Chrome executable not found at /usr/bin/google-chrome");
  }
  const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ["--no-sandbox"] });

  async function freshPage(vp = { width: 390, height: 844 }, mobile = true) {
    const ctx = await browser.newContext({ viewport: vp, offline: true, isMobile: mobile, hasTouch: mobile });
    const page = await ctx.newPage();
    page.setDefaultTimeout(5000);
    const consoleErrors = [], pageErrors = [], netErrors = [];
    page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
    page.on("pageerror", (e) => pageErrors.push(e.message));
    page.on("request", (r) => { if (!/^(file|data|blob):/.test(r.url())) netErrors.push(r.url()); });
    await page.goto(HTML_URL);
    await page.waitForTimeout(250);
    return { ctx, page, consoleErrors, pageErrors, netErrors };
  }

  async function checkOverflow(page, label, overflows = []) {
    const ov = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    const hasOv = ov.sw > ov.iw + 1;
    if (hasOv && Array.isArray(overflows)) overflows.push(label + " (" + ov.sw + ">" + ov.iw + ")");
    return hasOv;
  }
  async function openDrawer(page) { await page.locator("button[aria-label='Switch Role or Test Controls']").click(); await page.waitForTimeout(150); }
  async function switchRole(page, name) {
    await openDrawer(page);
    await page.locator(".drawer-panel .role-pill-btn").filter({ has: page.locator("strong", { hasText: new RegExp("^" + name + "$") }) }).first().click();
    await page.waitForTimeout(200);
  }
  async function goHome(page) {
    const personal = page.locator(".bottom-nav button").filter({ hasText: "Personal" }).first();
    if (await personal.isVisible().catch(() => false)) { await personal.click(); await page.waitForTimeout(150); return; }
    const navHome = page.locator(".bottom-nav button").filter({ hasText: "Home" }).first();
    if (await navHome.isVisible().catch(() => false)) { await navHome.click(); await page.waitForTimeout(150); return; }
    await page.locator("button[aria-label='MyCiti Hotel KL Home']").click(); await page.waitForTimeout(150);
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
  async function bodyText(page) { return await page.locator("body").innerText(); }

  const allOverflows = [], allConsoleErrors = [], allPageErrors = [], allNetErrors = [];
  function harvest(label, env) {
    for (const e of env.consoleErrors) allConsoleErrors.push(label + ": " + e);
    for (const e of env.pageErrors) allPageErrors.push(label + ": " + e);
    for (const e of env.netErrors) allNetErrors.push(label + ": " + e);
  }

  async function close() {
    await browser.close();
  }

  function summarize() {
    console.log("\n================ MASTER E2E RIG SUMMARY ================");
    for (const [sec, st] of Object.entries(sectionStats)) console.log("  " + sec + ": " + st.pass + "/" + (st.pass + st.fail));
    console.log("TOTAL CHECKS: " + (passCount + failCount) + " | PASS: " + passCount + " | FAIL: " + failCount);
    console.log("Console errors:", allConsoleErrors.length, allConsoleErrors);
    console.log("Page errors:", allPageErrors.length, allPageErrors);
    console.log("External net requests:", allNetErrors.length, allNetErrors);
    console.log("Horizontal overflows:", allOverflows.length, allOverflows);
    console.log("========================================================");
    if (failCount > 0 || allConsoleErrors.length > 0 || allPageErrors.length > 0 || allNetErrors.length > 0 || allOverflows.length > 0) process.exitCode = 1;
    return { passCount, failCount, sectionStats, allConsoleErrors, allPageErrors, allNetErrors, allOverflows };
  }

  return {
    require,
    REPO_ROOT,
    WEB_SRC,
    WEB_DIST,
    WEB_DIST_PREFIX,
    SERVER_SRC,
    WINDOWS_DEPLOY,
    WINDOWS_DEPLOY_PREFIX,
    SERVER_WINDOWS_SYNC,
    TMP_DIR,
    SCREENSHOT_DIR,
    WINDOWS_VERIFY,
    ESBUILD_PKG,
    NODE_MODULES,
    ESBUILD_MAIN_URL,
    DIST_INDEX,
    HTML_URL,
    goodEntCsv,
    badCsv,
    record,
    browser,
    freshPage,
    checkOverflow,
    openDrawer,
    switchRole,
    goHome,
    clickTile,
    bodyText,
    allOverflows,
    allConsoleErrors,
    allPageErrors,
    allNetErrors,
    harvest,
    close,
    summarize,
  };
}
