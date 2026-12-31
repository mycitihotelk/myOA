import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "directory-roster";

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


// ==================== SECTION AE: STAFF DIRECTORY DEACTIVATE / REACTIVATE & PERMANENT DELETE ====================
{
  const SEC_AE = "User Deactivate & Delete (Sec AE)";
  const DIST = WEB_DIST_PREFIX;
  const htmlAE = fs.readFileSync(DIST + "index.html", "utf8");
  const jsAE = fs.readFileSync(DIST + "app.js", "utf8");
  const mkUser = (uid, staffCode, name, role, roles, department) => ({ uid, staffCode, name, mobile: "", email: null, role, roles, department, extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false, canActAsHm: false });
  const actors = {
    superuser: mkUser("u_su", "SU-01", "RAJESH KUMAR NAIR", "superuser", ["superuser"], ""),
    admin: mkUser("u_admin", "AD-01", "MEERA CHANDRAN PILLAI", "admin", ["admin"], "Management"),
    hm: mkUser("u_hm", "HM-01", "HARVINDER SINGH", "hm", ["hm"], "Management"),
  };

  async function aeEnv(actorKey) {
    const actor = actors[actorKey];
    const users = [
      actors.superuser, actors.admin, actors.hm,
      mkUser("u_hk1", "0014", "BALRAJ SINGH", "staff", ["hk_staff"], "Housekeeping"),
      mkUser("u_hk2", "0032", "CHAHAT ALI", "staff", ["hk_staff"], "Housekeeping"),
    ].map((u) => ({ ...u }));
    const calls = [];
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [], overflows = [];
    page.on("console", (m) => { if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(m.location()?.url || ""))) consoleErrs.push(m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    page.on("dialog", (d) => { consoleErrs.push("unexpected native dialog: " + d.message()); d.dismiss().catch(() => {}); });
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const req = route.request();
      const p = new URL(req.url()).pathname;
      const method = req.method();
      if (p === "/" || p === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlAE });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAE });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(DIST + "sw.js", "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(DIST + "manifest.webmanifest", "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(DIST + p) });
      const J = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
      if (p === "/api/auth/me") return J({ user: actor, impersonating: { active: false } });
      const um = /^\/api\/users\/([^/]+)$/.exec(p);
      if (um && method === "PATCH") {
        const uid = decodeURIComponent(um[1]);
        const body = JSON.parse(req.postData() || "{}");
        calls.push({ method, uid, body });
        const u = users.find((x) => x.uid === uid);
        if (!u) return J({ error: "USER_NOT_FOUND" }, 404);
        if (typeof body.active === "boolean") u.active = body.active;
        return J({ user: u });
      }
      if (um && method === "DELETE") {
        const uid = decodeURIComponent(um[1]);
        calls.push({ method, uid });
        const idx = users.findIndex((x) => x.uid === uid);
        if (idx < 0) return J({ error: "USER_NOT_FOUND" }, 404);
        const [removed] = users.splice(idx, 1);
        return J({ ok: true, deleted: { uid, staffCode: removed.staffCode, name: removed.name } });
      }
      if (p === "/api/users") return J({ users });
      if (p === "/api/shifts") return J({ shifts: [] });
      if (p === "/api/rooms") return J({ rooms: [] });
      if (p === "/api/settings") return J({ settings: {} });
      if (p === "/api/maintenance/inventory") return J({ items: [] });
      return J({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], ledger: null, settings: {}, staff: [], shifts: [], al: { entitlement: 8, used: 0 } });
    });
    await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(900);
    const ov = async (label) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })); if (o.sw > o.iw + 1) overflows.push(actorKey + ": " + label + " (" + o.sw + ">" + o.iw + ")"); };
    return { ctx, page, calls, users, consoleErrs, pageErrs, overflows, ov };
  }

  async function openDirectory(page) {
    await page.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await page.waitForTimeout(250);
    const tile = page.locator("main.app-main .tile-card").filter({ hasText: "Admin Settings" }).first();
    if ((await tile.count()) === 0) return false;
    await tile.click(); await page.waitForTimeout(300);
    const card = page.locator(".box").filter({ hasText: "2. Roles, Permissions & Staff Directory" }).first();
    if ((await card.count()) === 0) return false;
    await card.locator("button", { hasText: "Open Wizard" }).click(); await page.waitForTimeout(300);
    return (await page.locator("button[data-testid^='edit-roles-']").count()) > 0;
  }
  const cnt = (page, sel) => page.locator(sel).count();
  const statusOf = async (page, uid) => (await page.locator("[data-testid='user-status-" + uid + "']").innerText().catch(() => "")).trim();

  const errsAE = { c: [], p: [], o: [] };
  const harvestAE = (e) => { errsAE.c.push(...e.consoleErrs); errsAE.p.push(...e.pageErrs); errsAE.o.push(...e.overflows); };

  // AE1–AE4: Superuser
  {
    const e = await aeEnv("superuser");
    const pg = e.page;
    try {
      const opened = await openDirectory(pg);
      await e.ov("superuser directory");
      const staffToggle = await cnt(pg, "[data-testid='user-toggle-active-u_hk1']");
      const staffDelete = await cnt(pg, "[data-testid='user-delete-u_hk1']");
      const selfToggle = await cnt(pg, "[data-testid='user-toggle-active-u_su']");
      const selfDelete = await cnt(pg, "[data-testid='user-delete-u_su']");
      const toggleTxt = staffToggle ? (await pg.locator("[data-testid='user-toggle-active-u_hk1']").innerText()).trim() : "";
      const st1 = await statusOf(pg, "u_hk1");
      record(SEC_AE, "POS", "AE1: Superuser sees Deactivate + Delete on a regular staff row (with Active status badge) and on their own row",
        opened && staffToggle === 1 && staffDelete === 1 && /Deactivate/.test(toggleTxt) && selfToggle === 1 && selfDelete === 1 && st1 === "Active",
        "opened=" + opened + " toggle=" + staffToggle + " delete=" + staffDelete + " txt=" + toggleTxt + " selfToggle=" + selfToggle + " selfDelete=" + selfDelete + " status=" + st1);

      let deactOk = false, reactOk = false, detail = "";
      if (staffToggle === 1) {
        await pg.locator("[data-testid='user-toggle-active-u_hk1']").click(); await pg.waitForTimeout(400);
        const patch1 = e.calls.find((c) => c.method === "PATCH" && c.uid === "u_hk1" && c.body.active === false);
        const stAfter = await statusOf(pg, "u_hk1");
        const txtAfter = (await pg.locator("[data-testid='user-toggle-active-u_hk1']").innerText().catch(() => "")).trim();
        deactOk = Boolean(patch1) && stAfter === "Inactive" && /Reactivate/.test(txtAfter);
        await e.ov("after deactivate");
        await pg.locator("[data-testid='user-toggle-active-u_hk1']").click(); await pg.waitForTimeout(400);
        const patch2 = e.calls.find((c) => c.method === "PATCH" && c.uid === "u_hk1" && c.body.active === true);
        const stBack = await statusOf(pg, "u_hk1");
        const txtBack = (await pg.locator("[data-testid='user-toggle-active-u_hk1']").innerText().catch(() => "")).trim();
        reactOk = Boolean(patch2) && stBack === "Active" && /Deactivate/.test(txtBack);
        detail = "patchOff=" + Boolean(patch1) + " stAfter=" + stAfter + " txtAfter=" + txtAfter + " patchOn=" + Boolean(patch2) + " stBack=" + stBack + " txtBack=" + txtBack;
      }
      record(SEC_AE, "POS", "AE2: Deactivate sets the user Inactive via PATCH /api/users/:uid {active:false}; Reactivate restores Active via PATCH {active:true}",
        deactOk && reactOk, detail);

      let confirmShown = false, cancelKept = false, deletedOk = false, delDetail = "";
      if ((await cnt(pg, "[data-testid='user-delete-u_hk2']")) === 1) {
        await pg.locator("[data-testid='user-delete-u_hk2']").click(); await pg.waitForTimeout(300);
        const dlg = pg.locator("[data-testid='delete-user-confirm']");
        const dlgTxt = (await dlg.count()) ? await dlg.innerText() : "";
        confirmShown = /Permanently delete CHAHAT ALI\?/.test(dlgTxt) && /cannot be undone/.test(dlgTxt) && /Deactivate/.test(dlgTxt) && /keep past records/.test(dlgTxt)
          && (await cnt(pg, "[data-testid='confirm-delete-user-btn']")) === 1;
        await e.ov("delete confirm");
        await pg.locator("[data-testid='cancel-delete-user-btn']").click(); await pg.waitForTimeout(300);
        cancelKept = (await cnt(pg, "[data-testid='delete-user-confirm']")) === 0 && (await cnt(pg, "[data-testid='user-delete-u_hk2']")) === 1
          && !e.calls.some((c) => c.method === "DELETE");
        await pg.locator("[data-testid='user-delete-u_hk2']").click(); await pg.waitForTimeout(300);
        await pg.locator("[data-testid='confirm-delete-user-btn']").click(); await pg.waitForTimeout(500);
        const delCall = e.calls.some((c) => c.method === "DELETE" && c.uid === "u_hk2");
        const rowGone = (await cnt(pg, "[data-testid='edit-roles-u_hk2']")) === 0;
        const otherKept = (await cnt(pg, "[data-testid='edit-roles-u_hk1']")) === 1;
        const dlgClosed = (await cnt(pg, "[data-testid='delete-user-confirm']")) === 0;
        deletedOk = delCall && rowGone && otherKept && dlgClosed;
        delDetail = "dlg=" + JSON.stringify(dlgTxt.slice(0, 160)) + " delCall=" + delCall + " rowGone=" + rowGone + " otherKept=" + otherKept + " dlgClosed=" + dlgClosed;
        await e.ov("after delete");
      }
      record(SEC_AE, "POS", "AE3: Delete opens in-app confirmation naming the user; Cancel keeps the user (no DELETE call)", confirmShown && cancelKept, "confirmShown=" + confirmShown + " cancelKept=" + cancelKept + " " + delDetail);
      record(SEC_AE, "POS", "AE4: Confirm Delete calls DELETE /api/users/:uid and removes the row", deletedOk, delDetail);
    } catch (err) { record(SEC_AE, "ERR", "Uncaught AE superuser", false, err.message.slice(0, 260)); }
    harvestAE(e); await e.ctx.close();
  }

  // AE5: Admin
  {
    const e = await aeEnv("admin");
    const pg = e.page;
    try {
      const opened = await openDirectory(pg);
      await e.ov("admin directory");
      const t = await cnt(pg, "[data-testid='user-toggle-active-u_hk1']");
      const d = await cnt(pg, "[data-testid='user-delete-u_hk1']");
      const selfT = await cnt(pg, "[data-testid='user-toggle-active-u_admin']");
      const selfD = await cnt(pg, "[data-testid='user-delete-u_admin']");
      const suT = await cnt(pg, "[data-testid='user-toggle-active-u_su']");
      const suD = await cnt(pg, "[data-testid='user-delete-u_su']");
      record(SEC_AE, "POS", "AE5: Admin sees Deactivate + Delete on every row, including own row and a Superuser row",
        opened && t === 1 && d === 1 && selfT === 1 && selfD === 1 && suT === 1 && suD === 1,
        "opened=" + opened + " toggle=" + t + " delete=" + d + " self=" + selfT + "/" + selfD + " superuserRow=" + suT + "/" + suD);
    } catch (err) { record(SEC_AE, "ERR", "Uncaught AE admin", false, err.message.slice(0, 260)); }
    harvestAE(e); await e.ctx.close();
  }

  // AE6: HM
  {
    const e = await aeEnv("hm");
    const pg = e.page;
    try {
      const opened = await openDirectory(pg);
      await e.ov("hm directory");
      const t = await cnt(pg, "[data-testid='user-toggle-active-u_hk1']");
      const anyDelete = await cnt(pg, "button[data-testid^='user-delete-']");
      const selfT = await cnt(pg, "[data-testid='user-toggle-active-u_hm']");
      if (anyDelete) { await pg.locator("[data-testid='user-delete-u_hk1']").click(); await pg.waitForTimeout(200); }
      const refused = (await cnt(pg, "[data-testid='delete-user-confirm']")) === 0 && /Only a Superuser or Admin can permanently delete users/.test(await pg.locator("body").innerText());
      record(SEC_AE, "NEG", "AE6: HM workspace shows the user action buttons but refuses permanent delete (Superuser/Admin only)",
        opened && t === 1 && anyDelete > 0 && selfT === 1 && refused,
        "opened=" + opened + " toggle=" + t + " deleteButtons=" + anyDelete + " selfToggle=" + selfT);
    } catch (err) { record(SEC_AE, "ERR", "Uncaught AE hm", false, err.message.slice(0, 260)); }
    harvestAE(e); await e.ctx.close();
  }

  record(SEC_AE, "POS", "AE7: Deactivate/Delete flows have 0 console errors, 0 page errors, 0 horizontal overflows on 390x844",
    errsAE.c.length === 0 && errsAE.p.length === 0 && errsAE.o.length === 0,
    "console=" + JSON.stringify(errsAE.c.slice(0, 4)) + " page=" + JSON.stringify(errsAE.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAE.o));
  allConsoleErrors.push(...errsAE.c.map((s) => "AE: " + s));
  allPageErrors.push(...errsAE.p.map((s) => "AE: " + s));
  allOverflows.push(...errsAE.o.map((s) => "AE: " + s));
}


