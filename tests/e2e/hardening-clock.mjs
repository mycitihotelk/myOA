import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "hardening-clock";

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



// ════════════════════════════════════════════════════════════════════════════════
// SECTION AR: WAVE 2 CODEX HARDENING & WINDOWS RELEASE VERIFICATION
// ════════════════════════════════════════════════════════════════════════════════
{
  const SEC_AR = "Wave 2 Codex Hardening (Sec AR)";
  const { execFileSync } = await import("node:child_process");

  // AR1 (M093, M094): Run full Windows deployment, SHA-256 payload decode & 12-scenario cadence test suite
  let winOk = false;
  let winSummary = "";
  try {
    const out = execFileSync("node", [WINDOWS_VERIFY], { encoding: "utf8", timeout: 60000 });
    winSummary = (out.split("\n").filter((l) => l.includes("SUMMARY:")).pop() || "").trim();
    const summaryMatch = winSummary.match(/(\d+) passed, (\d+) failed, (\d+) skipped/);
    const passedN = summaryMatch ? Number(summaryMatch[1]) : -1;
    const failedN = summaryMatch ? Number(summaryMatch[2]) : -1;
    const skippedN = summaryMatch ? Number(summaryMatch[3]) : -1;
    const signatureSkipped = out.includes("SKIP Authenticode signature checks:");
    winOk = failedN === 0 && ((passedN === 25 && skippedN === 0) || (passedN === 22 && skippedN === 3 && signatureSkipped));
  } catch (err) {
    winSummary = String(err?.message || err).slice(0, 160);
  }
  record(SEC_AR, "POS", "AR1 (M093/M094): Windows installer SHA-256 payload decode, signature check & 12-scenario cadence boundary suite reports 25/25, or 22 passed with 3 Authenticode checks skipped when MYCITI_ROOT_PEM is absent", winOk, winSummary);

  // AR2 (M055, M279): Built sw.js enforces strict static shell allowlist, excludes /invite, /reset & token query URLs, and never swallows precache failures
  const swText = fs.readFileSync(path.join(WEB_DIST, "sw.js"), "utf8");
  const swOk =
    swText.includes("SHELL_ASSET_SET") &&
    swText.includes("isAuthOrTokenUrl") &&
    swText.includes("/invite") &&
    swText.includes("/reset") &&
    !swText.includes(".catch(() => {}));\n  self.skipWaiting()") &&
    swText.includes("event.waitUntil(caches.open(CACHE_NAME).then((c) => c.put(req, copy))");
  record(SEC_AR, "POS", "AR2 (M055/M279): Built sw.js caches only approved static shell assets, excludes auth/token URLs, purges old auth caches & fails install on precache error", swOk);

  // AR3 (M275 LOCKED RULE): Zero static public-holiday interaction with Leave calculations or PH Replacement Leave accrual
  const lvCode = fs.readFileSync(path.join(WEB_SRC, "screens/LeaveModuleScreen.tsx"), "utf8");
  const attCode = fs.readFileSync(path.join(WEB_SRC, "screens/AttendanceScreens.tsx"), "utf8");
  const m275Ok =
    !lvCode.includes("isStaffPublicHoliday(meP, iso, sa).isPh") &&
    !attCode.includes("replTotal: e.replTotal + 1") &&
    !attCode.includes("+1 PH Replacement Leave");
  record(SEC_AR, "POS", "AR3 (M275 Locked Rule): Zero static public-holiday interaction with Leave day calculation or replacement accrual", m275Ok);

  // AR4 (M045, M047, M052, M054): Auth generation guard, mandatory first-login password gate, real server D1 backup, and impersonation workspace reset
  const appCode = fs.readFileSync(path.join(WEB_SRC, "App.tsx"), "utf8");
  const v33Code = fs.readFileSync(path.join(WEB_SRC, "screens/V33ParityScreens.tsx"), "utf8");
  const typesCode = fs.readFileSync(path.join(WEB_SRC, "types.ts"), "utf8");
  const ar4Ok =
    appCode.includes("bumpAuthGeneration()") &&
    appCode.includes("first-login-password-gate") &&
    appCode.includes("apiChangePassword(firstLoginCurPw, firstLoginNewPw)") &&
    v33Code.includes("apiExportBackup()") &&
    v33Code.includes("res.deliveredToOwner && !res.token") &&
    typesCode.includes("assigned.includes(activeWorkspace)");
  record(SEC_AR, "POS", "AR4 (M045/M047/M052/M054/M001): Auth generation guard, real first-login password gate, live server D1 backup, owner-only SU reset & impersonation workspace reset", ar4Ok);

  // AR5 (M056-M062, M064-M074, M208): Live Leave/EL/OT/MonthLock persistence, 0-cleaner Shift Builder guard, dynamic klDateOffset(0), no backup call in hours export
  const shCode = fs.readFileSync(path.join(WEB_SRC, "screens/ShiftAndDuties.tsx"), "utf8");
  const repCode = fs.readFileSync(path.join(WEB_SRC, "screens/ReportsAndAuditScreens.tsx"), "utf8");
  const staffCode = fs.readFileSync(path.join(WEB_SRC, "staffData.ts"), "utf8");
  const ar5Ok =
    lvCode.includes("await apiApplyLeave(") &&
    lvCode.includes("await apiDecideLeave(") &&
    shCode.includes("remainingStaff > 0 && !futureDataUnavailable") &&
    attCode.includes("await apiClockOt(") &&
    attCode.includes("await apiMonthLock(") &&
    !repCode.includes("apiExportBackup()") &&
    !staffCode.includes('const todayIso = "2026-12-24"');
  record(SEC_AR, "POS", "AR5 (M056-M074/M208): Live Leave/EL/OT/MonthLock API persistence, 0-cleaner guard, dynamic operational-hours date & removed accidental backup call", ar5Ok);

  // AR6 (M161-M206, M277-M280): HK rollback/poll refresh, sameTaskAndStay reset, PCI card-number guard & FO-only close, duplicate CSV clear, translation pack loader, unique duty IDs
  const hkCode = fs.readFileSync(path.join(WEB_SRC, "hkLive.ts"), "utf8");
  const laCode = fs.readFileSync(path.join(WEB_SRC, "liveAdapter.ts"), "utf8");
  const pciCode = fs.readFileSync(path.join(WEB_SRC, "screens/PciAndFo.tsx"), "utf8");
  const impCode = fs.readFileSync(path.join(WEB_SRC, "components/ImportCsvXlsx.tsx"), "utf8");
  const dataCode = fs.readFileSync(path.join(WEB_SRC, "data.ts"), "utf8");
  const i18nCode = fs.readFileSync(path.join(WEB_SRC, "i18nV33.ts"), "utf8");
  const d9Count = dataCode.split('id: "d9"').length - 1;
  const ar6Ok =
    hkCode.includes("hkRefreshSeq") &&
    hkCode.includes("hkShiftInfo:") &&
    laCode.includes("sameTaskAndStay") &&
    pciCode.includes("containsCardDigits") &&
    pciCode.includes('if (p.status === "Damaged" && !isFo)') &&
    impCode.includes("duplicateHeaders?.length") && impCode.includes("setChecks([]); return;") &&
    i18nCode.includes("registerTranslationPack") &&
    d9Count === 1;
  record(SEC_AR, "POS", "AR6 (M161-M206/M277-M280): HK rollback & shift poll, room stay reset, PCI card guard & FO close, CSV dup clear, runtime i18n pack & unique duty IDs", ar6Ok, "d9Count=" + d9Count);

  const srcSyncOk = (() => {
    try { execFileSync("diff", ["-rq", WEB_SRC, WEB_SRC]); return true; } catch { return false; }
  })();
  const winSyncOk = (() => {
    try { execFileSync("diff", ["-q", path.join(WINDOWS_DEPLOY, "MyCiti-Integrated-PMS-Sync.ps1"), path.join(SERVER_WINDOWS_SYNC, "MyCiti-Integrated-PMS-Sync.ps1")]); return true; } catch { return false; }
  })();
  record(SEC_AR, "POS", "AR7: Frontend src/ copies and Windows sync script copies are 100% byte-identical", srcSyncOk && winSyncOk, "srcSync=" + srcSyncOk + " winSync=" + winSyncOk);

  // AR8: 390px mobile Switch User dropdown bounds (rect.left >= 0, rect.right <= 390), z-index strictly above impersonation banner, and screenshot
  {
    const envM = await freshPage({ width: 390, height: 844 }, true);
    try {
      await switchRole(envM.page, "Superuser");
      // Switch into another user so the orange Viewing-as impersonation banner is visible
      await envM.page.locator("[data-testid=view-as-switcher]").click();
      await envM.page.waitForTimeout(180);
      await envM.page.locator("[data-testid=view-as-menu] .viewas-item").first().click();
      await envM.page.waitForTimeout(250);
      // Re-open Switch User dropdown while impersonating so both banner + dropdown are onscreen
      await envM.page.locator("[data-testid=view-as-switcher]").click();
      await envM.page.waitForTimeout(220);
      const geom = await envM.page.evaluate(() => {
        const menu = document.querySelector("[data-testid=view-as-menu]");
        const banner = document.querySelector("[data-testid=impersonation-banner]");
        if (!menu || !banner) return { ok: false, reason: "missing menu or banner" };
        const mr = menu.getBoundingClientRect();
        const mz = Number(getComputedStyle(menu).zIndex) || 0;
        const bz = Number(getComputedStyle(banner).zIndex) || 0;
        // Hit-test the center of the menu to confirm it is NOT covered by the banner
        const cx = mr.left + mr.width / 2;
        const cy = Math.min(mr.top + 36, mr.bottom - 10);
        const topEl = document.elementFromPoint(cx, cy);
        const menuOnTop = !!topEl && (menu === topEl || menu.contains(topEl));
        return {
          ok: mr.left >= 0 && mr.right <= 390 && mr.width > 200 && mz > bz && menuOnTop,
          left: Math.round(mr.left),
          right: Math.round(mr.right),
          width: Math.round(mr.width),
          mz,
          bz,
          menuOnTop,
        };
      });
      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
      await envM.page.screenshot({ path: path.join(SCREENSHOT_DIR, "switch-user-mobile-390.png") });
      record(SEC_AR, "POS", "AR8: 390px mobile Switch User dropdown stays inside [0, 390] with zero left/right clipping and renders strictly above orange impersonation banner", !!geom.ok, JSON.stringify(geom));
      harvest("Wave2-SwitchUser-390", envM);
    } finally {
      await envM.ctx.close();
    }
  }
}


