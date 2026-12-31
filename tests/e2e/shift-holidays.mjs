import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "shift-holidays";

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



// ==================== SECTION AK: SHIFT EDIT MODAL & MANDATORY STAFF REASSIGNMENT ON DEACTIVATE ====================
{
  const SEC_AK = "Shift Edit Modal & Deactivate Reassignment (Sec AK)";
  const DIST = WEB_DIST_PREFIX;
  const htmlAK = fs.readFileSync(DIST + "index.html", "utf8");
  const jsAK = fs.readFileSync(DIST + "app.js", "utf8");
  const adminUser = { uid: "u_adm", staffCode: "ADMIN", name: "HARVINDER SINGH", mobile: "", email: null, role: "admin", roles: ["admin"], department: "Management", extraViewDepts: [], anywhere: true, active: true, mustChangePassword: false, canActAsHm: true };
  const errsAK = { c: [], p: [], o: [] };

  async function akEnv(vp) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: true });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [], overflows = [];
    page.on("console", (m) => {
      const loc = m.location()?.url || "";
      if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(loc)) && !(/409/.test(m.text()) && /\/api\/shifts\//.test(loc))) consoleErrs.push(m.text() + " @ " + loc);
    });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    const db = [
      { code: "HK_M1", name: "HK_M1", department: "Housekeeping", start_time: "08:00", end_time: "17:00", break_minutes: 60, overnight: 0, active: 1 },
      { code: "HK_M2", name: "HK_M2", department: "Housekeeping", start_time: "08:30", end_time: "17:30", break_minutes: 60, overnight: 0, active: 1 },
      { code: "HK_M3", name: "HK_M3", department: "Housekeeping", start_time: "09:00", end_time: "19:00", break_minutes: 60, overnight: 0, active: 1 },
      { code: "FO_N", name: "FO_N", department: "Front Office", start_time: "23:00", end_time: "08:00", break_minutes: 60, overnight: 1, active: 1 },
      { code: "ENG-M1", name: "MNT-M1", department: "Maintenance", start_time: "08:00", end_time: "17:00", break_minutes: 60, overnight: 0, active: 1 },
      { code: "HK_8_5", name: "HK 8-5", department: "Housekeeping", start_time: "08:00", end_time: "17:00", break_minutes: 60, overnight: 0, active: 0 },
    ];
    // HK_M2: 1 default-shift staff + 2 upcoming roster days; HK_M3: roster-only staff
    const affected = {
      HK_M2: [{ uid: "u_z", staffCode: "0009", name: "MOHD ZAINI BIN ZAKARIA", department: "Housekeeping", isDefaultShift: true, upcomingRosterEntries: 2 }],
      HK_M3: [{ uid: "u_b", staffCode: "0014", name: "BALRAJ SINGH", department: "Housekeeping", isDefaultShift: false, upcomingRosterEntries: 1 }],
    };
    const calls = [];
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const u = new URL(route.request().url());
      const p = u.pathname;
      const m = route.request().method();
      if (p === "/" || p === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlAK });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAK });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(DIST + "sw.js", "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(DIST + "manifest.webmanifest", "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(DIST + p) });
      const J = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
      if (p === "/api/auth/me") return J({ user: adminUser, impersonating: { active: false } });
      if (p === "/api/users") return J({ users: [adminUser] });
      if (p === "/api/shifts" && m === "GET") return J({ shifts: db.filter((s) => u.searchParams.get("includeInactive") === "1" || s.active === 1) });
      if (p === "/api/shifts" && m === "POST") {
        const b = JSON.parse(route.request().postData() || "{}");
        calls.push({ m, p, body: b });
        const code = String(b.code || "").toUpperCase();
        let row = db.find((s) => s.code === code);
        if (!row) { row = { code, active: 1 }; db.push(row); }
        Object.assign(row, { name: b.name, department: b.department, start_time: b.startTime, end_time: b.endTime, break_minutes: b.breakMinutes, overnight: b.overnight ? 1 : 0 });
        if (b.active !== undefined) row.active = b.active ? 1 : 0;
        return J({ shift: row });
      }
      const am = /^\/api\/shifts\/(.+)\/affected-staff$/.exec(p);
      if (am && m === "GET") {
        const code = decodeURIComponent(am[1]);
        calls.push({ m, p, code });
        const list = affected[code] || [];
        return J({ shiftCode: code, today: "2026-12-28", affectedStaff: list, affectedCount: list.length, upcomingRosterEntries: list.reduce((n, a) => n + a.upcomingRosterEntries, 0) });
      }
      const dm = /^\/api\/shifts\/(.+)$/.exec(p);
      if (dm && m === "DELETE") {
        const code = decodeURIComponent(dm[1]);
        let body = {};
        try { body = JSON.parse(route.request().postData() || "{}"); } catch {}
        calls.push({ m, p, code, body });
        const row = db.find((s) => s.code === code);
        if (!row) return J({ error: "SHIFT_NOT_FOUND" }, 404);
        const list = affected[code] || [];
        const target = body.reassignToShiftId;
        const targetRow = target ? db.find((s) => s.code === target && s.active === 1 && s.code !== code) : null;
        if (list.length > 0 && !targetRow) return J({ error: "SHIFT_REASSIGN_REQUIRED", message: "Reassign staff first", affectedStaff: list }, 409);
        row.active = 0;
        if (targetRow) { affected[targetRow.code] = [...(affected[targetRow.code] || []), ...list]; delete affected[code]; }
        return J({ shift: row, deactivated: true, reassignedTo: targetRow ? targetRow.code : null, reassignedStaff: targetRow ? list.filter((a) => a.isDefaultShift).length : 0, reassignedRosterEntries: targetRow ? list.reduce((n, a) => n + a.upcomingRosterEntries, 0) : 0 });
      }
      return J({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], holidays: [], ledger: null, settings: {}, staff: [], al: { entitlement: 8, used: 0 } });
    });
    await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(900);
    const ov = async (label) => {
      const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      if (o.sw > o.iw + 1) overflows.push(label + " (" + o.sw + ">" + o.iw + ")");
      const card = await page.evaluate(() => { const c = document.querySelector(".modal-backdrop .modal-card"); if (!c) return null; const r = c.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, iw: window.innerWidth, ih: window.innerHeight }; });
      if (card && (card.l < -1 || card.r > card.iw + 1)) overflows.push(label + " modal card outside viewport " + JSON.stringify(card));
      return card;
    };
    return { ctx, page, consoleErrs, pageErrs, overflows, ov, db, calls, affected };
  }
  async function openShiftsWizardAK(page) {
    await page.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await page.waitForTimeout(200);
    await page.locator("main.app-main .tile-card").filter({ hasText: "Admin Settings" }).first().click(); await page.waitForTimeout(300);
    await page.locator("main.app-main button").filter({ hasText: "Open Wizard" }).nth(2).click(); await page.waitForTimeout(500);
    await page.locator("[data-testid='shifts-table'] tbody tr").first().waitFor({ timeout: 5000 }).catch(() => {});
  }
  const inViewport = (c) => !!c && c.t >= -1 && c.b <= c.ih + 1 && c.l >= -1 && c.r <= c.iw + 1;

  for (const vp of [{ width: 360, height: 780 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const tag = vp.width + "px";
    const e = await akEnv(vp);
    const pg = e.page;
    try {
      await openShiftsWizardAK(pg);

      // AK1: Edit opens a centered modal pre-filled with the row's values (row is scrolled into view first, like a real user)
      const editBtn = pg.locator("[data-testid='shift-edit-HK_M2']");
      await editBtn.scrollIntoViewIfNeeded(); await pg.waitForTimeout(150);
      await editBtn.click(); await pg.waitForTimeout(300);
      const modal = pg.locator("[data-testid='shift-form-modal']");
      const modalVisible = await modal.isVisible().catch(() => false);
      const vals = modalVisible ? {
        code: await pg.locator("[data-testid='shift-form-code']").inputValue(),
        name: await pg.locator("[data-testid='shift-form-name']").inputValue(),
        dept: await pg.locator("[data-testid='shift-form-dept']").inputValue(),
        start: await pg.locator("[data-testid='shift-form-start']").inputValue(),
        end: await pg.locator("[data-testid='shift-form-end']").inputValue(),
        brk: await pg.locator("[data-testid='shift-form-break']").inputValue(),
        overnight: await pg.locator("[data-testid='shift-form-overnight']").isChecked(),
        locked: await pg.locator("[data-testid='shift-form-code']").isDisabled(),
        title: await pg.locator("[data-testid='shift-form']").innerText(),
      } : {};
      const card1 = await e.ov("AK edit modal " + tag);
      record(SEC_AK, "POS", "AK1 (" + tag + "): Clicking Edit on a shift row opens a centered Edit Shift modal, fully in view, pre-filled with Code/Name/Department/Start/End/Break/Overnight",
        modalVisible && vals.code === "HK_M2" && vals.name === "HK_M2" && vals.dept === "Housekeeping" && vals.start === "08:30" && vals.end === "17:30" && vals.brk === "60" && vals.overnight === false && vals.locked && /Edit Shift HK_M2/.test(vals.title) && inViewport(card1),
        "visible=" + modalVisible + " vals=" + JSON.stringify(vals) + " card=" + JSON.stringify(card1));

      // AK2: Save Changes posts update, closes modal, refreshes row, shows confirmation
      await pg.locator("[data-testid='shift-form-name']").fill("HK Morning 2");
      await pg.locator("[data-testid='shift-form-end']").fill("18:00");
      await pg.locator("[data-testid='shift-form-break']").fill("45");
      await pg.locator("[data-testid='shift-form-save']").click(); await pg.waitForTimeout(500);
      const saveCall = e.calls.filter((c) => c.m === "POST" && c.body && c.body.code === "HK_M2").pop();
      const modalClosed = (await modal.count()) === 0;
      const rowTxt = await pg.locator("[data-testid='shift-row-HK_M2']").innerText().catch(() => "");
      const notice = await pg.locator("[data-testid='shift-manage-notice']").innerText().catch(() => "");
      await e.ov("AK after edit " + tag);
      record(SEC_AK, "POS", "AK2 (" + tag + "): Save Changes in the Edit modal updates the shift via POST /api/shifts, closes the modal, refreshes the row and shows a confirmation",
        !!saveCall && saveCall.body.name === "HK Morning 2" && saveCall.body.endTime === "18:00" && Number(saveCall.body.breakMinutes) === 45 && modalClosed && /HK Morning 2/.test(rowTxt) && /08:30–18:00/.test(rowTxt) && /Shift HK_M2 updated/.test(notice),
        "call=" + JSON.stringify(saveCall) + " closed=" + modalClosed + " row=" + JSON.stringify(rowTxt) + " notice=" + JSON.stringify(notice));

      // AK3: Deactivate on a shift with assigned staff -> warning modal listing staff, button disabled until replacement chosen
      await pg.locator("[data-testid='shift-deactivate-HK_M2']").click(); await pg.waitForTimeout(500);
      const dModal = pg.locator("[data-testid='shift-deactivate-modal']");
      const dVisible = await dModal.isVisible().catch(() => false);
      const warnTxt = await pg.locator("[data-testid='shift-deactivate-warning']").innerText().catch(() => "");
      const staffTxt = await pg.locator("[data-testid='shift-affected-staff']").innerText().catch(() => "");
      const selVal = await pg.locator("[data-testid='shift-reassign-select']").inputValue().catch(() => "missing");
      const selOpts = await pg.locator("[data-testid='shift-reassign-select'] option").allInnerTexts().catch(() => []);
      const btnDisabled = await pg.locator("[data-testid='shift-reassign-deactivate']").isDisabled().catch(() => false);
      const askedAffected = e.calls.some((c) => c.m === "GET" && /affected-staff$/.test(c.p) && c.code === "HK_M2");
      const card3 = await e.ov("AK deactivate warning " + tag);
      record(SEC_AK, "POS", "AK3 (" + tag + "): Deactivate on a shift with assigned staff opens a warning modal listing affected staff (name, code, department, default/upcoming), with '-- Select a new shift --' and Reassign & Deactivate disabled",
        dVisible && askedAffected && /1 active staff member is assigned to HK_M2/.test(warnTxt) && /MOHD ZAINI BIN ZAKARIA/.test(staffTxt) && /0009/.test(staffTxt) && /Housekeeping/.test(staffTxt) && /Default shift/.test(staffTxt) && /2 upcoming roster days/.test(staffTxt) && selVal === "" && /-- Select a new shift --/.test(selOpts[0] || "") && !selOpts.some((o) => /^HK_M2 /.test(o) || /^HK_8_5 /.test(o)) && btnDisabled && inViewport(card3),
        "visible=" + dVisible + " warn=" + JSON.stringify(warnTxt) + " staff=" + JSON.stringify(staffTxt) + " sel=" + selVal + " opts=" + JSON.stringify(selOpts) + " disabled=" + btnDisabled + " card=" + JSON.stringify(card3));

      // AK4: backend blocks deactivation without reassignment (409) and shift stays active
      const api409 = await pg.evaluate(async () => { const r = await fetch("/api/shifts/HK_M2", { method: "DELETE" }); return { status: r.status, body: await r.json() }; });
      const stillActive = e.db.find((s) => s.code === "HK_M2").active === 1;
      record(SEC_AK, "NEG", "AK4 (" + tag + "): DELETE /api/shifts/HK_M2 without a replacement shift is rejected with 409 and the affected staff list; shift stays active",
        api409.status === 409 && api409.body.error === "SHIFT_REASSIGN_REQUIRED" && Array.isArray(api409.body.affectedStaff) && api409.body.affectedStaff.length === 1 && stillActive,
        JSON.stringify(api409) + " active=" + stillActive);

      // AK5: choose replacement -> enabled -> reassign & deactivate
      await pg.locator("[data-testid='shift-reassign-select']").selectOption("HK_M3"); await pg.waitForTimeout(200);
      const enabledNow = !(await pg.locator("[data-testid='shift-reassign-deactivate']").isDisabled());
      await pg.locator("[data-testid='shift-reassign-deactivate']").click(); await pg.waitForTimeout(600);
      const delCall = e.calls.filter((c) => c.m === "DELETE" && c.code === "HK_M2").pop();
      const deactClosed = (await dModal.count()) === 0;
      const row2 = await pg.locator("[data-testid='shift-row-HK_M2']").innerText().catch(() => "");
      const notice2 = await pg.locator("[data-testid='shift-manage-notice']").innerText().catch(() => "");
      record(SEC_AK, "POS", "AK5 (" + tag + "): Selecting a replacement enables Reassign & Deactivate; confirming sends reassignToShiftId, deactivates the shift, refreshes the list and confirms the reassignment",
        enabledNow && !!delCall && delCall.body && delCall.body.reassignToShiftId === "HK_M3" && deactClosed && /Inactive/.test(row2) && /deactivated/.test(notice2) && /HK_M3/.test(notice2) && e.db.find((s) => s.code === "HK_M2").active === 0,
        "enabled=" + enabledNow + " call=" + JSON.stringify(delCall) + " row=" + JSON.stringify(row2) + " notice=" + JSON.stringify(notice2));

      // AK6: unassigned shift -> 0-affected confirmation -> deactivate
      await pg.locator("[data-testid='shift-deactivate-ENG-M1']").click(); await pg.waitForTimeout(500);
      const noneTxt = await pg.locator("[data-testid='shift-deactivate-none']").innerText().catch(() => "");
      const hasSelect = (await pg.locator("[data-testid='shift-reassign-select']").count()) > 0;
      const confirmEnabled = !(await pg.locator("[data-testid='shift-deactivate-confirm']").isDisabled().catch(() => true));
      const card6 = await e.ov("AK zero-affected modal " + tag);
      await pg.locator("[data-testid='shift-deactivate-confirm']").click(); await pg.waitForTimeout(600);
      const del2 = e.calls.filter((c) => c.m === "DELETE" && c.code === "ENG-M1").pop();
      const row3 = await pg.locator("[data-testid='shift-row-ENG-M1']").innerText().catch(() => "");
      await e.ov("AK after zero-affected deactivate " + tag);
      record(SEC_AK, "POS", "AK6 (" + tag + "): Deactivate on an unassigned shift shows the no-staff confirmation with Cancel / Deactivate Shift and deactivates cleanly",
        /No active staff or upcoming roster entries/.test(noneTxt) && !hasSelect && confirmEnabled && !!del2 && !(del2.body && del2.body.reassignToShiftId) && /Inactive/.test(row3) && inViewport(card6),
        "none=" + JSON.stringify(noneTxt) + " select=" + hasSelect + " enabled=" + confirmEnabled + " call=" + JSON.stringify(del2) + " row=" + JSON.stringify(row3));

      // AK7: Cancel leaves shift unchanged
      await pg.locator("[data-testid='shift-deactivate-HK_M3']").click(); await pg.waitForTimeout(500);
      const warn3 = await pg.locator("[data-testid='shift-affected-staff']").innerText().catch(() => "");
      await pg.locator("[data-testid='shift-deactivate-cancel']").click(); await pg.waitForTimeout(200);
      const closed3 = (await dModal.count()) === 0;
      const delHK3 = e.calls.some((c) => c.m === "DELETE" && c.code === "HK_M3");
      record(SEC_AK, "POS", "AK7 (" + tag + "): Roster-only assignment is listed in the warning, and Cancel closes the modal without deactivating",
        /BALRAJ SINGH/.test(warn3) && /1 upcoming roster day/.test(warn3) && closed3 && !delHK3 && e.db.find((s) => s.code === "HK_M3").active === 1,
        "warn=" + JSON.stringify(warn3) + " closed=" + closed3 + " deleted=" + delHK3);
    } catch (err) { record(SEC_AK, "ERR", "Uncaught AK " + tag, false, err.message.slice(0, 300)); }
    errsAK.c.push(...e.consoleErrs); errsAK.p.push(...e.pageErrs); errsAK.o.push(...e.overflows);
    await e.ctx.close();
  }

  record(SEC_AK, "POS", "AK8: Section AK flows have 0 console errors, 0 page errors, 0 horizontal overflows (incl. modal cards within viewport)",
    errsAK.c.length === 0 && errsAK.p.length === 0 && errsAK.o.length === 0,
    "console=" + JSON.stringify(errsAK.c.slice(0, 4)) + " page=" + JSON.stringify(errsAK.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAK.o));
}


// ==================== SECTION AL: SPLIT SHIFTS / PUBLIC HOLIDAYS TILES + HOLIDAY EDIT (GR-98) ====================
{
  const SEC_AL = "Split Tiles & Holiday Edit (Sec AL)";
  if (!SHOW_PUBLIC_HOLIDAYS_UI) {
    const envHidden = await freshPage({ width: 390, height: 844 }, true);
    const pgHidden = envHidden.page;
    try {
      await switchRole(pgHidden, "Irfan");
      await clickTile(pgHidden, "Admin Settings");
      const titlesHidden = (await pgHidden.locator("main.app-main [data-testid^='admin-settings-tile-'] strong").allInnerTexts()).map((t) => t.trim());
      const hiddenTxt = await pgHidden.locator("main.app-main").innerText();
      record(SEC_AL, "POS", "AL1: Admin Settings hides the Public Holidays tile and Malaysia National Holidays panel",
        titlesHidden.includes("3. Shifts & Clock Rules") && !titlesHidden.some((t) => /Public Holidays/.test(t)) && !hiddenTxt.includes("Malaysia National Holidays") && (await pgHidden.locator("[data-testid='admin-settings-tile-holidays'], [data-admin-national-holidays='1']").count()) === 0,
        "titles=" + JSON.stringify(titlesHidden));
    } catch (err) { record(SEC_AL, "ERR", "Uncaught AL hidden", false, err.message.slice(0, 300)); }
    await envHidden.ctx.close();
  } else {
  const DIST_AL = WEB_DIST_PREFIX;
  const htmlAL = fs.readFileSync(DIST_AL + "index.html", "utf8");
  const jsAL = fs.readFileSync(DIST_AL + "app.js", "utf8");
  const errsAL = { c: [], p: [], o: [] };
  const seedAL = [];
  const mkAL = (d, name, state) => seedAL.push({ date: d, name, state, source: "test" });
  ["2026-01-01|New Year's Day|KL","2026-02-01|Thaipusam|KL","2026-02-02|Federal Territory Day|KL","2026-02-17|Chinese New Year|National","2026-02-18|Chinese New Year (2nd day)|National","2026-03-07|Nuzul Al-Quran|KL","2026-03-21|Hari Raya Aidilfitri|National","2026-03-22|Hari Raya Aidilfitri (2nd day)|National","2026-03-23|Hari Raya Aidilfitri (replacement)|National","2026-05-01|Labour Day|National","2026-05-27|Hari Raya Haji|National","2026-05-31|Wesak Day|National","2026-06-01|Yang di-Pertuan Agong's Birthday|National","2026-06-17|Awal Muharram|National","2026-08-25|Prophet Muhammad's Birthday|National","2026-08-31|National Day|National","2026-09-16|Malaysia Day|National","2026-11-08|Deepavali|National","2026-12-25|Christmas Day|National"].forEach((s) => mkAL(...s.split("|")));
  ["2027-01-01|New Year's Day|KL","2027-01-22|Thaipusam|KL","2027-02-01|Federal Territory Day|KL","2027-02-06|Chinese New Year|National","2027-02-07|Chinese New Year (2nd day)|National","2027-02-08|Chinese New Year (replacement)|National","2027-02-24|Nuzul Al-Quran|KL","2027-03-10|Hari Raya Aidilfitri|National","2027-03-11|Hari Raya Aidilfitri (2nd day)|National","2027-05-01|Labour Day|National","2027-05-17|Hari Raya Haji|National","2027-05-20|Wesak Day|National","2027-06-01|Yang di-Pertuan Agong's Birthday|National","2027-06-06|Awal Muharram|National","2027-06-07|Yang di-Pertuan Agong's Birthday|National","2027-06-08|Replacement Awal Muuharram|National","2027-08-15|Prophet Muhammad's Birthday|National","2027-08-16|Replacement Prophet Muhammad's Birthday|National","2027-08-31|National Day|National","2027-09-16|Malaysia Day|National","2027-10-28|Deepavali|National","2027-12-25|Christmas|National"].forEach((s) => mkAL(...s.split("|")));
  ["2028-01-01|New Year's Day|KL","2028-01-26|Chinese New Year|National","2028-01-27|Chinese New Year (2nd day)|National","2028-02-01|Federal Territory Day|KL","2028-02-09|Thaipusam|KL","2028-02-13|Nuzul Al-Quran|KL","2028-02-14|Nuzul Al-Quran (replacement)|KL","2028-02-27|Hari Raya Aidilfitri|National","2028-02-28|Hari Raya Aidilfitri (2nd day)|National","2028-02-29|Hari Raya Aidilfitri (replacement)|National","2028-05-01|Labour Day|National","2028-05-05|Hari Raya Haji|National","2028-05-09|Wesak Day|National","2028-05-25|Awal Muharram|National","2028-06-05|Yang di-Pertuan Agong's Birthday|National","2028-08-03|Prophet Muhammad's Birthday|National","2028-08-31|National Day|National","2028-09-16|Malaysia Day|National","2028-10-17|Deepavali|National","2028-12-25|Christmas Day|National"].forEach((s) => mkAL(...s.split("|")));
  const adminAL = { uid: "u_adm", staffCode: "ADMIN", name: "HARVINDER SINGH", mobile: "", email: null, role: "hm", roles: ["hm"], department: "Management", extraViewDepts: [], anywhere: true, active: true, mustChangePassword: false, canActAsHm: true };
  async function alEnv(vp) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: true });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [], overflows = [];
    page.on("console", (m) => { if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(m.location()?.url || ""))) consoleErrs.push(m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    const db = seedAL.map((h) => ({ ...h }));
    const calls = [];
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const u = new URL(route.request().url());
      const p = u.pathname;
      const m = route.request().method();
      if (p === "/" || p === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlAL });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAL });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(DIST_AL + "sw.js", "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(DIST_AL + "manifest.webmanifest", "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(DIST_AL + p) });
      const J = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
      if (p === "/api/auth/me") return J({ user: adminAL, impersonating: { active: false } });
      if (p === "/api/users") return J({ users: [adminAL] });
      if (p === "/api/holidays") {
        if (m === "POST") { const b = JSON.parse(route.request().postData() || "{}"); calls.push({ m, p, body: b }); const i = db.findIndex((h) => h.date === b.date); const row = { date: b.date, name: b.name, state: b.state || "National", source: "manual" }; if (i >= 0) db[i] = row; else db.push(row); return J({ holiday: row }, 201); }
        return J({ holidays: [...db].sort((a, b) => a.date.localeCompare(b.date)) });
      }
      const hd = /^\/api\/holidays\/(\d{4}-\d{2}-\d{2})$/.exec(p);
      if (hd && m === "DELETE") { calls.push({ m, p }); const i = db.findIndex((h) => h.date === hd[1]); if (i >= 0) db.splice(i, 1); return J({ deleted: true, date: hd[1] }); }
      if (hd && (m === "PUT" || m === "PATCH")) {
        const b = JSON.parse(route.request().postData() || "{}");
        calls.push({ m, p, body: b });
        const i = db.findIndex((h) => h.date === hd[1]);
        if (i < 0) return J({ error: "HOLIDAY_NOT_FOUND", message: "Holiday not found." }, 404);
        const nd = b.date || hd[1];
        if (nd !== hd[1] && db.some((h) => h.date === nd)) return J({ error: "HOLIDAY_DATE_EXISTS", message: "Another public holiday is already listed on " + nd + "." }, 409);
        db[i] = { ...db[i], date: nd, name: b.name ?? db[i].name, state: b.state ?? db[i].state };
        return J({ holiday: { ...db[i], previousDate: hd[1] } });
      }
      if (p === "/api/shifts") return J({ shifts: [] });
      return J({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], holidays: [], ledger: null, settings: {}, staff: [], al: { entitlement: 8, used: 0 } });
    });
    await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(900);
    const ov = async (label) => {
      const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      if (o.sw > o.iw + 1) overflows.push(label + " (" + o.sw + ">" + o.iw + ")");
      const card = await page.evaluate(() => { const c = document.querySelector(".modal-backdrop .modal-card"); if (!c) return null; const r = c.getBoundingClientRect(); return { l: r.left, r: r.right, iw: window.innerWidth }; });
      if (card && (card.l < -1 || card.r > card.iw + 1)) overflows.push(label + " modal card outside viewport " + JSON.stringify(card));
    };
    return { ctx, page, consoleErrs, pageErrs, overflows, ov, db, calls };
  }
  async function openAdminAL(page) {
    const back = page.locator("[data-testid='nav-back-btn']");
    for (let i = 0; i < 4 && (await back.count()) > 0; i++) { await back.first().click().catch(() => {}); await page.waitForTimeout(200); }
    for (const hub of ["Personal", "Home", "More"]) {
      const b = page.locator(".bottom-nav button").filter({ hasText: hub }).first();
      if ((await b.count()) > 0) { await b.click().catch(() => {}); await page.waitForTimeout(250); }
      if ((await page.locator("main.app-main .tile-card").filter({ hasText: "Admin Settings" }).count()) > 0) break;
    }
    const tile = page.locator("main.app-main .tile-card").filter({ hasText: "Admin Settings" }).first();
    if ((await tile.count()) === 0) return false;
    await tile.click(); await page.waitForTimeout(400);
    return true;
  }
  const openSettingsTile = async (page, id) => { await page.locator("[data-testid='admin-settings-tile-" + id + "'] button").filter({ hasText: "Open Wizard" }).first().click(); await page.waitForTimeout(400); };
  const closeWiz = async (page) => { await page.locator("button", { hasText: "Close Wizard" }).first().click(); await page.waitForTimeout(250); };
  const tabsAL = async (page) => (await page.locator("[data-holiday-year-selector='admin'] [data-holiday-year]").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  const activeAL = async (page) => page.locator("[data-holiday-year-selector='admin'] [aria-selected='true']").getAttribute("data-holiday-year").catch(() => null);

  for (const vp of [{ width: 360, height: 780 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const tag = vp.width + "px";
    const e = await alEnv(vp);
    const pg = e.page;
    try {
      const openedAdmin = await openAdminAL(pg);
      const titles = (await pg.locator("main.app-main [data-testid^='admin-settings-tile-'] strong").allInnerTexts()).map((t) => t.trim());
      const nums = titles.map((t) => Number((t.match(/^(\d+)\./) || [])[1]));
      const sequential = nums.every((n, i) => n === i + 1);
      const shiftsTile = titles.find((t) => /Shifts/.test(t)) || "";
      const holTile = titles.find((t) => /Public Holidays/.test(t)) || "";
      const combined = titles.some((t) => /Shifts, Clock Rules & Public Holidays/.test(t));
      await e.ov("AL tiles " + tag);
      record(SEC_AL, "POS", "AL1 (" + tag + "): Admin Settings shows '3. Shifts & Clock Rules' and '4. Public Holidays' as two separate tiles, with clean sequential numbering and no combined tile",
        openedAdmin && shiftsTile === "3. Shifts & Clock Rules" && holTile === "4. Public Holidays" && titles.indexOf(holTile) === titles.indexOf(shiftsTile) + 1 && !combined && sequential && titles.length === 12,
        "titles=" + JSON.stringify(titles) + " sequential=" + sequential);

      await openSettingsTile(pg, "shifts");
      const shiftsTxt = await pg.locator("main.app-main").innerText();
      const mgmt = await pg.locator("[data-testid='shifts-management']").count();
      const holInShifts = await pg.locator("[data-admin-national-holidays='1']").count();
      const stepTabsShifts = await pg.locator("main.app-main button").filter({ hasText: /Step [12] ·/ }).count();
      await e.ov("AL shifts tile " + tag);
      record(SEC_AL, "POS", "AL2 (" + tag + "): Opening Shifts & Clock Rules shows the GPS rules, Monthly Attendance Cutoff and Shifts Management, with no Step tabs and no embedded Public Holidays",
        /geoRadiusMetres/.test(shiftsTxt) && /Monthly Attendance Cutoff Day/.test(shiftsTxt) && /Shifts Management/.test(shiftsTxt) && mgmt === 1 && holInShifts === 0 && stepTabsShifts === 0 && !/Malaysia National Holidays/.test(shiftsTxt),
        "mgmt=" + mgmt + " hol=" + holInShifts + " steps=" + stepTabsShifts + " txt=" + JSON.stringify(shiftsTxt.slice(0, 160)));
      await closeWiz(pg);

      await openSettingsTile(pg, "holidays");
      const panel = pg.locator("[data-admin-national-holidays='1']");
      const holTxt = await pg.locator("main.app-main").innerText();
      const tabs0 = await tabsAL(pg);
      const stepTabsHol = await pg.locator("main.app-main button").filter({ hasText: /Step [12] ·/ }).count();
      const mgmtInHol = await pg.locator("[data-testid='shifts-management']").count();
      await pg.locator("[data-holiday-year-selector='admin'] [data-holiday-year='2026']").click(); await pg.waitForTimeout(200);
      const rows2026 = await panel.locator(".box.soft").count();
      const editBtns = await panel.locator("[data-testid^='holiday-edit-']").count();
      const removeBtns = await panel.locator("[data-testid^='holiday-remove-']").count();
      await e.ov("AL holidays tile " + tag);
      record(SEC_AL, "POS", "AL3 (" + tag + "): Opening Public Holidays goes straight to the Malaysia National Holidays panel with the 2026 / 2027 / 2028 selector, no Step tabs, and every row has Edit next to Remove",
        (await panel.count()) === 1 && /Malaysia National Holidays/.test(holTxt) && JSON.stringify(tabs0) === JSON.stringify(["2026 (19)", "2027 (22)", "2028 (20)"]) && stepTabsHol === 0 && mgmtInHol === 0 && rows2026 === 19 && editBtns === 19 && removeBtns === 19,
        "tabs=" + JSON.stringify(tabs0) + " steps=" + stepTabsHol + " mgmt=" + mgmtInHol + " rows=" + rows2026 + " edit=" + editBtns + " remove=" + removeBtns);

      await pg.locator("[data-testid='holiday-edit-2026-12-25']").click(); await pg.waitForTimeout(300);
      const modal = pg.locator("[data-testid='holiday-edit-modal']");
      const modalVisible = await modal.isVisible().catch(() => false);
      const pre = modalVisible ? {
        date: await pg.locator("[data-testid='holiday-edit-date']").inputValue(),
        name: await pg.locator("[data-testid='holiday-edit-name']").inputValue(),
        state: await pg.locator("[data-testid='holiday-edit-state']").inputValue(),
      } : {};
      const hasSaveCancel = (await pg.locator("[data-testid='holiday-edit-save']").count()) === 1 && (await pg.locator("[data-testid='holiday-edit-cancel']").count()) === 1;
      await e.ov("AL edit modal " + tag);
      record(SEC_AL, "POS", "AL4 (" + tag + "): Edit on a holiday opens a modal pre-filled with its date, name and scope, with Save and Cancel",
        modalVisible && pre.date === "2026-12-25" && pre.name === "Christmas Day" && pre.state === "National" && hasSaveCancel,
        "visible=" + modalVisible + " pre=" + JSON.stringify(pre) + " saveCancel=" + hasSaveCancel);

      await pg.locator("[data-testid='holiday-edit-name']").fill("Should Not Save");
      await pg.locator("[data-testid='holiday-edit-cancel']").click(); await pg.waitForTimeout(200);
      const cancelOk = (await modal.count()) === 0 && !e.calls.some((c) => c.m === "PUT") && e.db.find((h) => h.date === "2026-12-25").name === "Christmas Day";
      record(SEC_AL, "NEG", "AL5 (" + tag + "): Cancel closes the Edit modal without saving", cancelOk, "cancelOk=" + cancelOk);

      await pg.locator("[data-testid='holiday-edit-2026-12-25']").click(); await pg.waitForTimeout(300);
      await pg.locator("[data-testid='holiday-edit-date']").fill("2026-01-01");
      await pg.locator("[data-testid='holiday-edit-save']").click(); await pg.waitForTimeout(300);
      const dupErr = await pg.locator("[data-testid='holiday-edit-error']").innerText().catch(() => "");
      const dupOk = /already listed on 2026-01-01/.test(dupErr) && (await modal.count()) === 1 && e.db.filter((h) => h.date === "2026-01-01").length === 1 && e.db.some((h) => h.date === "2026-12-25") && !e.calls.some((c) => c.m === "PUT");
      record(SEC_AL, "NEG", "AL6 (" + tag + "): Editing a holiday onto a date that already has a holiday is rejected with a clear message and nothing changes", dupOk, "err=" + JSON.stringify(dupErr));

      await pg.locator("[data-testid='holiday-edit-date']").fill("2027-12-26");
      await pg.locator("[data-testid='holiday-edit-name']").fill("Christmas Day (Edited)");
      await pg.locator("[data-testid='holiday-edit-save']").click(); await pg.waitForTimeout(700);
      const putCall = e.calls.find((c) => c.m === "PUT" && c.p === "/api/holidays/2026-12-25");
      const closed = (await modal.count()) === 0;
      const activeAfter = await activeAL(pg);
      const tabsAfter = await tabsAL(pg);
      const shownTxt = await panel.innerText();
      const dbOld = e.db.filter((h) => h.date === "2026-12-25").length;
      const dbNew = e.db.filter((h) => h.date === "2027-12-26");
      await e.ov("AL after edit " + tag);
      record(SEC_AL, "POS", "AL7 (" + tag + "): Saving Edit sends PUT /api/holidays/2026-12-25, updates the row in place (no duplicate), and moves the year selector to 2027 so the edited holiday is visible",
        !!putCall && putCall.body.date === "2027-12-26" && putCall.body.name === "Christmas Day (Edited)" && closed && activeAfter === "2027" && /2027-12-26/.test(shownTxt) && /Christmas Day \(Edited\)/.test(shownTxt) && dbOld === 0 && dbNew.length === 1 && dbNew[0].name === "Christmas Day (Edited)" && e.db.length === seedAL.length && tabsAfter.includes("2026 (18)") && tabsAfter.includes("2027 (23)"),
        "put=" + JSON.stringify(putCall) + " closed=" + closed + " active=" + activeAfter + " tabs=" + JSON.stringify(tabsAfter) + " dbOld=" + dbOld + " dbNew=" + JSON.stringify(dbNew) + " total=" + e.db.length);

      await pg.reload({ waitUntil: "domcontentloaded" }); await pg.waitForTimeout(900);
      await openAdminAL(pg);
      await openSettingsTile(pg, "holidays");
      await pg.locator("[data-holiday-year-selector='admin'] [data-holiday-year='2027']").click(); await pg.waitForTimeout(250);
      const reloadTxt = await pg.locator("[data-admin-national-holidays='1']").innerText();
      await pg.locator("[data-holiday-year-selector='admin'] [data-holiday-year='2026']").click(); await pg.waitForTimeout(250);
      const reload26 = await pg.locator("[data-admin-national-holidays='1']").innerText();
      await e.ov("AL reload " + tag);
      record(SEC_AL, "POS", "AL8 (" + tag + "): After reload the edited holiday stays at 2027-12-26 with its new name, and 2026-12-25 is gone",
        /2027-12-26/.test(reloadTxt) && /Christmas Day \(Edited\)/.test(reloadTxt) && !/2026-12-25/.test(reload26),
        "r27=" + JSON.stringify(reloadTxt.slice(-200)) + " r26hasOld=" + /2026-12-25/.test(reload26));
    } catch (err) { record(SEC_AL, "ERR", "Uncaught AL " + tag, false, err.message.slice(0, 300)); }
    errsAL.c.push(...e.consoleErrs); errsAL.p.push(...e.pageErrs); errsAL.o.push(...e.overflows);
    await e.ctx.close();
  }

  {
    const env = await freshPage({ width: 390, height: 844 }, true);
    const pg = env.page;
    try {
      await switchRole(pg, "Irfan");
      await clickTile(pg, "Admin Settings");
      const titles = (await pg.locator("main.app-main [data-testid^='admin-settings-tile-'] strong").allInnerTexts()).map((t) => t.trim());
      await openSettingsTile(pg, "holidays");
      const panel = pg.locator("[data-admin-national-holidays='1']");
      await pg.locator("[data-holiday-year-selector='admin'] [data-holiday-year='2026']").click(); await pg.waitForTimeout(200);
      const editCount = await panel.locator("[data-testid^='holiday-edit-']").count();
      const first = panel.locator("[data-testid^='holiday-edit-']").first();
      await first.click(); await pg.waitForTimeout(300);
      await pg.locator("[data-testid='holiday-edit-name']").fill("Offline Edited Holiday");
      await pg.locator("[data-testid='holiday-edit-date']").fill("2028-03-03");
      await checkOverflow(pg, "AL offline edit modal", errsAL.o);
      await pg.locator("[data-testid='holiday-edit-save']").click(); await pg.waitForTimeout(400);
      const active = await activeAL(pg);
      const txt = await panel.innerText();
      await checkOverflow(pg, "AL offline after edit", errsAL.o);
      record(SEC_AL, "POS", "AL9: Offline preview shows the separate Shifts & Clock Rules / Public Holidays tiles, and Edit updates a holiday locally and switches to 2028",
        titles.includes("3. Shifts & Clock Rules") && titles.includes("4. Public Holidays") && editCount > 0 && active === "2028" && /2028-03-03/.test(txt) && /Offline Edited Holiday/.test(txt),
        "titles=" + JSON.stringify(titles) + " editCount=" + editCount + " active=" + active + " txt=" + JSON.stringify(txt.slice(0, 200)));
    } catch (err) { record(SEC_AL, "ERR", "Uncaught AL9", false, err.message.slice(0, 300)); }
    errsAL.c.push(...env.consoleErrors); errsAL.p.push(...env.pageErrors);
    await env.ctx.close();
  }

  record(SEC_AL, "POS", "AL10: Section AL flows have 0 console errors, 0 page errors, 0 horizontal overflows at 360px, 390px and 1280px (incl. modal cards)",
    errsAL.c.length === 0 && errsAL.p.length === 0 && errsAL.o.length === 0,
    "console=" + JSON.stringify(errsAL.c.slice(0, 4)) + " page=" + JSON.stringify(errsAL.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAL.o));
  }
}
}