// ==================== SECTION AF: EFFECTIVE ROSTER CALENDAR SYNC, MANAGER VIEW VISIBILITY, STAFF OT RATE REMOVAL, LIVE NATIONAL HOLIDAYS ====================
{
  const SEC_AF = "Roster Sync, Manager View, OT Rate, Holidays (Sec AF)";
  const DIST = WEB_DIST_PREFIX;
  const htmlAF = fs.readFileSync(DIST + "index.html", "utf8");
  const jsAF = fs.readFileSync(DIST + "app.js", "utf8");
  const mkUser = (uid, staffCode, name, role, roles, department) => ({ uid, staffCode, name, mobile: "", email: null, role, roles, department, extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false, canActAsHm: false });
  const actorsAF = {
    maint_staff: mkUser("u_badrul", "0007", "BADRUL HISYAM BIN RADZI", "staff", ["maint_staff"], "Maintenance"),
    maint_staff_noroles: mkUser("u_azmil", "0008", "NOR AZMIL MAZUAN BIN RADZUAN", "staff", [], "Maintenance"),
    hk_staff: mkUser("u_balraj", "0014", "BALRAJ SINGH", "staff", ["hk_staff"], "Housekeeping"),
    fo_staff: mkUser("u_diana", "0006", "NURUL DIANA BINTI ZUBIR", "staff", ["fo_staff"], "Front Office"),
    accounts_staff: mkUser("u_acc", "0040", "ACCOUNTS CLERK", "staff", ["accounts_staff"], "Accounts"),
    maint_hod: mkUser("u_nizam", "0002", "MOHAMAD NIZAMUDDIN BIN KATEK", "hod", ["maint_hod"], "Maintenance"),
    hk_hod: mkUser("u_yuva", "0001", "YUVARAJAH A/L AMURUTHA LINGAM", "hod", ["hk_hod", "hr"], "Housekeeping"),
    fo_hod: mkUser("u_dinesh", "0013", "DINESHAN KARTHIRGAMAN", "hod", ["fo_hod"], "Front Office"),
    accounts_hod: mkUser("u_tong", "0015", "TONG LAY HONG", "hod", ["accounts_hod", "hr"], "Accounts"),
    hr: mkUser("u_hr", "HR-01", "HR MANAGER", "hr", ["hr"], "HR"),
    hm: mkUser("u_hm", "HM-01", "CHOONG CHEE KEONG", "hm", ["hm"], "Management"),
    admin: mkUser("u_admin", "AD-01", "HR ADMIN", "admin", ["admin"], "HR"),
    superuser: mkUser("u_su", "SU-01", "SUPER USER", "superuser", ["superuser"], ""),
  };
  const allStaffAF = [
    actorsAF.hk_staff, actorsAF.fo_staff, actorsAF.maint_staff, actorsAF.maint_hod, actorsAF.hk_hod, actorsAF.fo_hod, actorsAF.accounts_hod, actorsAF.hr, actorsAF.hm,
    mkUser("u_azmil", "0008", "NOR AZMIL MAZUAN BIN RADZUAN", "staff", ["maint_staff"], "Maintenance"),
  ];
  const shiftsAF = [
    { code: "HK_M1", name: "HK_M1", department: "Housekeeping", start_time: "08:00", end_time: "17:00", break_minutes: 60, overnight: 0, active: 1 },
    { code: "ENG-M1", name: "ENG-M1", department: "Maintenance", start_time: "08:30", end_time: "17:30", break_minutes: 60, overnight: 0, active: 1 },
    { code: "FO_M", name: "FO_M", department: "Front Office", start_time: "07:00", end_time: "16:00", break_minutes: 60, overnight: 0, active: 1 },
  ];
  const holidaysAF = [
    { date: "2026-01-01", name: "New Year", state: "National" },
    { date: "2026-02-01", name: "Thaipusam / Federal Territory Day", state: "KL" },
    { date: "2026-03-21", name: "Hari Raya Aidilfitri", state: "National" },
    { date: "2026-08-31", name: "National Day", state: "National" },
    { date: "2026-12-25", name: "Christmas", state: "National" },
    { date: "2027-02-06", name: "Chinese New Year", state: "National" },
    { date: "2027-03-10", name: "Hari Raya Aidilfitri", state: "National" },
    { date: "2027-10-28", name: "Deepavali", state: "National" },
  ];
  const klTodayAF = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const ymAF = klTodayAF.slice(0, 7);
  const daysInMonthAF = new Date(Date.UTC(Number(ymAF.slice(0, 4)), Number(ymAF.slice(5, 7)), 0)).getUTCDate();
  const monthDatesAF = Array.from({ length: daysInMonthAF }, (_, i) => ymAF + "-" + String(i + 1).padStart(2, "0"));
  const dowMonAF = (d) => (new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7;
  function effDays(pattern, code, shift, overrides = {}) {
    return monthDatesAF.map((date) => {
      const hol = holidaysAF.find((h) => h.date === date);
      const sh = shiftsAF.find((s) => s.code === code);
      if (hol) return { date, dayType: "PH", shiftCode: code, shiftStart: sh.start_time, shiftEnd: sh.end_time, holidayName: hol.name, source: "holiday" };
      if (overrides[date]) {
        const o = overrides[date];
        const os = shiftsAF.find((s) => s.code === (o.shiftCode || code));
        return { date, dayType: o.dayType, shiftCode: o.dayType === "W" ? (o.shiftCode || code) : "", shiftStart: o.dayType === "W" ? os.start_time : null, shiftEnd: o.dayType === "W" ? os.end_time : null, holidayName: null, source: "override" };
      }
      const ch = pattern[dowMonAF(date)] || "W";
      const rest = ch === "R" || ch === "O";
      return { date, dayType: rest ? "R" : "W", shiftCode: rest ? "" : code, shiftStart: rest ? null : sh.start_time, shiftEnd: rest ? null : sh.end_time, holidayName: null, source: "pattern" };
    });
  }
  const patternOf = { u_balraj: ["WRWWWWW", "HK_M1"], u_diana: ["WWWWWWW", "FO_M"], u_badrul: ["WWWWWWR", "ENG-M1"], u_azmil: ["WWWRWWW", "ENG-M1"] };

  async function afEnv(actorKey) {
    const actor = actorsAF[actorKey];
    const calls = [];
    const drafts = {};
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [], overflows = [];
    page.on("console", (m) => { if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(m.location()?.url || ""))) consoleErrs.push(m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    page.on("dialog", (d) => { consoleErrs.push("unexpected native dialog: " + d.message()); d.dismiss().catch(() => {}); });
    const seesAll = ["superuser", "admin", "hm", "hr"].includes(actor.role);
    const isMgr = actor.role === "hod" || actor.role === "supervisor";
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const p = url.pathname;
      const method = req.method();
      if (p === "/" || p === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlAF });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAF });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(DIST + "sw.js", "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(DIST + "manifest.webmanifest", "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(DIST + p) });
      const J = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
      if (p === "/api/auth/me") return J({ user: actor, impersonating: { active: false } });
      if (p === "/api/users") {
        const vis = allStaffAF.filter((u) => u.uid === actor.uid || seesAll || (isMgr && u.department === actor.department));
        return J({ users: vis });
      }
      if (p === "/api/shifts") return J({ shifts: shiftsAF });
      if (p === "/api/holidays") {
        if (method === "POST") { const b = JSON.parse(req.postData() || "{}"); calls.push({ method, path: p, body: b }); if (!holidaysAF.some((h) => h.date === b.date)) holidaysAF.push({ date: b.date, name: b.name, state: "National" }); return J({ holiday: b }, 201); }
        return J({ holidays: [...holidaysAF].sort((a, b) => a.date.localeCompare(b.date)) });
      }
      const hd = /^\/api\/holidays\/(\d{4}-\d{2}-\d{2})$/.exec(p);
      if (hd && method === "DELETE") { calls.push({ method, path: p }); const i = holidaysAF.findIndex((h) => h.date === hd[1]); if (i >= 0) holidaysAF.splice(i, 1); return J({ deleted: true, date: hd[1] }); }
      if (p === "/api/rosters/effective") {
        calls.push({ method, path: p, ym: url.searchParams.get("yearMonth") });
        const vis = allStaffAF.filter((u) => u.uid === actor.uid || seesAll || (isMgr && u.department === actor.department));
        const staff = vis.map((u) => {
          const [pat, code] = patternOf[u.uid] || ["WWWWWRR", "HK_M1"];
          const item = { uid: u.uid, name: u.name, staffCode: u.staffCode, department: u.department, role: u.role, pattern: pat, defaultShiftCode: code, status: "published", days: effDays(pat, code, null) };
          if (isMgr || seesAll) item.draftDays = effDays(pat, code, null, drafts[u.uid] || {});
          return item;
        });
        return J({ yearMonth: url.searchParams.get("yearMonth"), dates: monthDatesAF, canEdit: isMgr || seesAll, staff });
      }
      if (p === "/api/rosters/draft" && method === "POST") {
        const b = JSON.parse(req.postData() || "{}");
        calls.push({ method, path: p, body: b });
        drafts[b.uid] = { ...(drafts[b.uid] || {}), ...b.days };
        return J({ roster: { uid: b.uid, year_month: b.yearMonth, status: "draft" } });
      }
      if (p === "/api/rosters/publish" && method === "POST") {
        const b = JSON.parse(req.postData() || "{}");
        calls.push({ method, path: p, body: b });
        return J({ publishedCount: (b.uids || []).length });
      }
      if (p === "/api/rooms") return J({ rooms: [] });
      if (p === "/api/settings") return J({ settings: {} });
      if (p === "/api/maintenance/inventory") return J({ items: [] });
      return J({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], ledger: null, settings: {}, staff: [], shifts: [], al: { entitlement: 8, used: 0 } });
    });
    await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1000);
    const ov = async (label) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })); if (o.sw > o.iw + 1) overflows.push(actorKey + ": " + label + " (" + o.sw + ">" + o.iw + ")"); };
    return { ctx, page, calls, consoleErrs, pageErrs, overflows, ov, drafts };
  }

  const errsAF = { c: [], p: [], o: [] };
  const harvestAF = (e) => { errsAF.c.push(...e.consoleErrs); errsAF.p.push(...e.pageErrs); errsAF.o.push(...e.overflows); };
  async function goHomeAF(page) {
    const back = page.locator("[data-testid='nav-back-btn']");
    for (let i = 0; i < 4 && (await back.count()) > 0; i++) { await back.first().click().catch(() => {}); await page.waitForTimeout(200); }
    const home = page.locator(".bottom-nav button").filter({ hasText: "Home" }).first();
    if ((await home.count()) > 0) { await home.click().catch(() => {}); await page.waitForTimeout(250); }
  }
  async function openTileAF(page, text) {
    await goHomeAF(page);
    const personal = page.locator(".bottom-nav button").filter({ hasText: /Personal|Me/ }).first();
    let tile = page.locator("main.app-main .tile-card").filter({ hasText: text }).first();
    if ((await tile.count()) === 0 && (await personal.count()) > 0) { await personal.click(); await page.waitForTimeout(250); tile = page.locator("main.app-main .tile-card").filter({ hasText: text }).first(); }
    if ((await tile.count()) === 0) {
      const more = page.locator(".bottom-nav button").filter({ hasText: "More" }).first();
      if ((await more.count()) > 0) { await more.click(); await page.waitForTimeout(250); tile = page.locator("main.app-main .tile-card").filter({ hasText: text }).first(); }
    }
    if ((await tile.count()) === 0) return false;
    await tile.click(); await page.waitForTimeout(400);
    return true;
  }
  const managerViewCount = async (page) => (await page.getByRole("button", { name: /^(Manager View|Manager)$/ }).count());

  // AF1: Maintenance staff (Badrul) calendar follows weekly pattern with real shift times
  {
    const e = await afEnv("maint_staff");
    const pg = e.page;
    try {
      const opened = await openTileAF(pg, "Shift & Roster");
      await e.ov("badrul roster");
      const called = e.calls.some((c) => c.path === "/api/rosters/effective" && c.ym === ymAF);
      const cells = pg.locator(".duty-cal-day[data-duty]");
      const n = await cells.count();
      const expected = effDays("WWWWWWR", "ENG-M1");
      let mismatch = [];
      let workCells = 0;
      for (let i = 0; i < expected.length; i++) {
        const cell = pg.locator(".duty-cal-day[title^='" + expected[i].date + "']").first();
        if ((await cell.count()) === 0) { mismatch.push(expected[i].date + ":missing"); continue; }
        const duty = await cell.getAttribute("data-duty");
        const want = expected[i].dayType === "W" ? "on" : "off";
        if (duty !== want) mismatch.push(expected[i].date + ":" + duty + "!=" + want);
        if (want === "on") { workCells++; const txt = await cell.innerText(); if (!/08:30/.test(txt)) mismatch.push(expected[i].date + ":time " + JSON.stringify(txt)); }
      }
      const xmas = pg.locator(".duty-cal-day[title^='" + ymAF + "-25']").first();
      const xmasTxt = ymAF === "2026-12" && (await xmas.count()) ? await xmas.innerText() : "PH";
      record(SEC_AF, "POS", "AF1: Maintenance staff calendar is hydrated from /api/rosters/effective — every pattern working day is On Duty with real shift start 08:30, rest days Off, holiday PH",
        opened && called && n >= daysInMonthAF && mismatch.length === 0 && workCells > 15 && /PH/.test(xmasTxt),
        "opened=" + opened + " called=" + called + " cells=" + n + " work=" + workCells + " mismatch=" + JSON.stringify(mismatch.slice(0, 6)) + " xmas=" + JSON.stringify(xmasTxt));
      const mv = await managerViewCount(pg);
      const body = await pg.locator("body").innerText();
      record(SEC_AF, "NEG", "AF2: Maintenance staff (Badrul, maint_staff) sees no Manager View / Manager toggle on Shift & Roster",
        mv === 0 && !/Manager View/.test(body), "managerButtons=" + mv);
    } catch (err) { record(SEC_AF, "ERR", "Uncaught AF1", false, err.message.slice(0, 260)); }
    harvestAF(e); await e.ctx.close();
  }

  // AF3: Manager View hidden for regular staff across home + attendance + OT
  for (const key of ["maint_staff_noroles", "hk_staff", "fo_staff", "accounts_staff"]) {
    const e = await afEnv(key);
    const pg = e.page;
    try {
      await e.ov(key + " home");
      const homeMv = await managerViewCount(pg);
      const homeTxt = await pg.locator("body").innerText();
      await openTileAF(pg, "Shift & Roster");
      const rosterMv = await managerViewCount(pg);
      await openTileAF(pg, "Overtime");
      await e.ov(key + " ot");
      const otMv = await managerViewCount(pg);
      const otTxt = await pg.locator("body").innerText();
      record(SEC_AF, "NEG", "AF3: Regular staff " + key + " never sees Manager View (home, Shift & Roster, Overtime)",
        homeMv === 0 && rosterMv === 0 && otMv === 0 && !/Manager View/.test(homeTxt) && !/Manager View/.test(otTxt),
        "home=" + homeMv + " roster=" + rosterMv + " ot=" + otMv);
    } catch (err) { record(SEC_AF, "ERR", "Uncaught AF3 " + key, false, err.message.slice(0, 260)); }
    harvestAF(e); await e.ctx.close();
  }

  // AF4: managers still see Manager View
  for (const key of ["maint_hod", "hk_hod", "fo_hod", "accounts_hod", "hr", "hm", "admin", "superuser"]) {
    const e = await afEnv(key);
    const pg = e.page;
    try {
      await e.ov(key + " home");
      let mv = await managerViewCount(pg);
      if (mv === 0) { await openTileAF(pg, "Overtime"); mv = await managerViewCount(pg); }
      if (mv === 0) { await openTileAF(pg, "Shift & Roster"); mv = await managerViewCount(pg); }
      record(SEC_AF, "POS", "AF4: " + key + " still sees Manager View", mv > 0, "managerButtons=" + mv);
    } catch (err) { record(SEC_AF, "ERR", "Uncaught AF4 " + key, false, err.message.slice(0, 260)); }
    harvestAF(e); await e.ctx.close();
  }

  // AF5: staff picker lists all visible staff for Maintenance Manager; tools persist draft + publish
  {
    const e = await afEnv("maint_hod");
    const pg = e.page;
    try {
      await goHomeAF(pg);
      const mgrBtn = pg.getByRole("button", { name: /^(Manager View|Manager)$/ }).first();
      if ((await mgrBtn.count()) > 0) { await mgrBtn.click(); await pg.waitForTimeout(300); }
      const opened = await openTileAF(pg, "Shift & Roster");
      await e.ov("maint hod roster");
      const picker = pg.locator("select[aria-label='Select staff roster']");
      const opts = (await picker.count()) ? await picker.locator("option").allInnerTexts() : [];
      const hasBadrul = opts.some((t) => /BADRUL/.test(t));
      const hasAzmil = opts.some((t) => /NOR/.test(t));
      const noOtherDept = !opts.some((t) => /BALRAJ|DIANA/.test(t));
      record(SEC_AF, "POS", "AF5: Maintenance Manager staff picker lists every visible Maintenance staff member (Badrul, Azmil) and not other departments",
        opened && (await picker.count()) === 1 && hasBadrul && hasAzmil && noOtherDept, "opened=" + opened + " opts=" + JSON.stringify(opts));
      if ((await picker.count()) === 1 && hasBadrul) {
        const val = await picker.locator("option").filter({ hasText: "BADRUL" }).first().getAttribute("value");
        await picker.selectOption(val); await pg.waitForTimeout(300);
      }
      const bulk = pg.getByRole("button", { name: "Bulk Assign" }).first();
      let drafted = false, published = false, detail = "";
      if ((await bulk.count()) > 0) {
        await bulk.click(); await pg.waitForTimeout(600);
        const dc = e.calls.find((c) => c.path === "/api/rosters/draft");
        drafted = Boolean(dc && dc.body && dc.body.uid === "u_badrul" && dc.body.yearMonth === ymAF && Object.keys(dc.body.days || {}).length >= 20);
        detail += " draft=" + JSON.stringify(dc ? { uid: dc.body.uid, ym: dc.body.yearMonth, n: Object.keys(dc.body.days || {}).length, sample: Object.values(dc.body.days || {})[0] } : null);
        const draftBadges = await pg.locator("body").innerText();
        detail += " draftShown=" + /unpublished Draft/.test(draftBadges);
        await pg.getByRole("button", { name: "Publish Roster" }).first().click(); await pg.waitForTimeout(600);
        const pc = e.calls.find((c) => c.path === "/api/rosters/publish");
        published = Boolean(pc && pc.body && Array.isArray(pc.body.uids) && pc.body.uids.includes("u_badrul") && pc.body.yearMonth === ymAF);
        detail += " publish=" + JSON.stringify(pc ? pc.body : null);
        const refreshed = e.calls.filter((c) => c.path === "/api/rosters/effective").length;
        detail += " effectiveCalls=" + refreshed;
        published = published && refreshed >= 3;
      }
      await e.ov("after publish");
      record(SEC_AF, "POS", "AF6: Monthly Roster Tools Bulk Assign saves to POST /api/rosters/draft and Publish Roster calls POST /api/rosters/publish, then refreshes the effective roster",
        drafted && published, detail);
    } catch (err) { record(SEC_AF, "ERR", "Uncaught AF5", false, err.message.slice(0, 260)); }
    harvestAF(e); await e.ctx.close();
  }

  // AF7: staff Apply for Overtime has no Day Type & Rate dropdown
  {
    const e = await afEnv("hk_staff");
    const pg = e.page;
    try {
      const opened = await openTileAF(pg, "Overtime");
      await e.ov("hk staff ot");
      const txt = await pg.locator("body").innerText();
      const rateSelects = await pg.locator("select").filter({ hasText: /1\.5x|Working Day/ }).count();
      const applyVisible = /Apply for Overtime/.test(txt);
      record(SEC_AF, "NEG", "AF7: Staff Apply for Overtime form has no Day Type & Rate selector",
        opened && applyVisible && !/Day Type & Rate/.test(txt) && rateSelects === 0,
        "opened=" + opened + " apply=" + applyVisible + " label=" + /Day Type & Rate/.test(txt) + " rateSelects=" + rateSelects);
    } catch (err) { record(SEC_AF, "ERR", "Uncaught AF7", false, err.message.slice(0, 260)); }
    harvestAF(e); await e.ctx.close();
  }

  // AF8: live national holidays from DB, no dummy list
  {
    const e = await afEnv("hk_staff");
    const pg = e.page;
    try {
      if (!SHOW_PUBLIC_HOLIDAYS_UI) {
        const openedHidden = await openTileAF(pg, "Malaysia National Holidays");
        const homeTxt = await pg.locator("body").innerText();
        record(SEC_AF, "POS", "AF8: Malaysia National Holidays UI is hidden and live holiday data stays off the staff screen",
          !openedHidden && !homeTxt.includes("Malaysia National Holidays") && (await pg.locator("[data-national-holidays='1']").count()) === 0,
          "opened=" + openedHidden + " homeHasTile=" + homeTxt.includes("Malaysia National Holidays"));
      } else {
      const opened = await openTileAF(pg, "Malaysia National Holidays");
      await e.ov("holidays");
      const box = pg.locator("[data-national-holidays='1']");
      let txt = (await box.count()) ? await box.innerText() : "";
      // GR-97: the screen now lists one year at a time behind a year selector, so check every year that has holidays.
      const yearSelAF8 = pg.locator("[data-holiday-year-selector='staff']");
      const txtByYear = { default: txt };
      let count = await box.locator(".box.soft").count();
      for (const y of ["2026", "2027", "2028"]) {
        const tb = yearSelAF8.locator("[data-holiday-year='" + y + "']");
        if ((await tb.count()) === 0) continue;
        await tb.click(); await pg.waitForTimeout(200);
        txtByYear[y] = await box.innerText();
        if (y !== new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 4)) count += await box.locator(".box.soft").count();
      }
      txt = Object.values(txtByYear).join("\n");
      const hasReal = /Hari Raya Aidilfitri/.test(txt) && /2027-10-28/.test(txt) && /National Day/.test(txt);
      const dummy = /Federal Territory Day \(KL\)/.test(txt) || /New Year's Day/.test(txt) || /Christmas Day/.test(txt);
      record(SEC_AF, "POS", "AF8: Malaysia National Holidays screen shows live myoa-db holidays with 0 hardcoded dummy dates",
        opened && hasReal && !dummy && count === holidaysAF.length,
        "opened=" + opened + " real=" + hasReal + " dummy=" + dummy + " count=" + count + " expected=" + holidaysAF.length + " txt=" + JSON.stringify(txt.slice(0, 200)));
      }
    } catch (err) { record(SEC_AF, "ERR", "Uncaught AF8", false, err.message.slice(0, 260)); }
    harvestAF(e); await e.ctx.close();
  }

  record(SEC_AF, "POS", "AF9: Section AF flows have 0 console errors, 0 page errors, 0 horizontal overflows on 390x844",
    errsAF.c.length === 0 && errsAF.p.length === 0 && errsAF.o.length === 0,
    "console=" + JSON.stringify(errsAF.c.slice(0, 4)) + " page=" + JSON.stringify(errsAF.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAF.o));
  allConsoleErrors.push(...errsAF.c.map((s) => "AF: " + s));
  allPageErrors.push(...errsAF.p.map((s) => "AF: " + s));
  allOverflows.push(...errsAF.o.map((s) => "AF: " + s));
}