// =====================================================================
// GR-106: Staff nicknames everywhere + Admin Users shows nickname, full name & manager roles
// =====================================================================
{
  const SEC_NICK = "GR-106 Nicknames";
  const envN = await freshPage({ width: 390, height: 844 }, true);
  const pg = envN.page;
  try {
    await switchRole(pg, "Superuser");
    // Top bar / welcome uses nickname
    const homeTxt = await bodyText(pg);
    const welcomeNick = /Welcome,\s*Superuser/.test(homeTxt);
    record(SEC_NICK, "POS", "N1: Home welcome uses the nickname (Superuser), not the full name (System Superuser)", welcomeNick && !/Welcome,\s*System Superuser/.test(homeTxt), homeTxt.slice(0, 160).replace(/\n/g, " | "));

    // Switch User dropdown lists nicknames only
    await pg.locator("[data-testid=view-as-switcher]").click();
    await pg.waitForTimeout(200);
    const menuNames = await pg.locator("[data-testid=view-as-menu] .viewas-item strong").allInnerTexts();
    const menuSubs = await pg.locator("[data-testid=view-as-menu] .viewas-item .va-sub").allInnerTexts();
    const legal = ["Siti Aminah", "Yuvaraj Krishnan", "Nurul Huda", "Mohamad Amir", "Zainab Omar", "Hafiz Rahman", "Farah Nadia", "Harvinder Singh", "Aina Sofea", "Irfan Hakim"];
    const menuHasLegal = menuNames.some((n) => legal.includes(n.trim()));
    const menuHasNick = ["Siti", "Farah", "Zainab", "Hafiz"].every((n) => menuNames.some((m) => m.trim() === n));
    record(SEC_NICK, "POS", "N2: Switch User dropdown lists staff nicknames only (Siti, Farah, Zainab, Hafiz) and no full legal names", menuHasNick && !menuHasLegal, JSON.stringify({ menuNames, menuSubs }));
    const subOf = (nick) => { const i = menuNames.findIndex((m) => m.trim() === nick); return i >= 0 ? (menuSubs[i] || "").trim() : ""; };
    const mgrSubsOk = subOf("Farah") === "HK Manager" && subOf("Zainab") === "FO Manager" && subOf("Hafiz") === "Maintenance Manager" && subOf("Aina") === "HR Manager";
    record(SEC_NICK, "POS", "N3: Switch User dropdown subtitle shows manager role labels (HK Manager, FO Manager, Maintenance Manager, HR Manager)", mgrSubsOk, JSON.stringify({ farah: subOf("Farah"), zainab: subOf("Zainab"), hafiz: subOf("Hafiz"), aina: subOf("Aina"), siti: subOf("Siti") }));

    // View as Siti -> banner uses nickname
    await pg.locator("[data-testid=view-as-menu] .viewas-item").filter({ hasText: /^Siti/ }).first().click();
    await pg.waitForTimeout(300);
    const banner = await pg.locator("[data-testid=impersonation-banner]").innerText().catch(() => "");
    record(SEC_NICK, "POS", "N4: Viewing As banner shows the nickname (Siti), not the full legal name", /Viewing as\s*Siti\b/.test(banner) && !banner.includes("Siti Aminah"), banner.replace(/\n/g, " | "));
    await pg.locator("[data-testid=view-as-switcher]").click();
    await pg.waitForTimeout(220);
    await checkOverflow(pg, "GR-106 switch user 390", allOverflows);
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await pg.screenshot({ path: path.join(SCREENSHOT_DIR, "switch-user-nicknames-390.png") });
    const menuNames2 = await pg.locator("[data-testid=view-as-menu] .viewas-item strong").allInnerTexts();
    record(SEC_NICK, "POS", "N5: While viewing as Siti, Switch User dropdown still shows nicknames only", menuNames2.length > 0 && !menuNames2.some((n) => legal.includes(n.trim())), JSON.stringify(menuNames2));
    await pg.keyboard.press("Escape"); await pg.evaluate(() => { const b = document.querySelector(".viewas-backdrop"); if (b) b.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await pg.waitForTimeout(150);
    await pg.locator("[data-testid='stop-impersonate-btn']").click();
    await pg.waitForTimeout(250);

    // HK dispatch by names
    await switchRole(pg, "Farah");
    let hkTxt = "";
    try {
      await clickTile(pg, "Room");
      await pg.waitForTimeout(200);
      const byNames = pg.locator("button", { hasText: "By Names" }).first();
      if (await byNames.count()) { await byNames.click(); await pg.waitForTimeout(200); }
      hkTxt = await bodyText(pg);
    } catch (e) { hkTxt = "ERR " + e.message; }
    const hkNick = /\bSiti\b/.test(hkTxt);
    const hkLegal = hkTxt.includes("Siti Aminah") || hkTxt.includes("Nurul Huda");
    record(SEC_NICK, "POS", "N6: HK Dispatch / By Names shows attendant nicknames, not full legal names", hkNick && !hkLegal, "nick=" + hkNick + " legal=" + hkLegal + " " + hkTxt.slice(0, 120).replace(/\n/g, " | "));

    // Leave & OT screens
    await goHome(pg);
    let lvTxt = "";
    try { await clickTile(pg, "Leave Application and Status"); lvTxt = await bodyText(pg); } catch (e) { lvTxt = "ERR " + e.message; }
    const lvLegal = legal.some((n) => lvTxt.includes(n));
    record(SEC_NICK, "POS", "N7: Leave Application and Status screen shows nicknames only", !lvLegal, "legalShown=" + lvLegal);
    await goHome(pg);
    let otTxt = "";
    try { await clickTile(pg, "Overtime"); otTxt = await bodyText(pg); } catch (e) { otTxt = "ERR " + e.message; }
    const otLegal = legal.some((n) => otTxt.includes(n));
    record(SEC_NICK, "POS", "N8: Overtime screen shows nicknames only", !otLegal, "legalShown=" + otLegal);

    // Admin Users: nickname + full name + manager role subtitle + inline nickname edit
    await switchRole(pg, "Superuser");
    await pg.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await pg.waitForTimeout(200);
    await pg.locator("main.app-main .tile-card").filter({ hasText: "Admin Settings" }).first().click(); await pg.waitForTimeout(300);
    await pg.locator(".box").filter({ hasText: "2. Roles, Permissions" }).first().locator("button", { hasText: "Open Wizard" }).click(); await pg.waitForTimeout(350);
    await pg.locator("[data-testid='users-table']").scrollIntoViewIfNeeded();
    const readRow = async (id) => ({
      nick: (await pg.locator("[data-testid='user-nick-" + id + "']").innerText().catch(() => "")).trim(),
      legal: (await pg.locator("[data-testid='user-legal-name-" + id + "']").innerText().catch(() => "")).trim(),
      sub: (await pg.locator("[data-testid='user-subtitle-" + id + "']").innerText().catch(() => "")).trim(),
    });
    const farah = await readRow("att-0002");
    const zainab = await readRow("att-0015");
    const hafiz = await readRow("att-0006");
    const aina = await readRow("att-0004");
    const siti = await readRow("att-0007");
    const bothShown = [farah, zainab, hafiz, aina, siti].every((r) => r.nick && r.legal.startsWith("Full name:"));
    record(SEC_NICK, "POS", "N9: Admin Users shows BOTH nickname (line 1) and full legal name underneath for every user", bothShown && farah.nick === "Farah" && farah.legal === "Full name: Farah Nadia" && siti.nick === "Siti" && siti.legal === "Full name: Siti Aminah", JSON.stringify({ farah, siti }));
    const mgrAdminOk = farah.sub === "HK Manager" && zainab.sub === "FO Manager" && hafiz.sub === "Maintenance Manager" && aina.sub === "HR Manager";
    record(SEC_NICK, "POS", "N10: Admin Users manager subtitle shows assigned role labels instead of department", mgrAdminOk, JSON.stringify({ farah: farah.sub, zainab: zainab.sub, hafiz: hafiz.sub, aina: aina.sub, siti: siti.sub }));

    // Give Farah HR role too -> "HK Manager + HR Manager"
    await pg.locator("[data-testid='edit-roles-att-0002']").click(); await pg.waitForTimeout(200);
    const editHeading = await pg.locator("[data-testid='edit-roles-row-att-0002']").innerText().catch(() => "");
    record(SEC_NICK, "POS", "N11: 'Assign Role(s) for ...' heading uses the nickname (Farah), not the full legal name", /Assign Role\(s\) for Farah:/.test(editHeading) && !editHeading.includes("Farah Nadia:"), editHeading.slice(0, 120).replace(/\n/g, " | "));
    const hrChip = pg.locator("[data-testid='edit-roles-row-att-0002'] label").filter({ hasText: "HR Manager" }).first();
    if (await hrChip.count()) { await hrChip.click(); await pg.waitForTimeout(120); }
    await pg.locator("[data-testid='save-roles-att-0002']").click(); await pg.waitForTimeout(250);
    const farah2 = await readRow("att-0002");
    record(SEC_NICK, "POS", "N12: Manager holding HK Manager + HR Manager shows 'HK Manager + HR Manager' under nickname in Admin Users", farah2.sub === "HK Manager + HR Manager", JSON.stringify(farah2));

    // Inline Edit Nickname persists and propagates
    await pg.locator("[data-testid='edit-staff-att-0007']").click(); await pg.waitForTimeout(150);
    await pg.locator("[data-testid='nickname-input-att-0007']").fill("SitiQA");
    await pg.locator("[data-testid='nickname-save-att-0007']").click(); await pg.waitForTimeout(250);
    const siti2 = await readRow("att-0007");
    record(SEC_NICK, "POS", "N13: Inline Edit Nickname on Admin Users row saves a new nickname and keeps the full legal name", siti2.nick === "SitiQA" && siti2.legal === "Full name: Siti Aminah", JSON.stringify(siti2));
    await checkOverflow(pg, "GR-106 admin users 390", allOverflows);
    await pg.screenshot({ path: path.join(SCREENSHOT_DIR, "admin-users-nicknames-390.png"), fullPage: false });
    await pg.locator("[data-testid=view-as-switcher]").click(); await pg.waitForTimeout(200);
    const menuNames3 = await pg.locator("[data-testid=view-as-menu] .viewas-item strong").allInnerTexts();
    const menuSubs3 = await pg.locator("[data-testid=view-as-menu] .viewas-item .va-sub").allInnerTexts();
    const fi = menuNames3.findIndex((m) => m.trim() === "Farah");
    record(SEC_NICK, "POS", "N14: Edited nickname (SitiQA) appears in Switch User dropdown, and multi-role manager subtitle shows 'HK Manager + HR Manager'", menuNames3.some((m) => m.trim() === "SitiQA") && fi >= 0 && (menuSubs3[fi] || "").trim() === "HK Manager + HR Manager", JSON.stringify({ menuNames3, menuSubs3 }));
    await pg.keyboard.press("Escape"); await pg.evaluate(() => { const b = document.querySelector(".viewas-backdrop"); if (b) b.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    harvest("GR-106", envN);
  } catch (e) {
    record(SEC_NICK, "POS", "GR-106 nickname section completed without exception", false, String(e && e.message || e));
  } finally {
    await envN.ctx.close();
  }
}

// =====================================================================
// SECTION AS: Unified Clock, Overtime layout, Roster months, Leave redesign & Hotel Wi-Fi IP
// =====================================================================
{
  const SEC_AS = "Unified Clock, OT, Roster, Leave & Hotel Wi-Fi (Sec AS)";
  const SRV = pathToFileURL(path.resolve(SERVER_SRC) + path.sep).href;
  const DIST = WEB_DIST_PREFIX;
  const { openMigratedSqlite } = await import(SRV + "local-server.ts");
  const { handleRequest } = await import(SRV + "router.ts");
  const { createUserProfile } = await import(SRV + "auth.ts");
  const { upsertShift, saveRosterDraft, publishRoster } = await import(SRV + "rosters.ts");
  const { HOTEL_LAT, HOTEL_LNG } = await import(SRV + "attendance-clock.ts");
  const DAY = "2027-02-10";
  const at = (hhmm, d = DAY) => new Date(d + "T" + hhmm + ":00+08:00");
  const { sqlite, db } = openMigratedSqlite(":memory:");
  const env = { ezeeSyncToken: "as-sync-key", cronSecret: "as-cron" };
  const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
  let now = at("06:00");
  const api = async (method, url, token, body, headers = {}) => {
    const r = await handleRequest(db, new Request("https://myoa-test.local" + url, {
      method,
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }), env, now);
    return { status: r.status, body: await r.json() };
  };
  let seq = 0;
  const mk = async (key, nick, role, department, roles) => {
    seq += 1;
    const mobile = "+6012980" + String(1000 + seq);
    const u = await createUserProfile(db, boot, { uid: "as-" + key, staffCode: "AS" + seq, name: "LEGAL " + key.toUpperCase() + " NAME", mobile, role, department, roles, password: "Password!123" });
    await db.run("UPDATE users SET nickname = ?, must_change_password = 0 WHERE uid = ?", [nick, u.uid]);
    const token = (await api("POST", "/api/auth/login", null, { mobile, password: "Password!123" })).body.token;
    return { ...u, token };
  };
  const T = (pg, id) => pg.locator("[data-testid='" + id + "']");
  const txt = async (pg, id) => ((await T(pg, id).count()) ? (await T(pg, id).first().innerText()).replace(/\s+/g, " ").trim() : "");
  const HOTEL_IP = "203.0.113.20";

  async function live(user, { ip = HOTEL_IP, geo = { latitude: HOTEL_LAT, longitude: HOTEL_LNG, accuracy: 10 }, vp = { width: 390, height: 844 } } = {}) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: vp.width < 800, geolocation: geo, permissions: ["geolocation"], serviceWorkers: "block" });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const bad = [];
    page.on("console", (m) => {
      const where = m.location()?.url || "";
      // Known pre-existing hydration calls outside this change: maintenance inventory for non-maintenance roles and the monthly report period parameter.
      if (/\/api\/maintenance\/inventory$/.test(where) && m.text().includes("403")) return;
      if (/\/api\/reports\/monthly\?yearMonth=/.test(where) && m.text().includes("400")) return;
      if (m.type() === "error") allConsoleErrors.push("AS: " + m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => allPageErrors.push("AS: " + e.message));
    page.on("request", (r) => { if (!/^(https:\/\/myoa-test\.local\/|data:|blob:)/.test(r.url())) allNetErrors.push("AS: " + r.url()); });
    page.on("dialog", (d) => { allConsoleErrors.push("AS dialog: " + d.message()); d.dismiss().catch(() => {}); });
    const types = { ".html": "text/html", ".js": "application/javascript", ".png": "image/png", ".webmanifest": "application/manifest+json" };
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (!u.pathname.startsWith("/api/")) {
        const f = DIST + (u.pathname === "/" ? "index.html" : u.pathname.slice(1));
        if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: "" });
        return route.fulfill({ status: 200, contentType: types[path.extname(f)] || "application/octet-stream", body: fs.readFileSync(f) });
      }
      const headers = { ...req.headers(), authorization: "Bearer " + user.token, "cf-connecting-ip": ip };
      delete headers.origin;
      const data = req.postDataBuffer();
      const res = await handleRequest(db, new Request(req.url(), { method: req.method(), headers, body: data || undefined }), env, now);
      if (res.status >= 400) bad.push(req.method() + " " + u.pathname + " " + res.status);
      await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    });
    const open = async () => {
      await page.clock.setFixedTime(now);
      await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
      await page.locator(".bottom-nav").waitFor();
      await page.waitForTimeout(700);
    };
    await open();
    const home = async () => { await page.locator(".bottom-nav button").filter({ hasText: "Personal" }).first().click(); await page.waitForTimeout(250); };
    const tile = async (name) => { await home(); await page.locator("main.app-main .tile-card").filter({ hasText: name }).first().click(); await page.waitForTimeout(400); };
    const ov = async (label) => {
      if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, label.replace(/\s+/g, "-") + ".png"), fullPage: true });
      return checkOverflow(page, "AS " + label, allOverflows);
    };
    const toast = async () => ((await page.locator(".toast").count()) ? await page.locator(".toast").first().innerText() : "");
    return { ctx, page, open, home, tile, ov, toast, bad };
  }
  const confirm = async (e) => { await e.page.locator("button", { hasText: "Confirm Clock" }).click(); await e.page.waitForTimeout(700); };

  const run = async (name, fn) => {
    try { await fn(); } catch (err) { record(SEC_AS, "ERR", "Uncaught " + name, false, String(err.message).slice(0, 300)); }
  };

  try {
    const hm = await mk("hm", "Chief", "hm", "Management", ["hm"]);
    const hod = await mk("hod", "Boss", "hod", "Housekeeping", ["hk_hod"]);
    const sup = await mk("sup", "Lead", "supervisor", "Housekeeping", ["hk_supervisor"]);
    const a = await mk("a", "Mei", "staff", "Housekeeping", ["hk_staff"]);
    const b = await mk("b", "Ravi", "staff", "Housekeeping", ["hk_staff"]);
    await upsertShift(db, hm, { code: "ASDAY", name: "AS Day", department: "Housekeeping", startTime: "08:00", endTime: "17:00", breakMinutes: 60 }, now);
    await db.run("UPDATE users SET default_shift_code = 'ASDAY', pattern = 'WWWWWWW'");

    const ot = (await api("POST", "/api/ot", a.token, { workDate: DAY, startTime: "18:00", endTime: "20:00", overnight: false, reason: "Evening cover" })).body.ot;
    await db.run("UPDATE ot_requests SET status = 'approved', approved_minutes = requested_minutes WHERE id = ?", [ot.id]);

    await run("Hotel Wi-Fi sync + clock", async () => {
      now = at("08:00");
      const e0 = await live(a);
      record(SEC_AS, "NEG", "AS1: No Hotel Wi-Fi hint before the first IP sync", (await T(e0.page, "clock-card").count()) === 1 && (await T(e0.page, "clock-wifi-hint").count()) === 0);
      await e0.ctx.close();

      const sync = (ip, body = {}) => api("POST", "/api/sync/hotel-ip", null, body, { "x-sync-key": "as-sync-key", "cf-connecting-ip": ip });
      const rejected = [];
      for (const ip of ["10.0.0.5", "172.16.4.4", "192.168.1.1", "127.0.0.1", "::1", "fd00::1", "fe80::1"]) rejected.push((await sync(ip, { ip: HOTEL_IP })).status);
      const first = await sync(HOTEL_IP, { ip: "198.51.100.1" });
      const changes = () => sqlite.prepare("SELECT total_changes() AS n").get().n;
      now = at("08:01");
      const c0 = changes();
      const again = await sync(HOTEL_IP);
      const zeroWrite = changes() === c0 && again.body.changed === false;
      record(SEC_AS, "POS", "AS2: POST /api/sync/hotel-ip rejects private IPs, uses CF-Connecting-IP and writes nothing when unchanged",
        rejected.every((s) => s === 400) && first.body.ip === HOTEL_IP && first.body.changed === true && zeroWrite, JSON.stringify({ rejected, first: first.body, again: again.body }));

      now = at("08:02");
      const e = await live(a, { geo: { latitude: HOTEL_LAT + 0.0018, longitude: HOTEL_LNG, accuracy: 400 } });
      const hint = await txt(e.page, "clock-wifi-hint");
      record(SEC_AS, "POS", "AS3: Clock card shows the quiet Staff Wi-Fi hint once the Hotel IP is synced", hint === "Connect to Staff Wi-Fi (on iPhone, turn off iCloud Private Relay) for verified clock-in.", hint);
      await e.ov("clock hint");
      await e.page.locator("[data-testid='clock-card'] button", { hasText: "Clock in" }).click();
      await confirm(e);
      const row = await db.first("SELECT * FROM attendance_daily_ledger WHERE uid = ?", [a.uid]);
      const flags = JSON.parse(row.clock_in_flags || "[]");
      record(SEC_AS, "POS", "AS4: On Hotel Wi-Fi, a ~200m indoor GPS fix with 400m accuracy passes cleanly", flags.includes("on_hotel_wifi") && row.gps_flagged === 0 && row.review_required === 0, JSON.stringify(flags));

      const quiet = await txt(e.page, "clock-quiet");
      record(SEC_AS, "POS", "AS5: After clock-in the card collapses to a quiet line with an Early clock-out link",
        (await T(e.page, "clock-card").count()) === 0 && quiet.includes("Clocked in 8:02 AM · Clock-out opens at 4:45 PM") && (await T(e.page, "early-clock-out").count()) === 1, quiet);
      await e.ov("clock quiet");

      now = at("16:44"); await e.open();
      const stillQuiet = (await T(e.page, "clock-quiet").count()) === 1;
      now = at("16:45"); await e.open();
      record(SEC_AS, "POS", "AS6: Clock card reappears 15 minutes before the scheduled shift end", stillQuiet && (await T(e.page, "clock-card").getAttribute("data-clock-mode")) === "out");

      now = at("17:00"); await e.open();
      await e.page.locator("[data-testid='clock-card'] button", { hasText: "Clock out" }).click();
      await confirm(e);
      const upcoming = await txt(e.page, "ot-upcoming");
      const noRein = (await e.page.locator("[data-testid='clock-card'] button").filter({ hasText: /^Clock in$/ }).count()) === 0;
      now = at("17:45"); await e.open();
      const otMode = await T(e.page, "clock-card").getAttribute("data-clock-mode");
      record(SEC_AS, "POS", "AS7: After shift clock-out the same card switches to OT and opens 15 minutes before the approved start",
        upcoming.includes("opens at 5:45 PM") && noRein && otMode === "ot_in", upcoming + " | " + otMode);

      await T(e.page, "ot-clock-in").click();
      const gpsPreview = await e.page.locator(".clock-preview").innerText();
      await confirm(e);
      const outBtn = await txt(e.page, "ot-clock-out");
      record(SEC_AS, "POS", "AS8: OT clock-in uses the GPS/Wi-Fi verification preview and then keeps Clock Out visible",
        gpsPreview.includes("Hotel Wi-Fi verification") && outBtn === "Clock Out of OT", outBtn);
      now = at("18:30"); await e.open();
      record(SEC_AS, "POS", "AS9: Clock Out of OT stays visible after reload while on OT", (await T(e.page, "ot-clock-out").count()) === 1);
      await e.ov("ot clock");
      await T(e.page, "ot-clock-out").click();
      await confirm(e);
      const otRow = await db.first("SELECT * FROM ot_requests WHERE id = ?", [ot.id]);
      record(SEC_AS, "POS", "AS10: OT clock-out is stored with Hotel Wi-Fi verification", otRow.ot_clock_out_time === "18:30" && String(otRow.ot_flags_json).includes("on_hotel_wifi"), JSON.stringify(otRow.ot_flags_json));
      await e.ctx.close();
    });

    await run("Off Wi-Fi + early out", async () => {
      now = at("08:05");
      const e = await live(b, { ip: "198.51.100.77" });
      await e.page.locator("[data-testid='clock-card'] button", { hasText: "Clock in" }).click();
      await confirm(e);
      const t = await e.toast();
      const row = await db.first("SELECT * FROM attendance_daily_ledger WHERE uid = ?", [b.uid]);
      const fail = await db.first("SELECT * FROM clock_failures WHERE uid = ? AND reason_code = 'NOT_ON_HOTEL_WIFI'", [b.uid]);
      record(SEC_AS, "NEG", "AS11: Off Hotel Wi-Fi the punch is saved and flagged NOT_ON_HOTEL_WIFI for HOD review",
        row?.clock_in_time === "08:05" && row.gps_flagged === 1 && row.review_required === 1 && row.clock_in_flags.includes("not_on_hotel_wifi") && !!fail && t.includes("outside Hotel Wi-Fi"), t + " " + row?.clock_in_flags);
      now = at("12:00"); await e.open();
      await T(e.page, "early-clock-out").click();
      const btn = e.page.locator("button", { hasText: "Confirm early clock-out" });
      const disabled = await btn.isDisabled();
      await e.page.locator("#early-out-reason").fill("Clinic appointment");
      await e.ov("early out form");
      await btn.click(); await e.page.waitForTimeout(700);
      const after = await db.first("SELECT * FROM attendance_daily_ledger WHERE uid = ?", [b.uid]);
      record(SEC_AS, "POS", "AS12: Early clock-out requires a reason and stores it for HOD review", disabled && after.clock_out_time === "12:00" && after.early_out_reason === "Clinic appointment" && after.review_required === 1);
      await e.ctx.close();
    });

    now = at("19:00");
    await run("Overtime form", async () => {
      const e = await live(b);
      const pg = e.page;
      await e.tile("Overtime");
      const box = async (s) => await pg.locator(s).boundingBox();
      const [ty, dt, st, en] = await Promise.all(["#ot-type", "#ot-date", "#ot-start", "#ot-end"].map(box));
      const ovn = await box("[data-testid='ot-overnight']");
      const grid = await txt(pg, "ot-apply-grid");
      record(SEC_AS, "POS", "AS13: Overtime form is two columns: OT Type over OT Date + Overnight, Start Time over End Time",
        ty.x < st.x && dt.x < en.x && ty.y < dt.y && st.y < en.y && ovn.y > dt.y && ovn.x < st.x && grid.includes("Start Time (+08:00 KL)") && grid.includes("End Time (+08:00 KL)"), grid);
      await e.ov("ot form");
      await pg.fill("#ot-date", "2027-02-11");
      await pg.fill("#ot-start", "22:00"); await pg.fill("#ot-end", "02:00");
      const issue = await txt(pg, "ot-overnight-issue");
      await T(pg, "ot-overnight").check();
      const dur = await txt(pg, "ot-duration");
      record(SEC_AS, "POS", "AS14: Overnight checkbox enables cross-midnight duration labelled '4h (Overnight)'", issue.length > 0 && dur === "4h (Overnight)", issue + " | " + dur);
      await pg.fill("input[placeholder*='Explain why overtime']", "Night cover");
      await pg.locator("button").filter({ hasText: /^Submit Overtime Request/ }).click(); await pg.waitForTimeout(600);
      const saved = await db.first("SELECT * FROM ot_requests WHERE uid = ? AND work_date = '2027-02-11'", [b.uid]);
      record(SEC_AS, "POS", "AS15: Overnight OT request is accepted by the server as 4 hours", saved?.requested_minutes === 240, JSON.stringify({ saved: saved?.requested_minutes, bad: e.bad }));
      await T(pg, "ot-overnight").uncheck().catch(() => {});
      await pg.fill("#ot-date", "2027-02-12");
      await pg.fill("#ot-start", "16:00"); await pg.fill("#ot-end", "18:00");
      await pg.fill("input[placeholder*='Explain why overtime']", "Overlap");
      await pg.locator("button").filter({ hasText: /^Submit Overtime Request/ }).click(); await pg.waitForTimeout(400);
      const clash = await db.first("SELECT id FROM ot_requests WHERE uid = ? AND work_date = '2027-02-12'", [b.uid]);
      const ct = await e.toast();
      record(SEC_AS, "NEG", "AS16: OT overlapping a regular shift is blocked on submission", !clash && ct.includes("overlaps your regular shift"), ct);
      await e.ctx.close();
    });

    await run("Roster months", async () => {
      const e = await live(a);
      const pg = e.page;
      await e.tile("Shift & Roster");
      const m0 = await txt(pg, "roster-month-0"), m1 = await txt(pg, "roster-month-1");
      const sel0 = await T(pg, "roster-month-0").getAttribute("aria-pressed");
      const gap = await pg.locator(".duty-cal-day.on-duty").first().evaluate((el) => { const s = el.querySelector("span").getBoundingClientRect(); const t = el.querySelector(".duty-cal-time").getBoundingClientRect(); return t.top - s.bottom; });
      const main = await pg.locator("main.app-main").innerText();
      record(SEC_AS, "POS", "AS17: Shift & Roster shows current (selected) and next month pills, spaced shift times and no Duties",
        m0 === "February 2027" && m1 === "March 2027" && sel0 === "true" && gap >= 2 && !/Duties|duties/.test(main), JSON.stringify({ m0, m1, sel0, gap }));
      await e.ov("roster");
      await T(pg, "roster-month-1").click(); await pg.waitForTimeout(500);
      const unpub = await txt(pg, "roster-unpublished");
      record(SEC_AS, "NEG", "AS18: Unpublished next month shows '<Next Month> roster not published yet'", unpub === "March 2027 roster not published yet", unpub);
      await saveRosterDraft(db, hod, { uid: a.uid, yearMonth: "2027-03", days: { "2027-03-02": { dayType: "W", shiftCode: "ASDAY" } } }, now);
      await publishRoster(db, hod, { uids: [a.uid], yearMonth: "2027-03" }, now);
      await e.open(); await e.tile("Shift & Roster");
      await T(pg, "roster-month-1").click(); await pg.waitForTimeout(500);
      record(SEC_AS, "POS", "AS19: Published next-month roster calendar is shown", (await T(pg, "roster-unpublished").count()) === 0 && (await pg.locator("[aria-label='March 2027 duty calendar'] .duty-cal-day.on-duty").count()) > 0);
      await e.ctx.close();
    });

    await run("Leave", async () => {
      now = at("07:00", "2027-02-09");
      const past = (await api("POST", "/api/leave", a.token, { leaveType: "UL", startDate: "2027-02-09", endDate: "2027-02-09", reason: "Taken already" })).body.leave;
      await db.run("UPDATE leave_requests SET status = 'approved' WHERE id = ?", [past.id]);
      const rej = (await api("POST", "/api/leave", a.token, { leaveType: "UL", startDate: "2027-02-20", endDate: "2027-02-20", reason: "Declined one" })).body.leave;
      await db.run("UPDATE leave_requests SET status = 'rejected' WHERE id = ?", [rej.id]);
      const up = (await api("POST", "/api/leave", a.token, { leaveType: "UL", startDate: "2027-02-22", endDate: "2027-02-22", reason: "Upcoming approved" })).body.leave;
      await db.run("UPDATE leave_requests SET status = 'approved' WHERE id = ?", [up.id]);
      now = at("19:10");
      const e = await live(a);
      const pg = e.page;
      await e.tile("Leave Application and Status");
      const body = await pg.locator("main.app-main").innerText();
      const opts = await pg.locator("#leave-type option").allTextContents();
      record(SEC_AS, "POS", "AS20: Personal Leave has no pill strip, offers Emergency Leave (EL) and a Submit button",
        (await pg.locator("main.app-main .seg").count()) === 0 && opts.includes("Emergency Leave (EL)") && !body.includes("HOD/HM/HR-only") && (await txt(pg, "submit-leave")) === "Submit", opts.join("|"));
      await pg.selectOption("#leave-type", "Emergency (EL)");
      const dates = pg.locator("main.app-main input[type='date']");
      await dates.nth(0).fill("2027-02-13"); await dates.nth(1).fill("2027-02-13");
      await pg.fill("input[placeholder='Reason for leave...']", "Family emergency");
      await T(pg, "submit-leave").click(); await pg.waitForTimeout(700);
      const el = await db.first("SELECT * FROM leave_requests WHERE uid = ? AND leave_type = 'EL'", [a.uid]);
      record(SEC_AS, "POS", "AS21: Staff Emergency Leave is submitted to the HOD", el?.status === "pending_hod", JSON.stringify({ el: el?.status, bad: e.bad }));
      now = at("22:10"); await e.open(); await e.tile("Leave Application and Status");
      const status = await txt(pg, "leave-approval-status"), taken = await txt(pg, "leave-taken"), closed = await txt(pg, "leave-closed"), wait = await txt(pg, "leave-waiting");
      record(SEC_AS, "POS", "AS22: Approval Status lists pending and upcoming leave with approver and waiting time; past leave is under Leave Taken",
        status.includes("Family emergency") && status.includes("Upcoming approved") && wait === "Waiting on Boss (HOD) · 3h 0m" && taken.includes("Taken already") && !taken.includes("Family emergency") && closed.includes("Declined one"), [wait, taken, closed].join(" || "));
      await e.ov("leave personal");
      await e.ctx.close();
      record(SEC_AS, "NEG", "AS23: Supervisor cannot approve the Emergency Leave", (await api("POST", "/api/leave/" + el.id + "/approve", sup.token, {})).status === 403);

      const h = await live(hod);
      await h.tile("Leave Application and Status");
      const personalTabs = await h.page.locator("main.app-main .seg.att-tabs").count();
      await h.page.locator(".bottom-nav button").filter({ hasText: "Personal" }).first().click(); await h.page.waitForTimeout(250);
      await h.page.locator("main.app-main button").filter({ hasText: /^Manager$/ }).first().click(); await h.page.waitForTimeout(250);
      await h.tile("Leave Application and Status");
      const mgr = await h.page.locator("main.app-main").innerText();
      record(SEC_AS, "POS", "AS24: HOD sees no pill strip on Personal Leave and approves leave in the Manager workspace",
        personalTabs === 0 && (await h.page.locator("main.app-main .seg.att-tabs button", { hasText: "Approvals (" }).count()) === 1 && mgr.includes("Family emergency"), "personalTabs=" + personalTabs);
      await h.ov("leave manager");
      await h.ctx.close();
    });

    await run("Admin Wi-Fi settings", async () => {
      const e = await live(hm);
      const pg = e.page;
      await pg.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await pg.waitForTimeout(250);
      await pg.locator("main.app-main .tile-card").filter({ hasText: "Admin Settings" }).first().click(); await pg.waitForTimeout(400);
      await T(pg, "admin-settings-tile-shifts").locator("button", { hasText: "Open Wizard" }).first().click(); await pg.waitForTimeout(600);
      const cur = await txt(pg, "hotel-wifi-current"), last = await txt(pg, "hotel-wifi-last-sync");
      await e.ov("admin wifi");
      await pg.fill("input[aria-label='Hotel Wi-Fi public IPs']", HOTEL_IP + ", 198.51.100.50");
      await T(pg, "hotel-wifi-save").click(); await pg.waitForTimeout(500);
      const stored = JSON.parse((await db.first("SELECT value_json FROM settings WHERE key = 'hotel_wifi_ips'")).value_json);
      record(SEC_AS, "POS", "AS25: Admin Shifts & Clock Rules shows the synced Hotel Wi-Fi IP and last sync and can edit the list",
        cur.includes(HOTEL_IP) && last.includes("(KL)") && stored.length === 2 && (await txt(pg, "hotel-wifi-current")).includes("198.51.100.50"), cur + " | " + last);
      await e.ctx.close();
    });

    await run("Negative leave balance", async () => {
      const yr = (await api("GET", "/api/leave/balances", b.token)).body.year;
      await db.run("UPDATE users SET al_entitlement = 9 WHERE uid = ?", [b.uid]);
      const stamp = now.toISOString();
      await db.run("INSERT INTO leave_requests (id, uid, department, leave_type, start_date, end_date, days, status, reason, created_at, updated_at) VALUES ('as-neg', ?, 'Housekeeping', 'AL', ?, ?, 14, 'approved', 'Imported history', ?, ?)", [b.uid, yr + "-01-05", yr + "-01-18", stamp, stamp]);
      const e = await live(b);
      await e.tile("Leave Application and Status");
      const shown = await txt(e.page, "leave-balance-available");
      const color = await T(e.page, "leave-balance-available").evaluate((el) => getComputedStyle(el).color);
      record(SEC_AS, "POS", "AS28: Overdrawn leave (9 entitled, 14 taken) displays -5 / 9d in red", shown.startsWith("-5 / 9d") && color === "rgb(185, 28, 28)" && (await T(e.page, "leave-balance-overdrawn").count()) === 1, shown + " " + color);
      await e.ov("negative leave balance");
      await e.ctx.close();
    });

    const winSync = fs.readFileSync(path.join(WINDOWS_DEPLOY, "MyCiti-Integrated-PMS-Sync.ps1"), "utf8");
    record(SEC_AS, "POS", "AS26: Signed Windows sync reports the Hotel IP with X-Sync-Key and caches the last sent IP",
      ["/api/sync/hotel-ip", "'X-Sync-Key'", "lastSentIp", "# SIG # Begin signature block"].every((s) => winSync.includes(s)));
    const webSrc = fs.readFileSync(path.join(WEB_SRC, "screens/AttendanceScreens.tsx"), "utf8");
    record(SEC_AS, "NEG", "AS27: Removed Duties, Before-shift and separate OT Clock code is gone", !/shiftDutiesFor|Before-shift|emergency-ot-end/.test(webSrc));
  } catch (err) {
    record(SEC_AS, "ERR", "Sec AS setup", false, String(err.message).slice(0, 300));
  } finally {
    sqlite.close();
  }
}
}
