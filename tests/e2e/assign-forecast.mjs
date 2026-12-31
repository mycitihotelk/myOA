import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "assign-forecast";

export async function run(h) {
  const {
    require,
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
  } = h;
  const SHOW_PUBLIC_HOLIDAYS_UI = /export const SHOW_PUBLIC_HOLIDAYS_UI = true/.test(fs.readFileSync(path.join(WEB_SRC, "uiFlags.ts"), "utf8"));



// ==================== SECTION AO: GR-99 ONLY HK CLEANING STAFF IN HOUSEKEEPING ASSIGNMENT ====================
{
  const SEC_AO = "HK Assignment HK-Only Staff (Sec AO / GR-99)";
  const DIST_AO = WEB_DIST_PREFIX;
  const htmlAO = fs.readFileSync(DIST_AO + "index.html", "utf8");
  const jsAO = fs.readFileSync(DIST_AO + "app.js", "utf8");
  const errsAO = { c: [], p: [], o: [] };
  const BD = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const mkU = (uid, staffCode, name, role, roles, department, active = true) => ({ uid, staffCode, name, mobile: "", email: null, role, roles, department, extraViewDepts: [], anywhere: false, active, mustChangePassword: false, canActAsHm: false });
  const SU1 = mkU("u_harv", null, "HARVINDER SINGH SANTA SINGH", "superuser", [], "");
  const SU2 = mkU("u_iain", null, "IAIN SUPERUSER", "superuser", [], "");
  const ADMIN = mkU("u_hradmin", "HRAdmin", "HR ADMIN PERSON", "admin", [], "HR");
  const YUVA = mkU("u_yuva", "0001", "YUVARAJAH LINGAM", "hod", ["hk_hod", "hr"], "Housekeeping");
  const SHAR = mkU("u_shar", "0025", "SHARIFAH RODZIAH", "hod", [], "Management");
  const HM = mkU("u_hm", "0023", "CHOONG CHEE KEONG", "hm", [], "Management");
  const MGMT_STAFF = mkU("u_syuhada", "0011", "NURUL SYUHADA", "staff", [], "Management");
  const FO = mkU("u_sariba", "0005", "SARIBA AHIL", "staff", [], "Front Office");
  const MNT = mkU("u_badrul", "0007", "BADRUL HISYAM", "staff", [], "Maintenance");
  const ACC = mkU("u_tong", "0015", "TONG LAY HONG", "hod", ["accounts_hod", "hr"], "Accounts");
  const HKSUP = mkU("u_hksup", "0050", "HK SUPERVISOR TEST", "supervisor", [], "Housekeeping");
  const BAL = mkU("u_balraj", "0014", "BALRAJ SINGH", "staff", [], "Housekeeping");
  const CHA = mkU("u_chahat", "0032", "CHAHAT ALI", "staff", [], "Housekeeping");
  const ZAINI = mkU("u_zaini", "0009", "MOHD ZAINI", "staff", [], "Housekeeping");
  const OLD = mkU("u_test01", "TEST01", "TEST HOUSEKEEPING STAFF", "staff", [], "Housekeeping", false);
  const ALL_USERS = [SU1, SU2, ADMIN, YUVA, SHAR, HM, MGMT_STAFF, FO, MNT, ACC, HKSUP, BAL, CHA, ZAINI, OLD];
  const OUTSIDERS = /HARVINDER|IAIN|HR ADMIN|YUVARAJAH|SHARIFAH|CHOONG|NURUL SYUHADA|SARIBA|BADRUL|TONG LAY|HK SUPERVISOR TEST|TEST HOUSEKEEPING/;
  const now = Date.now();
  const ago = (m) => new Date(now - m * 60000).toISOString();
  const room = (n, extra = {}) => ({ room_number: n, floor: Math.floor(Number(n) / 100), room_type: "Superior", occupancy_status: "vacant", cleanliness_status: "dirty", inspection_status: "pending", block_status: "none", maintenance_status: "ok", pms_stay_kind: "departed_today", pms_synced_at: ago(1), ...extra });
  const roomsAO = [
    room("103"),
    room("104", { assigned_to_uid: BAL.uid, assigned_to_name: BAL.name }),
    room("201", { cleanliness_status: "in_progress", assigned_to_uid: CHA.uid, assigned_to_name: CHA.name, task_status: "in_progress", task_started_at: ago(5) }),
  ];
  const ss = (u, role) => ({ uid: u.uid, name: u.name, role: role || u.role, department: u.department, shiftCode: "HK_M3", shiftStart: "09:00", shiftEnd: "18:00", dayType: "W", onShift: true });
  // Deliberately polluted server lists (as if an older/buggy server returned everyone)
  const pollutedShift = [ss(BAL), ss(CHA), ss(YUVA), ss(SU1), ss(SU2), ss(ADMIN), ss(SHAR), ss(HM), ss(MGMT_STAFF), ss(FO), ss(MNT), ss(ACC), ss(HKSUP)];
  const ws = (u, extra = {}) => ({ uid: u.uid, name: u.name, role: u.role, department: u.department, clockedIn: true, status: "Available", night: false, ...extra });
  const pollutedWfStaff = [ws(BAL), ws(CHA), ws(ZAINI), ws(YUVA), ws(SU1), ws(SU2), ws(ADMIN), ws(SHAR), ws(HM), ws(MGMT_STAFF), ws(FO), ws(MNT), ws(ACC), ws(HKSUP)];
  const stores = [1, 2, 3, 4, 5, 6, 7, 8].map((f) => ({ floor: f, name: "Floor " + f + " Linen Store", serviceDate: BD, prepared: false, preparedBy: "", preparedAt: "", prepRooms: [], stocked: {}, toppedUp: {}, taken: {}, returned: {}, dirty: {}, stained: {}, topUps: [], roomLogs: [] }));

  async function aoEnv(vp, user) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: vp.width < 800 });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [], overflows = [];
    page.on("console", (m) => { if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(m.location()?.url || ""))) consoleErrs.push(m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    page.on("request", (r) => { if (!/^(https:\/\/myoa-test\.local\/|data:|blob:)/.test(r.url())) allNetErrors.push("AO: " + r.url()); });
    page.on("dialog", (d) => { consoleErrs.push("unexpected native dialog: " + d.message()); d.dismiss().catch(() => {}); });
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const req = route.request();
      const p = new URL(req.url()).pathname;
      const J = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
      if (p === "/" || p === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlAO });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAO });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(DIST_AO + "sw.js", "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(DIST_AO + "manifest.webmanifest", "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(DIST_AO + p) });
      if (p === "/api/auth/me") return J({ user, impersonating: { active: false } });
      if (p === "/api/users") return J({ users: ALL_USERS });
      if (p === "/api/attendance/today") return J({ ledger: { id: "l1", work_date: BD, clock_in_time: "08:00", clock_out_time: null } });
      if (p === "/api/rooms") return J({ rooms: roomsAO });
      if (p === "/api/settings") return J({ settings: {} });
      if (p === "/api/holidays") return J({ holidays: [] });
      const wf = { date: BD, serviceDate: BD, extraBeds: {}, queue: [], stores, staff: pollutedWfStaff, duties: [], nightChecklist: [] };
      if (p === "/api/housekeeping/shift-staff") return J({ date: BD, rosterPublished: true, staff: pollutedShift, workflow: wf });
      if (p === "/api/housekeeping/workflow") return J({ result: {}, workflow: wf });
      return J({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], ledger: null, settings: {}, staff: [], shifts: [], requests: [], blockedRooms: [], active: [], followUps: [], al: { entitlement: 8, used: 0 } });
    });
    await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1100);
    const ov = async (label) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })); if (o.sw > o.iw + 1) overflows.push(vp.width + "px: " + label + " (" + o.sw + ">" + o.iw + ")"); };
    return { ctx, page, consoleErrs, pageErrs, overflows, ov };
  }
  async function openTileAO(page, tileRe) {
    const back = page.locator("[data-testid='nav-back-btn']");
    for (let i = 0; i < 4 && (await back.count()) > 0; i++) { await back.first().click().catch(() => {}); await page.waitForTimeout(200); }
    for (const nav of ["Housekeeping", "Home", "More", "Front Office"]) {
      const tile = page.locator("main.app-main .tile-card, main.app-main .quick-tile").filter({ hasText: tileRe }).first();
      if ((await tile.count()) > 0) { await tile.click(); await page.waitForTimeout(450); return true; }
      const b = page.locator(".bottom-nav button").filter({ hasText: nav }).first();
      if ((await b.count()) > 0) { await b.click(); await page.waitForTimeout(250); }
    }
    const tile = page.locator("main.app-main .tile-card, main.app-main .quick-tile").filter({ hasText: tileRe }).first();
    if ((await tile.count()) === 0) return false;
    await tile.click(); await page.waitForTimeout(450);
    return true;
  }
  const optsOf = async (loc) => ((await loc.count()) ? (await loc.locator("option").allInnerTexts()).join(" | ") : "(missing)");
  async function flow(name, vp, user, fn) {
    const e = await aoEnv(vp, user);
    try { await fn(e.page, e); } catch (err) { record(SEC_AO, "ERR", "Uncaught " + name, false, String(err.message).slice(0, 300)); }
    errsAO.c.push(...e.consoleErrs); errsAO.p.push(...e.pageErrs); errsAO.o.push(...e.overflows);
    await e.ctx.close();
  }

  // AO1: Dispatch By Names + reassign dropdown
  await flow("AO1", { width: 390, height: 844 }, SU1, async (pg, e) => {
    const opened = await openTileAO(pg, /Rooms & Cleaning|Room Dispatch/);
    await pg.locator("[data-testid='dispatch-tab-names']").click(); await pg.waitForTimeout(250);
    const names = await pg.locator("[data-testid='dispatch-view-names']").innerText();
    const cards = await pg.locator("[data-testid^='dispatch-staff-card-']").count();
    await e.ov("ao by names");
    record(SEC_AO, "NEG", "AO1: By Names lists only HK cleaning staff (Balraj, Chahat) even when the server list is polluted with Superusers, Admin, managers and non-HK staff",
      opened && cards === 2 && /BALRAJ SINGH/.test(names) && /CHAHAT ALI/.test(names) && !OUTSIDERS.test(names), "cards=" + cards + " " + names.replace(/\s+/g, " ").slice(0, 200));
    await pg.locator("[data-testid='dispatch-tab-next']").click(); await pg.waitForTimeout(250);
    const rb = pg.locator("[data-testid='next-room-reassign-104']");
    let reOpts = "(no reassign button)";
    if ((await rb.count()) > 0) { await rb.click(); await pg.waitForTimeout(250); reOpts = await optsOf(pg.locator("[data-testid='reassign-select']")); }
    record(SEC_AO, "NEG", "AO2: Room reassignment dropdown offers only HK cleaning staff",
      /BALRAJ SINGH|CHAHAT ALI/.test(reOpts) && !OUTSIDERS.test(reOpts), reOpts);
  });

  // AO3: handover dropdown in All Today's Rooms
  await flow("AO3", { width: 390, height: 844 }, YUVA, async (pg, e) => {
    await openTileAO(pg, /Rooms & Cleaning|Room Dispatch/);
    const allTab = pg.locator("button", { hasText: "All Today's Rooms" }).first();
    if ((await allTab.count()) > 0) { await allTab.click(); await pg.waitForTimeout(300); }
    const hs = pg.locator("select[aria-label^='Hand over room']");
    const n = await hs.count();
    let all = "";
    for (let i = 0; i < n; i++) all += " || " + (await hs.nth(i).locator("option").allInnerTexts()).join(" | ");
    await e.ov("ao handover");
    record(SEC_AO, "NEG", "AO3: Hand-over-room dropdowns offer only HK cleaning staff",
      n > 0 && /BALRAJ SINGH|CHAHAT ALI/.test(all) && !OUTSIDERS.test(all), "selects=" + n + all.slice(0, 300));
  });

  // AO4: End-shift floor returns + AO5 duties assigner
  await flow("AO4", { width: 390, height: 844 }, YUVA, async (pg, e) => {
    await openTileAO(pg, /Laundry & Amenities/);
    const es = pg.locator("select[aria-label^='Assign End Shift check']");
    const n = await es.count();
    let all = "";
    for (let i = 0; i < n; i++) all += " || " + (await es.nth(i).locator("option").allInnerTexts()).join(" | ");
    await e.ov("ao end shift");
    record(SEC_AO, "NEG", "AO4: End-Shift floor return assignment offers only HK cleaning staff",
      n > 0 && /BALRAJ SINGH/.test(all) && /MOHD ZAINI/.test(all) && !OUTSIDERS.test(all), "selects=" + n + all.slice(0, 300));
  });

  await flow("AO5", { width: 390, height: 844 }, YUVA, async (pg, e) => {
    await openTileAO(pg, /Other \/ Public Duties/);
    const det = pg.locator("[data-testid='floor-duty-assigner']");
    if ((await det.count()) > 0) { await det.locator("summary").click().catch(() => {}); await pg.waitForTimeout(200); }
    const a1 = await optsOf(pg.locator("select[aria-label='Floor duty attendant']"));
    const a2 = await optsOf(pg.locator("select[aria-label^='Assignee for ']").first());
    await e.ov("ao duties");
    record(SEC_AO, "NEG", "AO5: Other / Public Area Duties assignee dropdowns offer only HK cleaning staff",
      /BALRAJ SINGH/.test(a1 + a2) && !OUTSIDERS.test(a1 + a2), a1 + " || " + a2);
  });

  // AO6: Shift Builder team + OT candidates + EL / leave selects
  await flow("AO6", { width: 390, height: 844 }, YUVA, async (pg, e) => {
    const openedSB = await openTileAO(pg, /Shift Builder/);
    const body = await pg.locator("main.app-main").innerText();
    const team = (await pg.locator("[data-testid='shift-dispatch-team']").count()) ? await pg.locator("[data-testid='shift-dispatch-team']").innerText() : "";
    const el = await optsOf(pg.locator("select[aria-label='Emergency Leave staff']"));
    const selects = pg.locator("main.app-main select");
    let allSel = "";
    for (let i = 0; i < (await selects.count()); i++) allSel += " || " + (await selects.nth(i).locator("option").allInnerTexts()).join(" | ");
    const otButtons = (await pg.locator("main.app-main button").allInnerTexts()).filter((t) => /\((On duty|Off duty|On leave|Leave|Emergency Leave)\)/.test(t)).join(" | ");
    await e.ov("ao shift builder");
    record(SEC_AO, "NEG", "AO6: Shift Builder dispatch team, Emergency Leave / Leave Advisor selects and OT candidate buttons list only HK cleaning staff (no Superuser, Admin, HK Manager, non-HK staff)",
      openedSB && /BALRAJ SINGH/.test(team) && !OUTSIDERS.test(team) && !OUTSIDERS.test(el) && !OUTSIDERS.test(allSel) && !OUTSIDERS.test(otButtons),
      "team=" + team.replace(/\s+/g, " ").slice(0, 160) + " el=" + el + " sel=" + allSel.slice(0, 300) + " ot=" + otButtons.slice(0, 200) + " bodyHasOutsider=" + OUTSIDERS.test(body));
  });

  // AO7: Extra beds attendant dropdown
  await flow("AO7", { width: 390, height: 844 }, YUVA, async (pg, e) => {
    const opened = await openTileAO(pg, /Extra Bed/);
    const es = pg.locator("select[aria-label^='Assign attendant for room']");
    const n = await es.count();
    let all = "";
    for (let i = 0; i < n; i++) all += " || " + (await es.nth(i).locator("option").allInnerTexts()).join(" | ");
    await e.ov("ao extra beds");
    record(SEC_AO, "NEG", "AO7: Extra Beds attendant dropdown never offers Superusers, managers or non-HK staff",
      opened && !OUTSIDERS.test(all), "opened=" + opened + " selects=" + n + all.slice(0, 300));
  });

  record(SEC_AO, "POS", "AO8: Section AO flows have 0 console errors, 0 page errors, 0 horizontal overflows",
    errsAO.c.length === 0 && errsAO.p.length === 0 && errsAO.o.length === 0,
    "console=" + JSON.stringify(errsAO.c.slice(0, 4)) + " page=" + JSON.stringify(errsAO.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAO.o));
  allConsoleErrors.push(...errsAO.c.map((s) => "AO: " + s));
  allPageErrors.push(...errsAO.p.map((s) => "AO: " + s));
  allOverflows.push(...errsAO.o.map((s) => "AO: " + s));
}