// ==================== SECTION AG: CLICKABLE ROOM STATUS FILTER PILLS (GR-90) & LIVE ROOMS & CLEANING ON-SHIFT HK STAFF / NO DEMO ROOMS (GR-91) ====================
{
  const SEC_AG = "Room Status Filter Pills & Live Rooms Data (Sec AG)";
  const DIST_AG = WEB_DIST_PREFIX;
  const htmlAG = fs.readFileSync(DIST_AG + "index.html", "utf8");
  const jsAG = fs.readFileSync(DIST_AG + "app.js", "utf8");
  const errsAG = { c: [], p: [], o: [] };
  const hkHodAG = { uid: "u_yuva", staffCode: "0001", name: "YUVARAJAH A/L AMURUTHA LINGAM", mobile: "", email: null, role: "hod", roles: ["hk_hod", "hr"], department: "Housekeeping", extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false, canActAsHm: false };
  const BD = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const mkRoom = (n, occ, clean, insp, extra = {}) => ({ room_number: n, floor: Math.floor(Number(n) / 100), room_type: "Superior", occupancy_status: occ, cleanliness_status: clean, inspection_status: insp, block_status: "none", maintenance_status: "ok", ...extra });
  // Live-like dataset: checkout rooms across all 5 statuses + stayovers + OOO
  const roomsAG = [
    mkRoom("101", "occupied", "dirty", "pending"),
    mkRoom("102", "occupied", "dirty", "pending"),
    mkRoom("103", "vacant", "dirty", "pending"),
    mkRoom("104", "due_in", "dirty", "pending"),
    mkRoom("201", "vacant", "in_progress", "pending", { assigned_to_uid: "u_balraj", assigned_to_name: "BALRAJ SINGH", task_started_at: new Date(Date.now() - 10 * 60000).toISOString(), task_expected_finish_at: new Date(Date.now() + 25 * 60000).toISOString() }),
    mkRoom("202", "vacant", "clean", "pending"),
    mkRoom("203", "vacant", "clean", "inspected"),
    mkRoom("301", "stayover", "dirty", "pending"),
    mkRoom("302", "stayover", "clean", "inspected"),
    mkRoom("303", "stayover", "in_progress", "pending"),
    { ...mkRoom("401", "vacant", "dirty", "pending"), block_status: "ooo" },
  ];
  const snapAG = { businessDate: BD, rooms: [
    { roomNo: "101", stayKind: "due_out", occupancy: "occupied", cleanliness: "dirty", blockStatus: "none", guest: { guestName: "GUEST A", checkOut: BD } },
    { roomNo: "102", stayKind: "due_out", occupancy: "occupied", cleanliness: "dirty", blockStatus: "none", guest: { guestName: "GUEST B", checkOut: BD } },
    { roomNo: "103", stayKind: "departed_today", occupancy: "vacant", cleanliness: "dirty", blockStatus: "none" },
    { roomNo: "104", stayKind: "arrival_expected_after_checkout", occupancy: "due_in", cleanliness: "dirty", blockStatus: "none" },
    { roomNo: "201", stayKind: "departed_today", occupancy: "vacant", cleanliness: "in_progress", blockStatus: "none" },
    { roomNo: "202", stayKind: "departed_today", occupancy: "vacant", cleanliness: "clean", blockStatus: "none" },
    { roomNo: "203", stayKind: "departed_today", occupancy: "vacant", cleanliness: "clean", blockStatus: "none" },
    { roomNo: "301", stayKind: "stayover", occupancy: "stayover", cleanliness: "dirty", blockStatus: "none" },
    { roomNo: "302", stayKind: "stayover", occupancy: "stayover", cleanliness: "clean", blockStatus: "none" },
    { roomNo: "303", stayKind: "stayover", occupancy: "stayover", cleanliness: "in_progress", blockStatus: "none" },
    { roomNo: "401", stayKind: "blocked_ooo", occupancy: "vacant", cleanliness: "dirty", blockStatus: "ooo" },
  ] };
  const hkStaffAG = [
    { uid: "u_balraj", name: "BALRAJ SINGH", role: "staff", shiftCode: "HK_M4", shiftStart: "09:30", shiftEnd: "18:30", dayType: "W", onShift: true },
    { uid: "u_chahat", name: "CHAHAT ALI", role: "staff", shiftCode: "HK_M3", shiftStart: "09:00", shiftEnd: "19:00", dayType: "W", onShift: true },
    { uid: "u_chamara", name: "CHAMARA MADUSANKA RATHNAYAKA MUDIYASELAGE", role: "staff", shiftCode: "HK_M3", shiftStart: "09:00", shiftEnd: "19:00", dayType: "W", onShift: true },
    { uid: "u_januda", name: "JANUDA UDAYANGAANODYA PONNAMPERUMAARACHCHIGE", role: "staff", shiftCode: "HK_M3", shiftStart: "09:00", shiftEnd: "19:00", dayType: "W", onShift: true },
    { uid: "u_manoj", name: "MANOJ DANANJAYA RANDENI ARACHCHILAGE", role: "staff", shiftCode: "HK_M3", shiftStart: "09:00", shiftEnd: "19:00", dayType: "W", onShift: true },
    { uid: "u_yuva", name: "YUVARAJAH A/L AMURUTHA LINGAM", role: "hod", shiftCode: "HK_M5", shiftStart: "09:00", shiftEnd: "18:00", dayType: "W", onShift: true },
  ];

  async function agEnv(vp, opts = {}) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: vp.width < 800 });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [], overflows = [];
    page.on("console", (m) => { if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(m.location()?.url || "")) && !(opts.roomsFail && /500/.test(m.text()))) consoleErrs.push(m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    page.on("dialog", (d) => { consoleErrs.push("unexpected native dialog: " + d.message()); d.dismiss().catch(() => {}); });
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      const J = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
      if (p === "/" || p === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlAG });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAG });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(DIST_AG + "sw.js", "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(DIST_AG + "manifest.webmanifest", "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(DIST_AG + p) });
      if (p === "/api/auth/me") return J({ user: hkHodAG, impersonating: { active: false } });
      if (p === "/api/users") return J({ users: [hkHodAG] });
      if (p === "/api/rooms") return opts.roomsFail ? J({ error: "rooms unavailable" }, 500) : J({ rooms: opts.rooms || roomsAG });
      if (p === "/api/settings") return J({ settings: opts.roomsFail ? {} : { ezee_guest_snapshot: snapAG } });
      if (p === "/api/housekeeping/shift-staff") return J({ date: BD, rosterPublished: true, staff: hkStaffAG });
      if (p === "/api/holidays") return J({ holidays: [] });
      return J({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], ledger: null, settings: {}, staff: [], shifts: [], al: { entitlement: 8, used: 0 } });
    });
    await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1000);
    const ov = async (label) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })); if (o.sw > o.iw + 1) overflows.push(vp.width + "px: " + label + " (" + o.sw + ">" + o.iw + ")"); };
    return { ctx, page, consoleErrs, pageErrs, overflows, ov };
  }
  const harvestAG = (e) => { errsAG.c.push(...e.consoleErrs); errsAG.p.push(...e.pageErrs); errsAG.o.push(...e.overflows); };
  async function openRoomsAG(page) {
    const back = page.locator("[data-testid='nav-back-btn']");
    for (let i = 0; i < 4 && (await back.count()) > 0; i++) { await back.first().click().catch(() => {}); await page.waitForTimeout(200); }
    const hk = page.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first();
    if ((await hk.count()) > 0) { await hk.click(); await page.waitForTimeout(250); }
    let tile = page.locator("main.app-main .tile-card").filter({ hasText: "Rooms & Cleaning" }).first();
    if ((await tile.count()) === 0) {
      const home = page.locator(".bottom-nav button").filter({ hasText: "Home" }).first();
      if ((await home.count()) > 0) { await home.click(); await page.waitForTimeout(250); }
      tile = page.locator("main.app-main .tile-card").filter({ hasText: /Rooms & Cleaning|Room Dispatch/ }).first();
    }
    if ((await tile.count()) === 0) return false;
    await tile.click(); await page.waitForTimeout(450);
    const floorTab = page.locator("[data-testid='dispatch-tab-floor']");
    if ((await floorTab.count()) > 0) { await floorTab.click(); await page.waitForTimeout(200); }
    return (await page.locator("[data-testid='manager-dispatch-panel']").count()) === 1;
  }
  const visibleRoomsAG = async (page) => (await page.locator("[data-testid='dispatch-view-floor'] [data-testid^='dispatch-room-card-']").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid").replace("dispatch-room-card-", "")))).sort();
  const cardLabelsAG = async (page) => page.locator("[data-testid='dispatch-view-floor'] [data-testid^='dispatch-room-card-']").evaluateAll((els) => els.map((e) => e.innerText));
  const sameSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

  const pills = [
    ["Checkout Pending", "dispatch-status-filter-checkout-pending"],
    ["Dirty / Waiting", "dispatch-status-filter-dirty-waiting"],
    ["Cleaning In Progress", "dispatch-status-filter-cleaning-in-progress"],
    ["Ready for Inspection", "dispatch-status-filter-ready-for-inspection"],
    ["Completed", "dispatch-status-filter-completed"],
  ];

  // AG1–AG3: pills are buttons; each filters; clicking again toggles off; viewports 390 / 360 / 1280
  for (const [vpName, vp] of [["390x844", { width: 390, height: 844 }], ["360x800", { width: 360, height: 800 }], ["1280x800", { width: 1280, height: 800 }]]) {
    const e = await agEnv(vp);
    const pg = e.page;
    try {
      const opened = await openRoomsAG(pg);
      await e.ov("rooms default");
      const legend = pg.locator("[data-testid='dispatch-color-legend']");
      const btnCount = await legend.locator("button[type='button']").count();
      const spanCount = await legend.locator("span > span").count();
      const base = await visibleRoomsAG(pg);
      if (vpName === "390x844") {
        record(SEC_AG, "POS", "AG1: All 5 room status legend pills on Rooms & Cleaning are <button type=button> with aria-pressed=false by default",
          opened && btnCount === 5 && (await legend.locator("button[aria-pressed='false']").count()) === 5,
          "opened=" + opened + " buttons=" + btnCount + " base=" + JSON.stringify(base));
      }
      const details = [];
      let allOk = opened && btnCount === 5;
      // Expected sets derived from the default checkout view + card labels, plus stayovers of same status for non-checkout statuses
      for (const [label, tid] of pills) {
        const pill = pg.locator("[data-testid='" + tid + "']");
        if ((await pill.count()) !== 1) { allOk = false; details.push(label + ":missing"); continue; }
        await pill.click(); await pg.waitForTimeout(250);
        await e.ov("filter " + label);
        const pressed = await pill.getAttribute("aria-pressed");
        const shown = await visibleRoomsAG(pg);
        const texts = await cardLabelsAG(pg);
        const allMatch = texts.every((t) => t.includes(label));
        const othersPressed = await legend.locator("button[aria-pressed='true']").count();
        const summary = (await pg.locator("[data-testid='dispatch-status-filter-summary']").count()) === 1;
        await pill.click(); await pg.waitForTimeout(250);
        const after = await visibleRoomsAG(pg);
        const unpressed = (await pill.getAttribute("aria-pressed")) === "false";
        const ok = pressed === "true" && othersPressed === 1 && shown.length > 0 && allMatch && summary && unpressed && sameSet(after, base);
        if (!ok) allOk = false;
        details.push(label + ": pressed=" + pressed + " shown=" + JSON.stringify(shown) + " allMatch=" + allMatch + " toggledOff=" + (unpressed && sameSet(after, base)));
      }
      // Switching directly between two pills, then All rooms reset
      await pg.locator("[data-testid='dispatch-status-filter-completed']").click(); await pg.waitForTimeout(200);
      await pg.locator("[data-testid='dispatch-status-filter-dirty-waiting']").click(); await pg.waitForTimeout(200);
      const switched = (await pg.locator("[data-testid='dispatch-status-filter-dirty-waiting']").getAttribute("aria-pressed")) === "true" && (await pg.locator("[data-testid='dispatch-status-filter-completed']").getAttribute("aria-pressed")) === "false";
      const allBtn = pg.locator("[data-testid='dispatch-status-filter-all']");
      let resetOk = false;
      if ((await allBtn.count()) === 1) { await allBtn.click(); await pg.waitForTimeout(200); resetOk = sameSet(await visibleRoomsAG(pg), base) && (await legend.locator("button[aria-pressed='true']").count()) === 0; }
      await e.ov("after reset");
      record(SEC_AG, "POS", "AG2 (" + vpName + "): each of the 5 status pills filters the room view to only rooms of that status (aria-pressed=true), clicking it again or All rooms restores the full checkout view; 0 horizontal overflow",
        allOk && switched && resetOk && e.overflows.length === 0,
        "base=" + JSON.stringify(base) + " switched=" + switched + " reset=" + resetOk + " overflow=" + JSON.stringify(e.overflows) + " | " + details.join(" | "));
    } catch (err) { record(SEC_AG, "ERR", "Uncaught AG " + vpName, false, err.message.slice(0, 260)); }
    harvestAG(e); await e.ctx.close();
  }

  // AG3: status filter includes stayover rooms of that status (all rooms of this status), and checkout pending only due-out rooms
  {
    const e = await agEnv({ width: 390, height: 844 });
    const pg = e.page;
    try {
      await openRoomsAG(pg);
      const base = await visibleRoomsAG(pg);
      await pg.locator("[data-testid='dispatch-status-filter-dirty-waiting']").click(); await pg.waitForTimeout(250);
      const dirty = await visibleRoomsAG(pg);
      await pg.locator("[data-testid='dispatch-status-filter-checkout-pending']").click(); await pg.waitForTimeout(250);
      const pending = await visibleRoomsAG(pg);
      await pg.locator("[data-testid='dispatch-status-filter-completed']").click(); await pg.waitForTimeout(250);
      const done = await visibleRoomsAG(pg);
      record(SEC_AG, "POS", "AG3: Dirty / Waiting shows only checked-out rooms (never stayover 301), Completed shows inspected checkout 203, Checkout Pending shows only due-out 101/102, OOO 401 never shown",
        sameSet(dirty, ["103", "104"]) && sameSet(pending, ["101", "102"]) && sameSet(done, ["203"]) && !base.includes("401") && !dirty.includes("401"),
        "base=" + JSON.stringify(base) + " dirty=" + JSON.stringify(dirty) + " pending=" + JSON.stringify(pending) + " completed=" + JSON.stringify(done));
    } catch (err) { record(SEC_AG, "ERR", "Uncaught AG3", false, err.message.slice(0, 260)); }
    harvestAG(e); await e.ctx.close();
  }

  // AG4: live Rooms & Cleaning shows every effective on-shift HK staff returned by /api/housekeeping/shift-staff, with 0 demo names
  {
    const e = await agEnv({ width: 390, height: 844 });
    const pg = e.page;
    try {
      const opened = await openRoomsAG(pg);
      const panel = pg.locator("[data-testid='manager-dispatch-panel']");
      const head = await panel.innerText();
      await pg.locator("[data-testid='dispatch-tab-names']").click(); await pg.waitForTimeout(250);
      const namesTxt = await pg.locator("[data-testid='dispatch-view-names']").innerText();
      const missing = hkStaffAG.filter((s) => s.role === "staff" && !namesTxt.includes(s.name)).map((s) => s.name);
      const cards = await pg.locator("[data-testid^='dispatch-staff-card-']").count();
      const demo = /\b(Siti|Farah|Mina|Rani|Lina|Amir)\b/.test(namesTxt + head);
      const banner = (await pg.locator("[data-testid='roster-unpublished-banner']").count()) > 0;
      record(SEC_AG, "POS", "AG4: Live Rooms & Cleaning lists the 5 on-shift HK cleaning staff (incl. Januda & Chamara), excludes the HK Manager, and shows 0 demo names",
        opened && /5 on-shift HK staff/.test(head) && missing.length === 0 && cards === 5 && !namesTxt.includes("YUVARAJAH") && !demo && !banner,
        "opened=" + opened + " head=" + JSON.stringify(head.slice(0, 160)) + " missing=" + JSON.stringify(missing) + " cards=" + cards + " demo=" + demo);
    } catch (err) { record(SEC_AG, "ERR", "Uncaught AG4", false, err.message.slice(0, 260)); }
    harvestAG(e); await e.ctx.close();
  }

  // AG5: when live /api/rooms fails, Rooms & Cleaning shows no demo rooms (301 Cleaning / Siti etc.)
  {
    const e = await agEnv({ width: 390, height: 844 }, { roomsFail: true });
    const pg = e.page;
    try {
      const opened = await openRoomsAG(pg);
      const txt = await pg.locator("main.app-main").innerText();
      const cards = await pg.locator("[data-testid^='dispatch-room-card-']").count();
      const demo = /\b(Siti|Farah|Mina|Rani|Lina)\b/.test(txt) || /Rm 30[4-9]/.test(txt);
      record(SEC_AG, "NEG", "AG5: Live mode never falls back to demo rooms when /api/rooms is unavailable (0 room cards, 0 demo names)",
        cards === 0 && !demo, "opened=" + opened + " cards=" + cards + " demo=" + demo + " txt=" + JSON.stringify(txt.slice(0, 200)));
    } catch (err) { record(SEC_AG, "ERR", "Uncaught AG5", false, err.message.slice(0, 260)); }
    harvestAG(e); await e.ctx.close();
  }

  // AG6: roster staff picker shows full staff names
  {
    const src = fs.readFileSync(path.join(WEB_SRC, "screens/AttendanceScreens.tsx"), "utf8");
    record(SEC_AG, "POS", "AG6: Shift & Roster staff picker labels use each staff member's nickname (GR-106)",
      src.includes("<option key={p.id} value={p.id}>{displayName(p)} · {p.dept}</option>"));
  }

  record(SEC_AG, "POS", "AG7: Section AG flows have 0 console errors, 0 page errors, 0 horizontal overflows",
    errsAG.c.length === 0 && errsAG.p.length === 0 && errsAG.o.length === 0,
    "console=" + JSON.stringify(errsAG.c.slice(0, 4)) + " page=" + JSON.stringify(errsAG.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAG.o));
  allConsoleErrors.push(...errsAG.c.map((s) => "AG: " + s));
  allPageErrors.push(...errsAG.p.map((s) => "AG: " + s));
  allOverflows.push(...errsAG.o.map((s) => "AG: " + s));
}
}