// ==================== SECTION AP: GR-100 MOBILE USERS DIRECTORY CARDS & NO VIEW SWITCHER ON PERSONAL SCREENS ====================
{
  const SEC_AP = "Mobile Users Cards & Personal Switcher (Sec AP)";
  const errsAP = { c: [], p: [], o: [] };
  async function apPreview(vp) {
    const env = await freshPage(vp, vp.width < 800);
    return env;
  }
  function apHarvest(env) { errsAP.c.push(...env.consoleErrors); errsAP.p.push(...env.pageErrors); allNetErrors.push(...env.netErrors.map((s) => "AP: " + s)); }
  async function apOverflow(page, label) {
    const ov = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    if (ov.sw > ov.iw + 1) errsAP.o.push(label + " (" + ov.sw + ">" + ov.iw + ")");
    return ov.sw <= ov.iw + 1;
  }
  async function apOpenAdminTile(page, tileText) {
    await page.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await page.waitForTimeout(200);
    await page.locator("main.app-main .tile-card").filter({ hasText: "Admin Settings" }).first().click(); await page.waitForTimeout(300);
    await page.locator(".box").filter({ hasText: tileText }).first().locator("button", { hasText: "Open Wizard" }).click(); await page.waitForTimeout(350);
  }
  // Returns per-row layout diagnostics for a table.
  async function apTableDiag(page, tableSel) {
    return await page.evaluate((sel) => {
      const table = document.querySelector(sel);
      if (!table) return { missing: true };
      const iw = window.innerWidth;
      const rows = [...table.querySelectorAll("tbody tr")].filter((r) => r.querySelectorAll("td").length > 1);
      const issues = [];
      let checkedCells = 0;
      const isVisible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      for (const row of rows) {
        for (const cell of row.querySelectorAll("td")) {
          if (!isVisible(cell)) continue;
          // leaf text elements
          const leaves = [cell, ...cell.querySelectorAll("*")].filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length >= 2) && isVisible(el));
          for (const el of leaves) {
            const txt = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join("");
            if (txt.length < 2) continue;
            checkedCells++;
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3;
            const lines = Math.round(r.height / lh);
            // letter-by-letter vertical stack: narrow element with many lines relative to text length
            if (r.width < 34 && txt.length >= 3 && r.height > lh * 2.2) issues.push("stacked '" + txt.slice(0, 20) + "' " + Math.round(r.width) + "x" + Math.round(r.height));
            if (lines >= 4 && r.width < txt.length * 4) issues.push("many-lines '" + txt.slice(0, 20) + "' lines=" + lines);
          }
          // controls clipped outside viewport or outside their cell / cut off
          for (const ctl of cell.querySelectorAll("button, input, select, .pill")) {
            if (!isVisible(ctl)) continue;
            const r = ctl.getBoundingClientRect();
            if (r.left < -1 || r.right > iw + 1) issues.push("clipped-x " + (ctl.innerText || ctl.value || ctl.tagName).trim().slice(0, 20) + " " + Math.round(r.left) + ".." + Math.round(r.right) + " iw=" + iw);
            if (ctl.scrollWidth > ctl.clientWidth + 2 && ctl.tagName === "BUTTON") issues.push("btn-text-cut " + ctl.innerText.trim().slice(0, 20));
          }
        }
        const rr = row.getBoundingClientRect();
        if (rr.right > iw + 1 || rr.left < -1) issues.push("row-outside " + Math.round(rr.left) + ".." + Math.round(rr.right));
      }
      const theadVisible = (() => { const th = table.querySelector("thead"); if (!th) return false; const r = th.getBoundingClientRect(); return r.height > 0 && getComputedStyle(th).display !== "none"; })();
      const firstRow = rows[0] ? rows[0].getBoundingClientRect() : null;
      return { rows: rows.length, checkedCells, issues, theadVisible, firstRowDisplay: rows[0] ? getComputedStyle(rows[0]).display : null, firstRowW: firstRow ? Math.round(firstRow.width) : null };
    }, tableSel);
  }

  for (const w of [360, 390, 1280]) {
    const env = await apPreview({ width: w, height: 860 });
    const page = env.page;
    try {
      await switchRole(page, "Superuser");
      await apOpenAdminTile(page, "2. Roles, Permissions");
      await page.locator("[data-testid='users-table']").scrollIntoViewIfNeeded();
      const d = await apTableDiag(page, "[data-testid='users-table']");
      const ovOk = await apOverflow(page, w + "px users directory");
      const mobile = w <= 768;
      const rows = page.locator("[data-testid='users-table'] [data-testid^='user-row-']");
      const n = await rows.count();
      let controlsOk = n > 0, missing = [];
      for (let i = 0; i < n; i++) {
        const row = rows.nth(i);
        const id = ((await row.getAttribute("data-testid")) || "").replace("user-row-", "");
        for (const k of ["user-code-", "user-status-", "user-toggle-active-", "user-delete-", "edit-roles-"]) {
          const el = row.locator("[data-testid='" + k + id + "']");
          if ((await el.count()) === 0 || !(await el.first().isVisible())) { controlsOk = false; missing.push(k + id); }
        }
        if ((await row.locator("input[type='date']").count()) === 0) { controlsOk = false; missing.push("resign-" + id); }
      }
      const viewAsCount = await page.locator("[data-testid='users-table'] button[data-testid^='user-mgmt-view-as-']").count();
      const layoutOk = mobile ? (d.firstRowDisplay === "grid" && !d.theadVisible) : (d.firstRowDisplay === "table-row" && d.theadVisible);
      // every row shows Deactivate/Reactivate + Delete
      const toggleCount = await page.locator("[data-testid='users-table'] button[data-testid^='user-toggle-active-']").count();
      const deleteCount = await page.locator("[data-testid='users-table'] button[data-testid^='user-delete-']").count();
      record(SEC_AP, "POS", "AP1 @" + w + "px: Users directory " + (mobile ? "renders stacked mobile cards" : "renders the full desktop table") + " with every row's Code, Name, Roles, Status, Deactivate/Reactivate, Delete readable; no letter-by-letter stacking, no clipped controls, no overflow",
        !d.missing && d.rows > 0 && d.issues.length === 0 && ovOk && layoutOk && controlsOk && toggleCount === n && deleteCount === n && viewAsCount > 0,
        "rows=" + n + " display=" + d.firstRowDisplay + " thead=" + d.theadVisible + " layoutOk=" + layoutOk + " controlsOk=" + controlsOk + " missing=" + missing.slice(0, 4).join(",") + " toggle=" + toggleCount + " del=" + deleteCount + " viewAs=" + viewAsCount + " ovOk=" + ovOk + " issues=" + JSON.stringify(d.issues.slice(0, 6)));

      // Edit Roles panel opens inside the card layout
      const editBtn = page.locator("[data-testid='users-table'] button[data-testid^='edit-roles-']").first();
      await editBtn.click(); await page.waitForTimeout(200);
      const editRow = page.locator("[data-testid^='edit-roles-row-']").first();
      const editVisible = (await editRow.count()) > 0 && (await editRow.isVisible());
      const editBox = editVisible ? await editRow.boundingBox() : null;
      const editOv = await apOverflow(page, w + "px users edit roles");
      record(SEC_AP, "POS", "AP2 @" + w + "px: Edit Roles panel opens fully within the viewport from the Users directory",
        editVisible && editBox && editBox.x >= -1 && editBox.x + editBox.width <= w + 1 && editOv,
        "visible=" + editVisible + " box=" + JSON.stringify(editBox) + " ov=" + editOv);
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, "ap-users-" + w + ".png"), fullPage: false }).catch(() => {});

      // Other wide admin tables
      for (const [label, tile, sel] of [["Shifts Management", "3. Shifts & Clock", "[data-testid='shifts-table']"], ["Inventory", "9. Inventory", "table.inventory-card-table"], ...(SHOW_PUBLIC_HOLIDAYS_UI ? [["Public Holidays", "4. Public Holidays", "[data-testid='admin-public-holidays-section']"]] : [])]) {
        await apOpenAdminTile(page, tile);
        const dd = label === "Public Holidays" ? await page.evaluate(() => {
          const sec = document.querySelector("[data-testid='admin-public-holidays-section']");
          if (!sec) return { missing: true, issues: ["missing section"] };
          const iw = window.innerWidth; const issues = [];
          for (const el of sec.querySelectorAll("strong, .small, button")) {
            const r = el.getBoundingClientRect(); if (r.width === 0) continue;
            const txt = (el.innerText || "").trim();
            if (r.width < 34 && txt.length >= 3 && r.height > 40) issues.push("stacked " + txt.slice(0, 20));
            if (r.left < -1 || r.right > iw + 1) issues.push("clipped " + txt.slice(0, 20));
          }
          return { rows: sec.querySelectorAll("button[data-testid^='holiday-edit-']").length, issues };
        }) : await apTableDiag(page, sel);
        const o = await apOverflow(page, w + "px " + label);
        record(SEC_AP, "POS", "AP3 @" + w + "px: Admin " + label + " has no letter-by-letter vertical wrapping, no clipped columns/controls and no horizontal overflow",
          !dd.missing && dd.issues.length === 0 && o,
          "rows=" + dd.rows + " ovOk=" + o + " issues=" + JSON.stringify(dd.issues.slice(0, 6)));
      }
    } catch (e) { record(SEC_AP, "ERR", "Uncaught AP admin @" + w, false, String(e.message).slice(0, 300)); }
    apHarvest(env);
    await env.ctx.close();
  }

  // ---- Personal screens: no VIEW switcher ----
  const wsCount = async (page) => await page.locator("[data-testid='workspace-switcher'], .workspace-switcher").count();
  async function apPersonalSweep(page, label, w) {
    const results = [];
    const personalBtn = page.locator(".bottom-nav button").filter({ hasText: "Personal" }).first();
    await personalBtn.click(); await page.waitForTimeout(200);
    results.push(["Personal hub", await wsCount(page)]);
    await apOverflow(page, label + " personal hub");
    for (const t of ["Shift & Roster", "Overtime (OT)", "Leave Application and Status", "My Performance", ...(SHOW_PUBLIC_HOLIDAYS_UI ? ["Malaysia National Holidays"] : [])]) {
      await personalBtn.click(); await page.waitForTimeout(150);
      const tile = page.locator("main.app-main .tile-card").filter({ hasText: t }).first();
      if ((await tile.count()) === 0) { results.push([t, "no-tile"]); continue; }
      await tile.click(); await page.waitForTimeout(300);
      results.push([t, await wsCount(page)]);
      if (t === "Shift & Roster") {
        // Clock In/Out lives on the Shift & Roster screen; also visit any inner attendance tabs
        const tabs = page.locator("main.app-main .seg button");
        const tn = Math.min(await tabs.count(), 6);
        for (let i = 0; i < tn; i++) {
          if (!(await tabs.nth(i).isVisible().catch(() => false))) continue;
          const nm = (await tabs.nth(i).innerText()).trim().slice(0, 24);
          await tabs.nth(i).click().catch(() => {}); await page.waitForTimeout(150);
          results.push(["Shift tab " + nm, await wsCount(page)]);
        }
      }
      await apOverflow(page, label + " " + t);
    }
    await personalBtn.click(); await page.waitForTimeout(150);
    const ann = page.locator("main.app-main .quick-tile").filter({ hasText: "Announcements" }).first();
    if ((await ann.count()) > 0) { await ann.click(); await page.waitForTimeout(250); results.push(["Announcements", await wsCount(page)]); }
    await personalBtn.click(); await page.waitForTimeout(150);
    const gr = page.locator("main.app-main .quick-tile").filter({ hasText: "Guest Requests" }).first();
    if ((await gr.count()) > 0) { await gr.click(); await page.waitForTimeout(250); results.push(["Guest Requests (from Personal)", await wsCount(page)]); }
    const bad = results.filter(([, c]) => c !== 0 && c !== "no-tile");
    const visited = results.filter(([, c]) => c !== "no-tile").length;
    return { ok: bad.length === 0 && visited >= (SHOW_PUBLIC_HOLIDAYS_UI ? 6 : 5), detail: "visited=" + visited + " " + results.map(([a, c]) => a + "=" + c).join("; ") + (bad.length ? " BAD=" + JSON.stringify(bad) : "") };
  }

  for (const w of [390, 1280]) {
    for (const role of ["Siti", "Farah", "Aina", "Harvinder", "Superuser"]) {
      const env = await apPreview({ width: w, height: 860 });
      const page = env.page;
      try {
        await switchRole(page, role);
        const res = await apPersonalSweep(page, w + "px " + role, w);
        record(SEC_AP, "NEG", "AP4 @" + w + "px: " + role + " sees NO View: role switcher bar on the Personal hub, Shift & Roster / Clock In-Out, OT, Leave Application and Status, My Performance, Public Holidays, Announcements",
          res.ok, res.detail);
      } catch (e) { record(SEC_AP, "ERR", "Uncaught AP4 " + role + " @" + w, false, String(e.message).slice(0, 300)); }
      apHarvest(env);
      await env.ctx.close();
    }
  }

  // AP5: multi-role staff (HK Manager + HR Manager) — no switcher on Personal, switcher works on department tabs / More
  {
    const env = await apPreview({ width: 390, height: 860 });
    const page = env.page;
    try {
      await switchRole(page, "Superuser");
      await apOpenAdminTile(page, "2. Roles, Permissions");
      const editBtn = page.locator("button[data-testid^='edit-roles-']").first();
      const targetId = ((await editBtn.getAttribute("data-testid")) || "").replace("edit-roles-", "");
      await editBtn.click(); await page.waitForTimeout(150);
      for (const rid of ["hk_hod", "hr"]) {
        const cb = page.locator("[data-testid='role-toggle-" + targetId + "-" + rid + "']");
        if (!(await cb.isChecked())) await cb.check();
      }
      await page.locator("[data-testid='save-roles-" + targetId + "']").click(); await page.waitForTimeout(250);
      const rolesTxt = await page.locator("[data-testid='user-roles-" + targetId + "']").innerText().catch(() => "");
      const viewBtn = page.locator("[data-testid='user-mgmt-view-as-" + targetId + "']");
      if ((await viewBtn.count()) > 0) { await viewBtn.click(); await page.waitForTimeout(300); }
      const sweep = await apPersonalSweep(page, "390px multi-role", 390);
      // Operational switching from Housekeeping tab
      await page.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click(); await page.waitForTimeout(250);
      const hkWs = await wsCount(page);
      const hasHk = (await page.locator("[data-testid='ws-tab-hk_hod']").count()) === 1;
      const hasHr = (await page.locator("[data-testid='ws-tab-hr']").count()) === 1;
      let hrSwitched = false, hrWsStill = false, hkSwitched = false;
      if (hasHr) {
        await page.locator("[data-testid='ws-tab-hr']").click(); await page.waitForTimeout(250);
        if ((await wsCount(page)) === 0) { const more0 = page.locator(".bottom-nav button").filter({ hasText: "More" }).first(); if ((await more0.count()) > 0) { await more0.click(); await page.waitForTimeout(200); } }
        hrSwitched = (await page.locator("[data-testid='ws-tab-hr']").getAttribute("aria-selected")) === "true";
        // HR workspace landing uses Personal-hub layout: switcher must remain reachable (More tab) — check current screen first
        hrWsStill = (await wsCount(page)) === 1;
        if (!hrWsStill) {
          const more = page.locator(".bottom-nav button").filter({ hasText: "More" }).first();
          if ((await more.count()) > 0) { await more.click(); await page.waitForTimeout(200); }
          hrWsStill = (await wsCount(page)) === 1 && (await page.locator("[data-testid='ws-tab-hr']").getAttribute("aria-selected")) === "true";
        }
      }
      if ((await page.locator("[data-testid='ws-tab-hk_hod']").count()) === 1) {
        await page.locator("[data-testid='ws-tab-hk_hod']").click(); await page.waitForTimeout(250);
        hkSwitched = (await page.locator("[data-testid='ws-tab-hk_hod']").getAttribute("aria-selected")) === "true";
      }
      // Personal tab after switching operational role: still no switcher
      await page.locator(".bottom-nav button").filter({ hasText: "Personal" }).first().click(); await page.waitForTimeout(200);
      const personalAfterOps = await wsCount(page);
      const shiftTile = page.locator("main.app-main .tile-card").filter({ hasText: "Shift & Roster" }).first();
      let shiftAfterOps = -1;
      if ((await shiftTile.count()) > 0) { await shiftTile.click(); await page.waitForTimeout(250); shiftAfterOps = await wsCount(page); }
      const ovOk = await apOverflow(page, "390px multi-role");
      record(SEC_AP, "POS", "AP5: Multi-role staff (HK Manager + HR Manager) sees no View: switcher on any Personal screen, still switches HK Manager <-> HR Manager from department tabs / More, and Personal stays switcher-free after switching",
        /HK Manager/.test(rolesTxt) && /HR Manager/.test(rolesTxt) && sweep.ok && hkWs === 1 && hasHk && hasHr && hrSwitched && hrWsStill && hkSwitched && personalAfterOps === 0 && shiftAfterOps === 0 && ovOk,
        "roles=" + JSON.stringify(rolesTxt) + " sweepOk=" + sweep.ok + " [" + sweep.detail + "] hkWs=" + hkWs + " hasHk=" + hasHk + " hasHr=" + hasHr + " hrSwitched=" + hrSwitched + " hrWsReachable=" + hrWsStill + " hkSwitched=" + hkSwitched + " personalAfter=" + personalAfterOps + " shiftAfter=" + shiftAfterOps + " ov=" + ovOk);
    } catch (e) { record(SEC_AP, "ERR", "Uncaught AP5", false, String(e.message).slice(0, 300)); }
    apHarvest(env);
    await env.ctx.close();
  }

  {
    const env = await apPreview({ width: 390, height: 860 });
    const page = env.page;
    try {
      await switchRole(page, "Siti");
      await page.locator(".bottom-nav button").filter({ hasText: "Personal" }).first().click(); await page.waitForTimeout(200);
      const personalTiles = await page.locator("main.app-main").innerText();
      const personalHasTiles = /Shift & Roster/.test(personalTiles) && /Overtime \(OT\)/.test(personalTiles) && /Leave Application and Status/.test(personalTiles) && /Staff Announcement/.test(personalTiles);
      const personalNoSwitcher = (await wsCount(page)) === 0;
      await page.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click(); await page.waitForTimeout(200);
      const hkTiles = await page.locator("main.app-main").innerText();
      const hkHasRooms = /Rooms & Cleaning/.test(hkTiles);
      const hkNoSwitcher = (await wsCount(page)) === 0;
      const viewLabelGone = !(await page.locator("body").innerText()).includes("View:");
      await page.locator(".bottom-nav button").filter({ hasText: "Maintenance" }).first().click(); await page.waitForTimeout(200);
      const maintNoSwitcher = (await wsCount(page)) === 0;
      await page.locator(".bottom-nav button").filter({ hasText: "Front Office" }).first().click(); await page.waitForTimeout(200);
      const foNoSwitcher = (await wsCount(page)) === 0;
      record(SEC_AP, "NEG", "AP7: Single-role HK Attendant sees no View: Personal | HK Attendant switcher on Personal or department tabs, and still reaches Personal tiles plus Rooms & Cleaning",
        personalHasTiles && personalNoSwitcher && hkHasRooms && hkNoSwitcher && viewLabelGone && maintNoSwitcher && foNoSwitcher,
        "personalTiles=" + personalHasTiles + " personalWs=" + personalNoSwitcher + " hkRooms=" + hkHasRooms + " hkWs=" + hkNoSwitcher + " viewLabelGone=" + viewLabelGone + " maintWs=" + maintNoSwitcher + " foWs=" + foNoSwitcher);
    } catch (e) { record(SEC_AP, "ERR", "Uncaught AP7", false, String(e.message).slice(0, 300)); }
    apHarvest(env);
    await env.ctx.close();
  }

  record(SEC_AP, "POS", "AP6: Section AP flows have 0 console errors, 0 page errors, 0 horizontal overflows",
    errsAP.c.length === 0 && errsAP.p.length === 0 && errsAP.o.length === 0,
    "console=" + JSON.stringify(errsAP.c.slice(0, 4)) + " page=" + JSON.stringify(errsAP.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAP.o));
  allConsoleErrors.push(...errsAP.c.map((s) => "AP: " + s));
  allPageErrors.push(...errsAP.p.map((s) => "AP: " + s));
  allOverflows.push(...errsAP.o.map((s) => "AP: " + s));
}


// ==================== SECTION AQ: GR-101 LIVE 70-DAY OCCUPANCY & CHECKOUT FORECAST (LEAVE ADVISOR + SHIFT BUILDER) ====================
{
  const SEC_AQ = "Live Occupancy Forecast Leave Advisor & Shift Builder (Sec AQ)";
  const DIST_AQ = WEB_DIST_PREFIX;
  const htmlAQ = fs.readFileSync(DIST_AQ + "index.html", "utf8");
  const jsAQ = fs.readFileSync(DIST_AQ + "app.js", "utf8");
  const errsAQ = { c: [], p: [], o: [] };
  const kl = (off) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + off * 86400000));
  const mkU = (uid, staffCode, name, role, roles, department) => ({ uid, staffCode, name, mobile: "", email: null, role, roles, department, extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false, canActAsHm: false });
  const HK = mkU("u_balraj", "0014", "BALRAJ SINGH", "staff", ["hk_staff"], "Housekeeping");
  const HK_HOD = mkU("u_yuva", "0001", "YUVARAJAH LINGAM", "hod", ["hk_hod"], "Housekeeping");
  const room = (n, extra = {}) => ({ room_number: n, floor: Math.floor(Number(n) / 100), room_type: "Superior", occupancy_status: "vacant", cleanliness_status: "clean", inspection_status: "inspected", block_status: "none", maintenance_status: "ok", pms_stay_kind: "vacant", is_blocked: 0, ...extra });
  const roomsAQ = [room("101", { occupancy_status: "due_out" }), room("102", { occupancy_status: "stayover" }), room("201"), room("202")];
  const TODAY = kl(0), TOMORROW = kl(1), DAY3 = kl(3), DAY4 = kl(4);
  const fcDay = (date, pct, co, occ, stay, load) => ({ date, totalRooms: 138, occupiedRooms: occ, occupancyPct: pct, checkouts: co, arrivals: co === null ? null : 10, stayovers: stay, load, tier: co === null ? "revenue_otb" : "5min", updatedAt: new Date().toISOString() });
  const FORECAST = [fcDay(TODAY, 72.5, 31, 100, 69, "Moderate"), fcDay(TOMORROW, 91.3, 47, 126, 79, "Peak"), fcDay(DAY3, 55.1, 18, 76, 58, "Low"), fcDay(DAY4, 86, null, 119, null, "High")];

  async function aqEnv(vp, user, forecast) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: vp.width < 800 });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [], overflows = [], fcCalls = [];
    let version = "v-aq-1";
    page.on("console", (m) => { if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(m.location()?.url || ""))) consoleErrs.push(m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    page.on("request", (r) => { if (!/^(https:\/\/myoa-test\.local\/|data:|blob:)/.test(r.url())) allNetErrors.push("AQ: " + r.url()); });
    page.on("dialog", (d) => { consoleErrs.push("unexpected native dialog: " + d.message()); d.dismiss().catch(() => {}); });
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const req = route.request();
      const p = new URL(req.url()).pathname;
      const J = (o, status = 200, headers = {}) => route.fulfill({ status, contentType: "application/json", headers, body: JSON.stringify(o) });
      if (p === "/" || p === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlAQ });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAQ });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(DIST_AQ + "sw.js", "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(DIST_AQ + "manifest.webmanifest", "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(DIST_AQ + p) });
      if (p === "/api/auth/me") return J({ user, impersonating: { active: false } });
      if (p === "/api/bootstrap" || p === "/api/forecast/occupancy") {
        const inm = req.headers()["if-none-match"] || "";
        fcCalls.push({ p, inm });
        if (inm && inm.replace(/"/g, "") === version) return route.fulfill({ status: 304, headers: { etag: '"' + version + '"' }, body: "" });
        const bundle = { forecast, version, updatedAt: forecast.length ? forecast[0].updatedAt : null };
        return J(p === "/api/bootstrap" ? { occupancyForecast: bundle } : bundle, 200, { etag: '"' + version + '"' });
      }
      if (p === "/api/users") return J({ users: [HK, HK_HOD] });
      if (p === "/api/attendance/today") return J({ ledger: { id: "l1", work_date: TODAY, clock_in_time: "08:00", clock_out_time: null } });
      if (p === "/api/rooms") return J({ rooms: roomsAQ });
      if (p === "/api/settings") return J({ settings: {} });
      if (p === "/api/holidays") return J({ holidays: [] });
      if (p === "/api/room-blocks") return J({ scope: "all", requests: [], blockedRooms: [] });
      if (p === "/api/pci") return J({ active: [], followUps: [] });
      if (p === "/api/leave" && req.method() === "POST") return J({ ok: true }, 201);
      const wf = { date: TODAY, serviceDate: TODAY, extraBeds: {}, queue: [], stores: [], staff: [{ uid: HK.uid, name: HK.name, clockedIn: true, status: "Available", night: false }] };
      if (p === "/api/housekeeping/shift-staff") return J({ date: TODAY, rosterPublished: true, staff: [{ uid: HK.uid, name: HK.name, role: "staff", department: "Housekeeping", shiftCode: "HK_M3", dayType: "W", onShift: true }, { uid: HK_HOD.uid, name: HK_HOD.name, role: "hod", department: "Housekeeping", shiftCode: "HK_M5", dayType: "W", onShift: true }], workflow: wf });
      if (p === "/api/housekeeping/workflow") return J({ result: {}, workflow: wf });
      return J({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], ledger: null, settings: {}, staff: [], shifts: [], al: { entitlement: 8, used: 0 } });
    });
    await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1100);
    const ov = async (label) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })); if (o.sw > o.iw + 1) overflows.push(vp.width + "px: " + label + " (" + o.sw + ">" + o.iw + ")"); };
    const main = async () => await page.locator("main.app-main").innerText();
    return { ctx, page, consoleErrs, pageErrs, overflows, ov, main, fcCalls };
  }
  async function flow(name, vp, user, forecast, fn) {
    const e = await aqEnv(vp, user, forecast);
    try { await fn(e.page, e); } catch (err) { record(SEC_AQ, "ERR", "Uncaught " + name, false, String(err.message).slice(0, 300)); }
    errsAQ.c.push(...e.consoleErrs); errsAQ.p.push(...e.pageErrs); errsAQ.o.push(...e.overflows);
    await e.ctx.close();
  }
  const hub = async (pg, name) => { await pg.locator(".bottom-nav button").filter({ hasText: name }).first().click(); await pg.waitForTimeout(250); };
  async function openLeave(pg) {
    await hub(pg, "Personal");
    await pg.locator("main.app-main .tile-card").filter({ hasText: "Leave Application and Status" }).first().click(); await pg.waitForTimeout(400);
  }
  async function openShiftAdvisor(pg) {
    await hub(pg, "Housekeeping");
    await pg.locator("main.app-main .tile-card").filter({ hasText: "Shift Builder" }).first().click(); await pg.waitForTimeout(400);
    const advBtn = pg.locator("main.app-main .seg button").filter({ hasText: "Leave Request Advisor" }).first();
    if ((await advBtn.count()) > 0) { await advBtn.click(); await pg.waitForTimeout(250); }
  }
  const setDate = async (pg, loc, value) => { await loc.fill(value); await loc.dispatchEvent("change"); await pg.waitForTimeout(250); };

  for (const [tag, vp] of [["390px", { width: 390, height: 844 }], ["1280px", { width: 1280, height: 800 }]]) {
    await flow("AQ1 " + tag, vp, HK, FORECAST, async (pg, e) => {
      await openLeave(pg);
      const adv = pg.locator("[data-testid='live-leave-advisor']");
      const t0 = (await adv.count()) ? await adv.innerText() : "";
      await e.ov("leave advisor today");
      record(SEC_AQ, "POS", "AQ1 (" + tag + "): Live Leave Advisor shows today's live eZee occupancy, checkouts, same-dept off count and load band",
        t0.includes("Live Leave Advisor (" + TODAY + "): 72.5% occupancy (31 CO)") && /Housekeeping staff already off\/on leave/.test(t0) && t0.includes("Load: Moderate") && !/not connected|Waiting for first/.test(t0), JSON.stringify(t0));
      const fromInp = pg.locator("main.app-main input[type='date']").nth(0);
      const toInp = pg.locator("main.app-main input[type='date']").nth(1);
      await setDate(pg, toInp, DAY3);
      await setDate(pg, fromInp, TOMORROW);
      await setDate(pg, toInp, DAY3);
      const t1 = (await adv.count()) ? await adv.innerText() : "";
      await e.ov("leave advisor range");
      record(SEC_AQ, "POS", "AQ2 (" + tag + "): Multi-day leave shows live forecast for each date in the range (tomorrow Peak) and never invents numbers for dates without a forecast row",
        t1.includes("Live Leave Advisor (" + TOMORROW + "): 91.3% occupancy (47 CO)") && t1.includes("Load: Peak") && t1.includes("Live Leave Advisor (" + DAY3 + "): 55.1% occupancy (18 CO)") && !t1.includes(kl(2)) && !t1.includes("Live Leave Advisor (" + TODAY + ")"), JSON.stringify(t1));
      // Check checkouts: null (REVENUE_DB OTB date before checkout sync) omits "(0 CO)"
      await setDate(pg, toInp, DAY4);
      await setDate(pg, fromInp, DAY4);
      const tNullCo = (await adv.count()) ? await adv.innerText() : "";
      record(SEC_AQ, "POS", "AQ2b (" + tag + "): Revenue OTB date with checkouts=null omits '(0 CO)' cleanly",
        tNullCo.includes("Live Leave Advisor (" + DAY4 + "): 86% occupancy · ") && tNullCo.includes("Load: High") && !/\(0 CO\)|\(null CO\)/.test(tNullCo), JSON.stringify(tNullCo));
      // Reset back to TOMORROW..DAY3 for AQ3 submit check
      await setDate(pg, fromInp, TOMORROW);
      await setDate(pg, toInp, DAY3);
      // Submit: advisor note stored on the request carries the live summary
      const reason = pg.locator("main.app-main input[placeholder='Reason for leave...']");
      let note = "";
      if ((await reason.count()) > 0) {
        await reason.fill("Family event");
        const sub = pg.locator("main.app-main button").filter({ hasText: /^Submit / }).first();
        if ((await sub.count()) > 0 && (await sub.isEnabled())) { await sub.click(); await pg.waitForTimeout(400); }
        note = await e.main();
      }
      record(SEC_AQ, "POS", "AQ3 (" + tag + "): Submitted leave request advisor note carries the live forecast summary",
        note.includes("Live Leave Advisor (" + TOMORROW + "): 91.3% occupancy (47 CO)"), JSON.stringify(note.slice(0, 300)));
      // Cache: reopening Leave Advisor re-checks with If-None-Match and gets 304 (no re-download)
      await hub(pg, "Personal");
      const before = e.fcCalls.length;
      await pg.locator("main.app-main .tile-card").filter({ hasText: "Leave Application and Status" }).first().click(); await pg.waitForTimeout(400);
      const recheck = e.fcCalls.slice(before);
      const t2 = (await adv.count()) ? await adv.innerText() : "";
      record(SEC_AQ, "POS", "AQ4 (" + tag + "): Reopening Leave Advisor sends If-None-Match with the cached version and keeps showing the cached live forecast",
        recheck.length >= 1 && recheck.every((c) => c.inm.replace(/"/g, "") === "v-aq-1") && t2.includes("Live Leave Advisor ("), "calls=" + JSON.stringify(recheck) + " text=" + JSON.stringify(t2.slice(0, 120)));
    });

    await flow("AQ5 " + tag, vp, HK, [], async (pg, e) => {
      await openLeave(pg);
      const adv = pg.locator("[data-testid='live-leave-advisor']");
      const t0 = (await adv.count()) ? await adv.innerText() : "";
      await e.ov("leave advisor empty");
      record(SEC_AQ, "NEG", "AQ5 (" + tag + "): With no forecast rows yet, Leave Advisor says it is waiting for the first eZee forecast sync and shows no occupancy numbers",
        t0.includes("Waiting for first eZee occupancy forecast sync") && /\d+ Housekeeping staff already off\/on leave/.test(t0) && !/% occupancy/.test(t0) && !/not connected/.test(t0), JSON.stringify(t0));
    });

    await flow("AQ6 " + tag, vp, HK_HOD, FORECAST, async (pg, e) => {
      await openShiftAdvisor(pg);
      const load = pg.locator("[data-testid='live-room-load']");
      const s0 = (await load.count()) ? await load.innerText() : "";
      const plan = pg.locator("[data-testid='shift-plan-date']");
      let s1 = "", rec1 = "";
      if ((await plan.count()) > 0) {
        await setDate(pg, plan, TOMORROW);
        s1 = await load.innerText();
        rec1 = await e.main();
      }
      await e.ov("shift advisor");
      record(SEC_AQ, "POS", "AQ6 (" + tag + "): Shift Builder Leave Advisor uses live forecast occupancy/checkouts for today and for a future planning date",
        s0.includes("Live eZee forecast " + TODAY + ": 72.5% occupancy") && s0.includes("31 CO") && s1.includes("Live eZee forecast " + TOMORROW + ": 91.3% occupancy") && s1.includes("47 CO") && rec1.includes("forecasted rooms to clean on " + TOMORROW), JSON.stringify({ s0, s1, rec: rec1.slice(0, 200) }));
    });

    await flow("AQ7 " + tag, vp, HK_HOD, [], async (pg, e) => {
      await openShiftAdvisor(pg);
      const load = pg.locator("[data-testid='live-room-load']");
      const s0 = (await load.count()) ? await load.innerText() : "";
      await e.ov("shift advisor empty");
      record(SEC_AQ, "NEG", "AQ7 (" + tag + "): Shift Builder without forecast data falls back to live room load today (no demo Normal/Peak buttons, no fake forecast)",
        /Live room load today/.test(s0) && !/Live eZee forecast/.test(s0) && !/Normal \(28 rooms\)|Peak Weekend \(44 rooms\)/.test(s0), JSON.stringify(s0));
    });
  }

  // AQ8: Windows sync script contract for the 3-tier forecast
  {
    const a = fs.readFileSync(path.join(WINDOWS_DEPLOY, "MyCiti-Integrated-PMS-Sync.ps1"));
    const b = fs.readFileSync(path.join(SERVER_WINDOWS_SYNC, "MyCiti-Integrated-PMS-Sync.ps1"));
    const s = a.toString("utf8");
    const code = s.split("# SIG # Begin signature block")[0];
    const fq = (/\$forecastQuery = @'([\s\S]*?)'@/.exec(code) || [])[1] || "";
    const ro = fq.length > 0 && !/\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|CREATE|EXEC|TRUNCATE|INTO)\b/i.test(fq) && !/WITH \(NOLOCK\)/i.test(fq);
    const fmt = a[0] === 0xef && a[1] === 0xbb && a[2] === 0xbf && !/(^|[^\r])\n/.test(s) && s.includes("# SIG # Begin signature block");
    const tiers = /69/.test(code) && /Hour -ge 5/.test(code) && /60/.test(code);
    const checks = {
      identicalCopies: a.equals(b), fmt, forecastReadOnly: ro, tiers,
      oneConnection: (code.match(/\.Open\(\)/g) || []).length >= 1,
      readOnlyIntent: /ApplicationIntent'\] = 'ReadOnly'/.test(code),
      delta: /deltaMode/.test(code) && /sync-state\.json/.test(code),
      skip: code.includes("No changes detected; skipped upload"),
      filters: /ISNULL\(ti\.iscancel, 0\) = 0/.test(fq),
      slimGroupBy: /GROUP BY CAST\(ti\.chkout_date AS DATE\)/.test(fq) && !/sys\.all_objects/.test(fq),
    };
    record(SEC_AQ, "POS", "AQ8: Signed Windows sync script keeps one read-only connection, runs one tiered forecast query (5min/hourly/daily 05:00 MYT), sends per-room/per-date deltas and skips upload when nothing changed",
      Object.values(checks).every(Boolean), JSON.stringify(checks));
  }

  record(SEC_AQ, "POS", "AQ9: Section AQ flows have 0 console errors, 0 page errors, 0 horizontal overflows",
    errsAQ.c.length === 0 && errsAQ.p.length === 0 && errsAQ.o.length === 0,
    "console=" + JSON.stringify(errsAQ.c.slice(0, 4)) + " page=" + JSON.stringify(errsAQ.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAQ.o));
  allConsoleErrors.push(...errsAQ.c.map((s) => "AQ: " + s));
  allPageErrors.push(...errsAQ.p.map((s) => "AQ: " + s));
  allOverflows.push(...errsAQ.o.map((s) => "AQ: " + s));
}
}
