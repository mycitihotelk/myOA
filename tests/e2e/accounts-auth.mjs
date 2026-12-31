import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "accounts-auth";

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



// ==================== SECTION AB: ACCOUNTS ROLES, MAINTENANCE/HK INVENTORY VISIBILITY & LIVE DEMO-STRING SWEEP ====================
{
  const SEC_AB = "Accounts Roles & Inventory Visibility (Sec AB)";
  const envAB = await freshPage({ width: 1280, height: 820 }, false);
  const { page: pAB } = envAB;
  const demoAB = /\b(Siti|Farah|Mina|Rani|Lina)\b|Simulate Re-Slice/;
  async function maintTabs(page) {
    const all = (await page.locator("main.app-main .maint .row-start button").allInnerTexts()).map((s) => s.replace(/\s*\(\d+\)\s*$/, "").trim());
    return all.filter((s) => ["My Open Tasks", "All Open Tasks", "Completed Log", "Unassigned Tasks", "Inventory List", "Request for Items", "Preventive Maintenance (PM)"].includes(s));
  }
  async function maintTileTitles(page) {
    const btn = page.locator(".bottom-nav button").filter({ hasText: "Maintenance" }).first();
    if ((await btn.count()) === 0) return [];
    await btn.click(); await page.waitForTimeout(150);
    return (await page.locator("main.app-main .tile-card").allInnerTexts()).map((s) => s.split("\n")[0].trim());
  }
  async function hubTileTitles(page, hub) {
    const btn = page.locator(".bottom-nav button").filter({ hasText: hub }).first();
    if ((await btn.count()) === 0 || !(await btn.isVisible().catch(() => false))) return [];
    await btn.click(); await page.waitForTimeout(150);
    return (await page.locator("main.app-main .tile-card").allInnerTexts()).map((s) => s.split("\n")[0].trim());
  }
  const TASK4 = ["My Open Tasks", "All Open Tasks", "Completed Log", "Unassigned Tasks"];
  const isTask4 = (arr) => TASK4.every((t) => arr.includes(t));
  try {
    // ---------- AB1: new roles in Admin Settings + Workspace Switcher ----------
    await switchRole(pAB, "Superuser");
    await pAB.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await pAB.waitForTimeout(150);
    await clickTile(pAB, "Admin Settings");
    const usrCardAB = pAB.locator(".box").filter({ hasText: "2. Roles, Permissions & Staff Directory" }).first();
    await usrCardAB.locator("button", { hasText: "Open Wizard" }).click(); await pAB.waitForTimeout(200);
    await pAB.locator("[data-testid='add-new-user-pill']").click(); await pAB.waitForTimeout(150);
    const addLabels = await pAB.locator("[data-testid='add-user-roles-group'] label").allInnerTexts();
    await pAB.locator("[data-testid='add-new-user-cancel']").click(); await pAB.waitForTimeout(150);
    const addHasAll = ["Accounts Manager", "Accounts Staff", "Maintenance Supervisor"].every((l) => addLabels.map((s) => s.trim()).includes(l));
    const deptOpts = await pAB.locator("select.sel option").allInnerTexts();
    const deptHasAccounts = deptOpts.map((s) => s.trim()).includes("Accounts");

    const editBtns = pAB.locator("button[data-testid^='edit-roles-']");
    const ids = [];
    for (let i = 0; i < await editBtns.count(); i++) ids.push(((await editBtns.nth(i).getAttribute("data-testid")) || "").replace("edit-roles-", ""));
    // AB1 must edit a staff member who is NOT a preview role persona: ids[0] is att-0007 (Siti, the HK Attendant
    // persona used by AB2/AB3), so editing it rewrote Siti's roles to Accounts Manager + HR and leaked inventory to hkAtt.
    const amyId = ids.includes("att-0008") ? "att-0008" : ids.filter((x) => !["att-0007", "att-0012", "att-0003", "att-0002", "att-0005", "att-0015", "att-0006", "att-0001", "att-0004", "att-0000"].includes(x))[0];
    const supId = ids[1];
    await pAB.locator("[data-testid='edit-roles-" + amyId + "']").click(); await pAB.waitForTimeout(150);
    const editHasAll = (await pAB.locator("[data-testid='role-toggle-" + amyId + "-accounts_hod']").count()) === 1
      && (await pAB.locator("[data-testid='role-toggle-" + amyId + "-accounts_staff']").count()) === 1
      && (await pAB.locator("[data-testid='role-toggle-" + amyId + "-maint_supervisor']").count()) === 1;
    for (const rid of ["accounts_hod", "hr"]) {
      const cb = pAB.locator("[data-testid='role-toggle-" + amyId + "-" + rid + "']");
      if (!(await cb.isChecked())) await cb.check();
    }
    for (const rid of ["hk_staff", "hk_hod", "hk_supervisor", "fo_staff", "fo_hod", "maint_staff", "maint_hod", "hm", "admin", "superuser", "accounts_staff", "maint_supervisor"]) {
      const cb = pAB.locator("[data-testid='role-toggle-" + amyId + "-" + rid + "']");
      if ((await cb.count()) > 0 && (await cb.isChecked())) await cb.uncheck();
    }
    await pAB.locator("[data-testid='save-roles-" + amyId + "']").click(); await pAB.waitForTimeout(200);
    const amyRolesTxt = await pAB.locator("[data-testid='user-roles-" + amyId + "']").innerText().catch(() => "");

    await pAB.locator("[data-testid='edit-roles-" + supId + "']").click(); await pAB.waitForTimeout(150);
    const msCb = pAB.locator("[data-testid='role-toggle-" + supId + "-maint_supervisor']");
    if (!(await msCb.isChecked())) await msCb.check();
    for (const rid of ["hk_staff", "hk_hod", "hk_supervisor", "fo_staff", "fo_hod", "maint_staff", "maint_hod", "hm", "admin", "superuser", "accounts_staff", "accounts_hod", "hr"]) {
      const cb = pAB.locator("[data-testid='role-toggle-" + supId + "-" + rid + "']");
      if ((await cb.count()) > 0 && (await cb.isChecked())) await cb.uncheck();
    }
    await pAB.locator("[data-testid='save-roles-" + supId + "']").click(); await pAB.waitForTimeout(200);
    const supRolesTxt = await pAB.locator("[data-testid='user-roles-" + supId + "']").innerText().catch(() => "");

    const viewAmy = pAB.locator("[data-testid='user-mgmt-view-as-" + amyId + "']");
    if ((await viewAmy.count()) > 0) { await viewAmy.click(); await pAB.waitForTimeout(250); }
    // GR-100: switcher hidden on Personal; open More to see the operational role tabs.
    const abPersonalNoSwitcher = (await pAB.locator("[data-testid='workspace-switcher']").count()) === 0;
    await pAB.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await pAB.waitForTimeout(200);
    const wsAmy = (await pAB.locator("[data-testid='ws-tab-accounts_hod']").count()) === 1 && (await pAB.locator("[data-testid='ws-tab-hr']").count()) === 1;
    const wsAmyTxt = wsAmy ? (await pAB.locator("[data-testid='ws-tab-accounts_hod']").innerText()).trim() : "";
    let accountsWsReports = false;
    if (wsAmy) {
      await pAB.locator("[data-testid='ws-tab-accounts_hod']").click(); await pAB.waitForTimeout(200);
      const moreBtn = pAB.locator(".bottom-nav button").filter({ hasText: "More" }).first();
      if ((await moreBtn.count()) > 0) { await moreBtn.click(); await pAB.waitForTimeout(150); }
      accountsWsReports = (await pAB.locator("main.app-main .tile-card").filter({ hasText: "Reports Hub" }).count()) > 0;
    }
    const payrollWording = /payroll/i.test(await pAB.locator("body").innerText()) && /Accounts Manager[^\n]*payroll/i.test(await pAB.locator("body").innerText());
    record(SEC_AB, "POS", "AB1: Accounts Manager, Accounts Staff, Maintenance Supervisor assignable in Admin Settings; Accounts Manager + HR Manager saved and shown in Workspace Switcher with Reports access",
      addHasAll && deptHasAccounts && editHasAll && /Accounts Manager/.test(amyRolesTxt) && /HR Manager/.test(amyRolesTxt) && /Maintenance Supervisor/.test(supRolesTxt) && abPersonalNoSwitcher && wsAmy && /Accounts Manager/.test(wsAmyTxt) && accountsWsReports && !payrollWording,
      "add=" + addHasAll + " dept=" + deptHasAccounts + " edit=" + editHasAll + " amyRoles=" + JSON.stringify(amyRolesTxt) + " supRoles=" + JSON.stringify(supRolesTxt) + " ws=" + wsAmy + " wsTxt=" + JSON.stringify(wsAmyTxt) + " reports=" + accountsWsReports);

    // ---------- AB2: Maintenance tabs & tiles ----------
    const ab2 = {};
    // HK Manager
    await switchRole(pAB, "Farah");
    const hkMgrTiles = await maintTileTitles(pAB);
    await clickTile(pAB, "All Open Tasks"); await pAB.waitForTimeout(200);
    const hkMgrTabs = await maintTabs(pAB);
    ab2.hkMgr = hkMgrTabs.length === 0 && isTask4(hkMgrTiles) && !hkMgrTiles.some((t) => /Inventory List|Request for Items|Preventive/.test(t));

    // Accounts Manager workspace (view-as from AB1 may still be active) -> switch via drawer preview role instead
    await switchRole(pAB, "Accounts Manager");
    const accTiles = await maintTileTitles(pAB);
    await clickTile(pAB, "All Open Tasks"); await pAB.waitForTimeout(200);
    const accTabs = await maintTabs(pAB);
    let accInvReadOnly = false;
    if (accTiles.includes("Inventory List")) {
      await clickTile(pAB, "Inventory List");
      accInvReadOnly = (await pAB.locator("[data-testid='maint-inventory-readonly']").count()) === 1;
    }
    ab2.accounts = accTabs.length === 0 && isTask4(accTiles)
      && accTiles.includes("Inventory List") && !accTiles.some((t) => /Request for Items|Preventive/.test(t)) && accInvReadOnly;

    await switchRole(pAB, "Accounts Staff");
    const accStaffTabsTiles = await maintTileTitles(pAB);
    await clickTile(pAB, "All Open Tasks"); await pAB.waitForTimeout(200);
    const accStaffTabs = await maintTabs(pAB);
    ab2.accountsStaff = accStaffTabs.length === 0 && accStaffTabsTiles.includes("Inventory List") && !accStaffTabsTiles.some((t) => /Request for Items|Preventive/.test(t));

    for (const [key, who] of [["maint", "Hafiz"], ["hm", "Harvinder"], ["admin", "Irfan"], ["su", "Superuser"]]) {
      await switchRole(pAB, who);
      const tiles = await maintTileTitles(pAB);
      await clickTile(pAB, "All Open Tasks"); await pAB.waitForTimeout(200);
      const tabs = await maintTabs(pAB);
      ab2[key] = tabs.length === 0 && isTask4(tiles)
        && ["Inventory List", "Request for Items", "Preventive Maintenance (PM)"].every((t) => tiles.includes(t));
    }
    for (const [key, who] of [["hkAtt", "Siti"], ["fo", "Amir"], ["foMgr", "Zainab"], ["hkSup", "Nurul"]]) {
      await switchRole(pAB, who);
      const tiles = await maintTileTitles(pAB);
      await clickTile(pAB, "All Open Tasks"); await pAB.waitForTimeout(200);
      const tabs = await maintTabs(pAB);
      ab2[key] = tabs.length === 0 && isTask4(tiles) && !tiles.some((t) => /Inventory List|Request for Items|Preventive/.test(t));
    }
    record(SEC_AB, "POS", "AB2: Maintenance shows 4 task tiles to all staff and no inner tab strip; Inventory List/Request for Items/PM hidden from HK Manager; Accounts sees read-only Inventory List only; Maintenance & HM (Admin/Superuser) see all 7",
      Object.values(ab2).every(Boolean),
      JSON.stringify(ab2) + " hkMgrTabs=" + JSON.stringify(hkMgrTabs) + " accTabs=" + JSON.stringify(accTabs) + " accTiles=" + JSON.stringify(accTiles));

    // ---------- AB3: HK / Linen / Amenities / Fixtures inventory visibility ----------
    const ab3 = {};
    const hkInvVisible = async (who) => {
      await switchRole(pAB, who);
      const hk = await hubTileTitles(pAB, "Housekeeping");
      const more = await hubTileTitles(pAB, "More");
      const linen = hk.includes("Linen Inventory") || more.includes("Linen Store Count");
      const amen = hk.includes("Amenities Inventory") || more.includes("Amenities Store");
      const full = more.includes("Full Inventory");
      return { linen, amen, full };
    };
    for (const [key, who] of [["hkSup", "Nurul"], ["hkMgr", "Farah"], ["accStaff", "Accounts Staff"], ["accMgr", "Accounts Manager"], ["hm", "Harvinder"], ["admin", "Irfan"], ["su", "Superuser"]]) {
      const v = await hkInvVisible(who);
      ab3[key] = v.full && (key === "accStaff" || key === "accMgr" ? true : v.linen && v.amen);
    }
    for (const [key, who] of [["hkAtt", "Siti"], ["fo", "Amir"], ["foMgr", "Zainab"], ["maint", "Hafiz"]]) {
      const v = await hkInvVisible(who);
      ab3[key + "Hidden"] = !v.linen && !v.amen && !v.full;
    }
    record(SEC_AB, "POS", "AB3: HK/Linen/Amenities/Fixtures Inventory visible to HK Supervisor, HK Manager, Accounts, HM, Admin, Superuser and hidden from HK Attendant, FO, and Maintenance",
      Object.values(ab3).every(Boolean), JSON.stringify(ab3));

    harvest(SEC_AB, envAB);
  } catch (e) { record(SEC_AB, "ERR", "Uncaught AB1-AB3", false, e.message.slice(0, 260)); }
  await envAB.ctx.close();

  // ---------- AB4: live-mode demo string sweep ----------
  const envAB4 = await freshPage({ width: 390, height: 844 }, true);
  try {
    const liveCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const livePage = await liveCtx.newPage(); livePage.setDefaultTimeout(10000);
    const liveConsole = [], livePageErr = [];
    livePage.on("console", (m) => { if (m.type() === "error") liveConsole.push(m.text()); });
    livePage.on("pageerror", (e) => livePageErr.push(e.message));
    const htmlContent = fs.readFileSync(path.join(WEB_DIST, "index.html"), "utf8");
    const jsContent = fs.readFileSync(path.join(WEB_DIST, "app.js"), "utf8");
    await liveCtx.route("https://myoa-test.local/**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === "/" || u.pathname === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlContent });
      if (u.pathname === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(path.join(WEB_DIST, "sw.js"), "utf8") });
      if (u.pathname === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(path.join(WEB_DIST, "manifest.webmanifest"), "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(u.pathname)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(path.join(WEB_DIST, u.pathname.slice(1))) });
      if (u.pathname === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsContent });
      if (u.pathname === "/api/auth/me") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          user: { uid: "u_hod", staffCode: "0001", name: "YUVARAJAH A/L AMURUTHA LINGAM", mobile: "+60120000001", email: null, role: "hod", roles: ["hk_hod", "hr"], department: "Housekeeping", anywhere: false, active: true, mustChangePassword: false, canActAsHm: false },
          impersonating: { active: false },
        }) });
      }
      if (u.pathname === "/api/housekeeping/shift-staff") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          date: "2026-12-27", rosterPublished: true,
          staff: [
            { uid: "u_hk1", name: "BALRAJ SINGH", role: "staff", shiftCode: "HK_8_5", dayType: "W", onShift: true },
            { uid: "u_hk2", name: "CHAHAT ALI", role: "staff", shiftCode: "HK_M3", dayType: "W", onShift: true },
            { uid: "u_hk3", name: "MOHD ZAINI BIN ZAKARIA", role: "staff", shiftCode: "HK_M2", dayType: "W", onShift: true },
          ],
        }) });
      }
      if (u.pathname === "/api/rooms") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          rooms: [
            { room_number: "201", floor: 2, room_type: "Deluxe", occupancy_status: "vacant", cleanliness_status: "dirty", inspection_status: "pending", block_status: "none", maintenance_status: "ok" },
            { room_number: "202", floor: 2, room_type: "Standard", occupancy_status: "due_out", cleanliness_status: "dirty", inspection_status: "pending", block_status: "none", maintenance_status: "ok" },
            { room_number: "305", floor: 3, room_type: "Superior", occupancy_status: "stayover", cleanliness_status: "dirty", inspection_status: "pending", block_status: "none", maintenance_status: "ok" },
            { room_number: "401", floor: 4, room_type: "Standard", occupancy_status: "vacant", cleanliness_status: "dirty", inspection_status: "pending", block_status: "none", maintenance_status: "ok" },
          ],
        }) });
      }
      if (u.pathname === "/api/notifications") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ notifications: [] }) });
      if (u.pathname === "/api/users") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ users: [
          { uid: "u_hod", staffCode: "0001", name: "YUVARAJAH A/L AMURUTHA LINGAM", mobile: "+60120000001", email: null, role: "hod", roles: ["hk_hod", "hr"], department: "Housekeeping", extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false },
          { uid: "u_hk1", staffCode: "0014", name: "BALRAJ SINGH", mobile: "+60120000002", email: null, role: "staff", roles: ["hk_staff"], department: "Housekeeping", extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false },
          { uid: "u_hk2", staffCode: "0032", name: "CHAHAT ALI", mobile: "+60120000003", email: null, role: "staff", roles: ["hk_staff"], department: "Housekeeping", extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false },
          { uid: "u_hk3", staffCode: "0009", name: "MOHD ZAINI BIN ZAKARIA", mobile: "+60120000004", email: null, role: "staff", roles: ["hk_staff"], department: "Housekeeping", extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false },
        ] }) });
      }
      if (u.pathname === "/api/settings") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ settings: { ezee_guest_snapshot: { businessDate: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()), rooms: [
          { roomNo: "201", stayKind: "departed_today", occupancy: "vacant", cleanliness: "dirty", blockStatus: "none" },
          { roomNo: "202", stayKind: "due_out", occupancy: "due_out", cleanliness: "dirty", blockStatus: "none" },
          { roomNo: "305", stayKind: "stayover", occupancy: "stayover", cleanliness: "dirty", blockStatus: "none" },
          { roomNo: "401", stayKind: "departed_today", occupancy: "vacant", cleanliness: "dirty", blockStatus: "none" },
        ] } } }) });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ users: [], items: [], otRequests: [], leaves: [], rosters: [], announcements: [], ledger: null, al: { entitlement: 8, used: 0 } }) });
    });
    await livePage.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await livePage.waitForTimeout(700);
    const ovAB = [];
    const checkOv = async (label) => { const ov = await livePage.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })); if (ov.sw > ov.iw + 1) ovAB.push(label + " (" + ov.sw + ">" + ov.iw + ")"); };
    const mainTxt = async () => await livePage.locator("main.app-main").innerText();
    const optionTxt = async () => (await livePage.locator("main.app-main option").allInnerTexts()).join(" | ");

    // Auto Shift Draft & Emergency Leave (switch to HK Manager workspace if switcher present)
    // GR-100: the switcher is hidden on the Personal tab, so open the Housekeeping tab first.
    await livePage.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click(); await livePage.waitForTimeout(200);
    const hkTab = livePage.locator("[data-testid='ws-tab-hk_hod']");
    if ((await hkTab.count()) > 0) { await hkTab.click(); await livePage.waitForTimeout(200); }
    await clickTile(livePage, "Shift Builder");
    await livePage.waitForTimeout(300);
    const draftTxt = (await mainTxt()) + " " + (await optionTxt());
    const draftClean = !demoAB.test(draftTxt);
    const realStaffShown = draftTxt.includes("BALRAJ SINGH");
    await checkOv("shift draft");
    const leaveAdvBtn = livePage.locator("main.app-main .seg button").filter({ hasText: "Leave Request Advisor" }).first();
    let leaveClean = true, leaveOpts = "";
    if ((await leaveAdvBtn.count()) > 0) {
      await leaveAdvBtn.click(); await livePage.waitForTimeout(200);
      leaveOpts = await optionTxt();
      leaveClean = !demoAB.test((await mainTxt()) + " " + leaveOpts);
      await checkOv("leave advisor");
    }

    // Linen / Floor Stores & Night HK
    await goHome(livePage);
    await clickTile(livePage, "Laundry & Amenities");
    await livePage.waitForTimeout(300);
    let laundryTxt = (await mainTxt()) + " " + (await optionTxt());
    const laundryTabs = livePage.locator("main.app-main button").filter({ hasText: /Approvals|Return|Handover/ });
    for (let i = 0; i < Math.min(await laundryTabs.count(), 6); i++) {
      if (await laundryTabs.nth(i).isVisible().catch(() => false)) { await laundryTabs.nth(i).click().catch(() => {}); await livePage.waitForTimeout(120); laundryTxt += " " + (await mainTxt()) + " " + (await optionTxt()); }
    }
    const laundryClean = !demoAB.test(laundryTxt) && !/Return Exception · Variance -1/.test(laundryTxt);
    await checkOv("laundry");
    await goHome(livePage);
    let nightClean = true;
    const nightBtn = livePage.locator(".tile-card").filter({ hasText: "Night Preparations" });
    if ((await nightBtn.count()) > 0) {
      await clickTile(livePage, "Night Preparations"); await livePage.waitForTimeout(250);
      nightClean = !demoAB.test((await mainTxt()) + " " + (await optionTxt()));
      await checkOv("night prep");
    }

    // Reports
    await goHome(livePage);
    let reportsClean = true, reportsSeen = false;
    const moreBtn = livePage.locator(".bottom-nav button").filter({ hasText: "More" }).first();
    if ((await moreBtn.count()) > 0) {
      await moreBtn.click(); await livePage.waitForTimeout(150);
      const rep = livePage.locator("main.app-main .tile-card").filter({ hasText: "Reports Hub" }).first();
      if ((await rep.count()) > 0) {
        await rep.click(); await livePage.waitForTimeout(250);
        reportsSeen = true;
        let rt = await mainTxt();
        const tabs = livePage.locator("main.app-main .seg button");
        for (let i = 0; i < await tabs.count(); i++) { await tabs.nth(i).click().catch(() => {}); await livePage.waitForTimeout(120); rt += " " + (await mainTxt()); }
        reportsClean = !demoAB.test(rt);
        await checkOv("reports");
      }
    }
    record(SEC_AB, "POS", "AB4: Live-mode Auto Shift Draft, Leave Advisor, Linen/Floor Stores, Night HK, and Reports show 0 'Simulate Re-Slice' / Siti / Mina / Rani / Lina strings, real on-shift HK staff, and 0 mobile horizontal overflow",
      draftClean && realStaffShown && leaveClean && laundryClean && nightClean && reportsClean && reportsSeen && ovAB.length === 0 && liveConsole.length === 0 && livePageErr.length === 0,
      "draftClean=" + draftClean + " realStaff=" + realStaffShown + " leaveClean=" + leaveClean + " leaveOpts=" + JSON.stringify(leaveOpts) + " laundryClean=" + laundryClean + " nightClean=" + nightClean + " reportsClean=" + reportsClean + " reportsSeen=" + reportsSeen + " overflow=" + JSON.stringify(ovAB) + " console=" + JSON.stringify(liveConsole.slice(0, 3)) + " pageErr=" + JSON.stringify(livePageErr.slice(0, 3)));
    if (ovAB.length) allOverflows.push(...ovAB.map((s) => "AB4 " + s));
    for (const e of liveConsole) allConsoleErrors.push("AB4: " + e);
    for (const e of livePageErr) allPageErrors.push("AB4: " + e);
    await liveCtx.close();
  } catch (e) { record(SEC_AB, "ERR", "Uncaught AB4", false, e.message.slice(0, 260)); }
  await envAB4.ctx.close();
}


// ==================== SECTION AC: AUTH LINK URL CLEANUP (INVITE / RESET TOKENS) ====================
{
  const SEC_AC = "Auth Link URL Cleanup (Sec AC)";
  const INV = "N2z4QMLgEpANIkloGf4kWvmsxvqB5zXB";
  const htmlAC = fs.readFileSync(path.join(WEB_DIST, "index.html"), "utf8");
  const jsAC = fs.readFileSync(path.join(WEB_DIST, "app.js"), "utf8");
  const hodUser = { uid: "u_hod", staffCode: "0001", name: "YUVARAJAH A/L AMURUTHA LINGAM", mobile: "+60120000001", email: null, role: "hod", roles: ["hk_hod"], department: "Housekeeping", anywhere: false, active: true, mustChangePassword: false, canActAsHm: false };
  async function acEnv(sessionActive) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [];
    // A logged-out /api/auth/me probe legitimately answers 401; that browser network log is expected, everything else counts.
    page.on("console", (m) => { if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(m.location()?.url || ""))) consoleErrs.push(m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    const state = { session: sessionActive };
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const u = new URL(route.request().url());
      const p = u.pathname;
      if (p === "/" || p === "/index.html" || /^\/(invite|reset)(\/|$)/.test(p)) return route.fulfill({ status: 200, contentType: "text/html", body: htmlAC });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAC });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(path.join(WEB_DIST, "sw.js"), "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(path.join(WEB_DIST, "manifest.webmanifest"), "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(path.join(WEB_DIST, p.slice(1))) });
      if (p === "/api/auth/me") {
        if (state.session) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ user: hodUser, impersonating: { active: false } }) });
        return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "UNAUTHENTICATED", message: "Not signed in" }) });
      }
      if (p === "/api/auth/login") { state.session = true; return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ token: "t", user: hodUser, impersonating: { active: false } }) }); }
      if (p === "/api/invites/accept" || p === "/api/password-resets/complete") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, uid: "u_new" }) });
      if (p === "/api/users") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ users: [] }) });
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], ledger: null, settings: {}, staff: [], al: { entitlement: 8, used: 0 } }) });
    });
    const loc = async () => await page.evaluate(() => ({ path: window.location.pathname, search: window.location.search }));
    const clean = (l) => l.path === "/" && !/(invite|reset|token)=/.test(l.search);
    const inviteShown = async () => (await page.locator("[data-testid='invite-accept-form']").count()) === 1;
    const resetShown = async () => (await page.locator("[data-testid='password-reset-form']").count()) === 1;
    const loginShown = async () => (await page.locator("[data-testid='login-form']").count()) === 1;
    const backBtn = () => page.locator("button", { hasText: "Back to Sign In" }).first();
    return { ctx, page, state, consoleErrs, pageErrs, loc, clean, inviteShown, resetShown, loginShown, backBtn };
  }
  const errsAC = [];

  // AC1: ?invite= shows Accept Staff Invite with token prefilled; Back to Sign In clears URL; reload lands on Sign In
  {
    const e = await acEnv(false);
    try {
      await e.page.goto("https://myoa-test.local/?invite=" + INV, { waitUntil: "domcontentloaded" });
      await e.page.waitForTimeout(500);
      const shown = await e.inviteShown();
      const prefilled = shown ? (await e.page.locator("[data-testid='invite-accept-form'] input").first().inputValue()) === INV : false;
      await e.backBtn().click(); await e.page.waitForTimeout(200);
      const loginAfterBack = await e.loginShown();
      const locBack = await e.loc();
      await e.page.reload({ waitUntil: "domcontentloaded" }); await e.page.waitForTimeout(500);
      const loginAfterReload = await e.loginShown();
      const inviteAfterReload = await e.inviteShown();
      const locReload = await e.loc();
      record(SEC_AC, "POS", "AC1: ?invite= opens Accept Staff Invite with token prefilled; Back to Sign In shows Sign In and strips invite= from the URL; reload lands on Sign In",
        shown && prefilled && loginAfterBack && e.clean(locBack) && loginAfterReload && !inviteAfterReload && e.clean(locReload),
        "shown=" + shown + " prefilled=" + prefilled + " loginBack=" + loginAfterBack + " locBack=" + JSON.stringify(locBack) + " loginReload=" + loginAfterReload + " inviteReload=" + inviteAfterReload + " locReload=" + JSON.stringify(locReload));
    } catch (err) { record(SEC_AC, "ERR", "Uncaught AC1", false, err.message.slice(0, 260)); }
    errsAC.push(...e.consoleErrs.map((s) => "AC1: " + s), ...e.pageErrs.map((s) => "AC1 page: " + s));
    await e.ctx.close();
  }

  // AC2: /invite/<x>?token= path form and ?reset= form: Back to Sign In normalizes to clean /
  {
    const e = await acEnv(false);
    try {
      await e.page.goto("https://myoa-test.local/invite/abc?token=" + INV + "&lang=ms", { waitUntil: "domcontentloaded" });
      await e.page.waitForTimeout(500);
      const shown = await e.inviteShown();
      await e.backBtn().click(); await e.page.waitForTimeout(200);
      const locPath = await e.loc();
      const loginPath = await e.loginShown();
      await e.page.reload({ waitUntil: "domcontentloaded" }); await e.page.waitForTimeout(500);
      const loginPathReload = await e.loginShown();

      await e.page.goto("https://myoa-test.local/?reset=" + INV, { waitUntil: "domcontentloaded" });
      await e.page.waitForTimeout(500);
      const resetShown = await e.resetShown();
      const resetPrefilled = resetShown ? (await e.page.locator("[data-testid='password-reset-form'] input").first().inputValue()) === INV : false;
      await e.backBtn().click(); await e.page.waitForTimeout(200);
      const locReset = await e.loc();
      await e.page.reload({ waitUntil: "domcontentloaded" }); await e.page.waitForTimeout(500);
      const loginResetReload = await e.loginShown();
      record(SEC_AC, "POS", "AC2: /invite path with ?token= and ?reset= links return to Sign In with a clean URL (non-auth params kept) and stay on Sign In after reload",
        shown && loginPath && locPath.path === "/" && !/token=/.test(locPath.search) && locPath.search.includes("lang=ms") && loginPathReload && resetShown && resetPrefilled && e.clean(locReset) && loginResetReload,
        "shown=" + shown + " loginPath=" + loginPath + " locPath=" + JSON.stringify(locPath) + " loginPathReload=" + loginPathReload + " resetShown=" + resetShown + " resetPrefilled=" + resetPrefilled + " locReset=" + JSON.stringify(locReset) + " loginResetReload=" + loginResetReload);
    } catch (err) { record(SEC_AC, "ERR", "Uncaught AC2", false, err.message.slice(0, 260)); }
    errsAC.push(...e.consoleErrs.map((s) => "AC2: " + s), ...e.pageErrs.map((s) => "AC2 page: " + s));
    await e.ctx.close();
  }

  // AC3: Accepting an invite clears the invite URL; signing in afterwards and reloading does not return to the invite form
  {
    const e = await acEnv(false);
    try {
      await e.page.goto("https://myoa-test.local/?invite=" + INV, { waitUntil: "domcontentloaded" });
      await e.page.waitForTimeout(500);
      const form = e.page.locator("[data-testid='invite-accept-form']");
      await form.locator("input[type='password']").fill("NewPassw0rd!");
      await e.page.locator("[data-testid='invite-accept-submit']").click(); await e.page.waitForTimeout(400);
      const loginAfterAccept = await e.loginShown();
      const successShown = (await e.page.locator("[data-testid='auth-success']").count()) === 1;
      const locAccept = await e.loc();
      await e.page.locator("[data-testid='login-form'] input[type='tel']").fill("+60120000001");
      await e.page.locator("[data-testid='login-form'] input[type='password']").fill("whatever");
      await e.page.locator("[data-testid='login-submit']").click(); await e.page.waitForTimeout(700);
      const signedIn = (await e.page.locator("[data-testid='login-form']").count()) === 0 && (await e.page.locator(".bottom-nav").count()) > 0;
      await e.page.reload({ waitUntil: "domcontentloaded" }); await e.page.waitForTimeout(700);
      const inviteAfterReload = await e.inviteShown();
      const appAfterReload = (await e.page.locator(".bottom-nav").count()) > 0;
      record(SEC_AC, "POS", "AC3: Successful invite acceptance switches to Sign In and clears invite= from the URL; after sign-in a reload restores the session, not Accept Staff Invite",
        loginAfterAccept && successShown && e.clean(locAccept) && signedIn && !inviteAfterReload && appAfterReload,
        "loginAfterAccept=" + loginAfterAccept + " success=" + successShown + " locAccept=" + JSON.stringify(locAccept) + " signedIn=" + signedIn + " inviteReload=" + inviteAfterReload + " appReload=" + appAfterReload);
    } catch (err) { record(SEC_AC, "ERR", "Uncaught AC3", false, err.message.slice(0, 260)); }
    errsAC.push(...e.consoleErrs.map((s) => "AC3: " + s), ...e.pageErrs.map((s) => "AC3 page: " + s));
    await e.ctx.close();
  }

  // AC4: Completing a password reset clears the reset URL
  {
    const e = await acEnv(false);
    try {
      await e.page.goto("https://myoa-test.local/reset?reset=" + INV, { waitUntil: "domcontentloaded" });
      await e.page.waitForTimeout(500);
      const shown = await e.resetShown();
      await e.page.locator("[data-testid='password-reset-form'] input[type='password']").fill("NewPassw0rd!");
      await e.page.locator("[data-testid='reset-submit']").click(); await e.page.waitForTimeout(400);
      const loginAfter = await e.loginShown();
      const locAfter = await e.loc();
      await e.page.reload({ waitUntil: "domcontentloaded" }); await e.page.waitForTimeout(500);
      const loginReload = await e.loginShown();
      record(SEC_AC, "POS", "AC4: Successful password reset switches to Sign In, clears /reset and reset= from the URL, and reload stays on Sign In",
        shown && loginAfter && e.clean(locAfter) && loginReload,
        "shown=" + shown + " loginAfter=" + loginAfter + " locAfter=" + JSON.stringify(locAfter) + " loginReload=" + loginReload);
    } catch (err) { record(SEC_AC, "ERR", "Uncaught AC4", false, err.message.slice(0, 260)); }
    errsAC.push(...e.consoleErrs.map((s) => "AC4: " + s), ...e.pageErrs.map((s) => "AC4 page: " + s));
    await e.ctx.close();
  }

  // AC5: Already signed-in user opening a stale invite link gets the session restored and the URL cleaned
  {
    const e = await acEnv(true);
    try {
      await e.page.goto("https://myoa-test.local/?invite=" + INV, { waitUntil: "domcontentloaded" });
      await e.page.waitForTimeout(800);
      const inviteShown = await e.inviteShown();
      const appShown = (await e.page.locator(".bottom-nav").count()) > 0;
      const loc = await e.loc();
      await e.page.reload({ waitUntil: "domcontentloaded" }); await e.page.waitForTimeout(700);
      const inviteReload = await e.inviteShown();
      const appReload = (await e.page.locator(".bottom-nav").count()) > 0;
      record(SEC_AC, "POS", "AC5: Signed-in user opening a stale ?invite= link has the active session restored, the invite URL cleared, and reload stays in the app",
        !inviteShown && appShown && e.clean(loc) && !inviteReload && appReload,
        "inviteShown=" + inviteShown + " appShown=" + appShown + " loc=" + JSON.stringify(loc) + " inviteReload=" + inviteReload + " appReload=" + appReload);
    } catch (err) { record(SEC_AC, "ERR", "Uncaught AC5", false, err.message.slice(0, 260)); }
    errsAC.push(...e.consoleErrs.map((s) => "AC5: " + s), ...e.pageErrs.map((s) => "AC5 page: " + s));
    await e.ctx.close();
  }

  // AC6: Offline preview (file://) keeps its own file path when clearing ?invite=
  {
    const env = await freshPage({ width: 390, height: 844 }, true);
    try {
      const { page } = env;
      await page.goto(HTML_URL + "?invite=" + INV); await page.waitForTimeout(400);
      const shown = (await page.locator("[data-testid='invite-accept-form']").count()) === 1;
      await page.locator("button", { hasText: "Back to Sign In" }).first().click(); await page.waitForTimeout(200);
      const loc = await page.evaluate(() => ({ path: window.location.pathname, search: window.location.search }));
      const loginBack = (await page.locator("[data-testid='login-form']").count()) === 1;
      await page.reload({ waitUntil: "domcontentloaded" }); await page.waitForTimeout(400);
      const inviteReload = (await page.locator("[data-testid='invite-accept-form']").count()) === 1;
      const locReload = await page.evaluate(() => window.location.search);
      record(SEC_AC, "POS", "AC6: Offline preview file opened with ?invite= returns to Sign In, drops invite= while keeping the preview file path, and reload does not reopen Accept Staff Invite",
        shown && loginBack && loc.path.endsWith("MyCiti-Integrated-Staff-App-Preview.html") && !/invite=/.test(loc.search) && !inviteReload && !/invite=/.test(locReload),
        "shown=" + shown + " loginBack=" + loginBack + " loc=" + JSON.stringify(loc) + " inviteReload=" + inviteReload + " searchReload=" + JSON.stringify(locReload));
    } catch (err) { record(SEC_AC, "ERR", "Uncaught AC6", false, err.message.slice(0, 260)); }
    harvest("Auth-Link-URL-Cleanup-SecAC", env);
    await env.ctx.close();
  }
  for (const s of errsAC) { if (s.includes(" page: ")) allPageErrors.push(s); else allConsoleErrors.push(s); }
}

// ==================== SECTION AD: LIVE-MODE FAKE NAME / HARDCODED EXAMPLE PURGE ====================
{
  const SEC_AD = "Live-Mode Fake Name Purge (Sec AD)";
  const DIST = WEB_DIST_PREFIX;
  const htmlAD = fs.readFileSync(DIST + "index.html", "utf8");
  const jsAD = fs.readFileSync(DIST + "app.js", "utf8");
  const klToday = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const adminUser = { uid: "u_adm", staffCode: "ADMIN", name: "HARVINDER SINGH", mobile: "", email: null, role: "hm", roles: ["hm"], department: "Management", anywhere: true, active: true, mustChangePassword: false, canActAsHm: true };
  const liveUsers = [
    { uid: "u_adm", staffCode: "ADMIN", name: "HARVINDER SINGH", mobile: "", email: null, role: "hm", roles: ["hm"], department: "Management", extraViewDepts: [], anywhere: true, active: true, mustChangePassword: false },
    { uid: "u_hk1", staffCode: "0014", name: "BALRAJ SINGH", mobile: "+60120000002", email: null, role: "staff", roles: ["hk_staff"], department: "Housekeeping", extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false },
    { uid: "u_hk2", staffCode: "0032", name: "CHAHAT ALI", mobile: "", email: null, role: "staff", roles: ["hk_staff"], department: "Housekeeping", extraViewDepts: [], anywhere: true, active: true, mustChangePassword: false },
    { uid: "u_hk3", staffCode: "0009", name: "MOHD ZAINI BIN ZAKARIA", mobile: "+60120000004", email: null, role: "staff", roles: ["hk_staff"], department: "Housekeeping", extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false },
    { uid: "u_hod", staffCode: "0001", name: "YUVARAJAH A/L AMURUTHA LINGAM", mobile: "+60120000001", email: null, role: "hod", roles: ["hk_hod"], department: "Housekeeping", extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false },
  ];
  const liveShifts = Array.from({ length: 26 }, (_, i) => ({ code: "HK_T" + String(i + 1).padStart(2, "0"), name: "Live Shift " + (i + 1), department: "Housekeeping", start_time: "08:00", end_time: "17:00", break_minutes: 60, overnight: 0, active: 1 }));
  const FAKE = /\b(Siti|Mina|Nadia Azman|Kamal Hassan|Rani|Lina|Farah|Nurul|Yuva|Aisyah|Dewi)\b|att-000\d|KL Fresh Linen|(?<!Main )HK Store|12-310 44\d\d|12-000 0000|preview\.mycitihotel|Quick Demo|LED Downlight|Hotel GPS 12m|Normal \(28 rooms\)|Peak Weekend \(44 rooms\)/;

  async function adEnv(sessionActive, vp = { width: 390, height: 844 }) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: true, acceptDownloads: true });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [], overflows = [];
    page.on("console", (m) => { if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(m.location()?.url || ""))) consoleErrs.push(m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    const state = { session: sessionActive };
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p === "/" || p === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlAD });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAD });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(DIST + "sw.js", "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(DIST + "manifest.webmanifest", "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(DIST + p) });
      const J = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
      if (p === "/api/auth/me") return state.session ? J({ user: adminUser, impersonating: { active: false } }) : J({ error: "UNAUTHENTICATED" }, 401);
      if (p === "/api/auth/login") { state.session = true; return J({ token: "t", user: adminUser, impersonating: { active: false } }); }
      if (p === "/api/users") return J({ users: liveUsers });
      if (p === "/api/shifts") return J({ shifts: liveShifts });
      if (p === "/api/housekeeping/shift-staff") return J({ date: klToday, rosterPublished: true, staff: [
        { uid: "u_hk1", name: "BALRAJ SINGH", role: "staff", shiftCode: "HK_8_5", dayType: "W", onShift: true },
        { uid: "u_hk2", name: "CHAHAT ALI", role: "staff", shiftCode: "HK_M3", dayType: "W", onShift: true },
        { uid: "u_hk3", name: "MOHD ZAINI BIN ZAKARIA", role: "staff", shiftCode: "HK_M2", dayType: "W", onShift: true },
      ] });
      if (p === "/api/rooms") return J({ rooms: [
        { room_number: "201", floor: 2, room_type: "Deluxe", occupancy_status: "vacant", cleanliness_status: "dirty", inspection_status: "pending", block_status: "none", maintenance_status: "ok", assigned_to_uid: "u_hk1", assigned_to_name: "BALRAJ SINGH" },
        { room_number: "202", floor: 2, room_type: "Standard", occupancy_status: "due_out", cleanliness_status: "dirty", inspection_status: "inspected", block_status: "none", maintenance_status: "ok", assigned_to_uid: "u_hk2", assigned_to_name: "CHAHAT ALI", task_started_at: new Date(Date.now() - 60 * 60000).toISOString(), task_completed_at: new Date(Date.now() - 30 * 60000).toISOString() },
        { room_number: "305", floor: 3, room_type: "Superior", occupancy_status: "stayover", cleanliness_status: "dirty", inspection_status: "pending", block_status: "none", maintenance_status: "ok" },
      ] });
      if (p === "/api/settings") return J({ settings: {
        linen_inventory: { "Bedsheet T": { normal: 64, stained: 4, par: 60 }, "B.towel": { normal: 186, stained: 11, par: 180 } },
        amenities_inventory: { Coffee: { stock: 165, par: 150 } },
        fixture_inventory: { "Drinking mug": 34, "Extra pillow": 16, "Extra bed (rollaway)": 12 },
      } });
      if (p === "/api/maintenance/inventory") return J({ items: [] });
      return J({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], ledger: null, settings: {}, staff: [], al: { entitlement: 8, used: 0 } });
    });
    await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(800);
    const ov = async (label) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })); if (o.sw > o.iw + 1) overflows.push(label + " (" + o.sw + ">" + o.iw + ")"); };
    const main = async () => (await page.locator("main.app-main").innerText().catch(() => "")) + " " + (await page.locator("main.app-main option").allInnerTexts().catch(() => [])).join(" | ");
    const placeholders = async () => await page.evaluate(() => Array.from(document.querySelectorAll("[placeholder]")).map((e) => e.getAttribute("placeholder") || "").join(" | "));
    return { ctx, page, consoleErrs, pageErrs, overflows, ov, main, placeholders };
  }
  const errsAD = { c: [], p: [], o: [] };
  const harvestAD = (e) => { errsAD.c.push(...e.consoleErrs); errsAD.p.push(...e.pageErrs); errsAD.o.push(...e.overflows); };
  async function openMoreTile(page, name) {
    await page.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await page.waitForTimeout(200);
    const t = page.locator("main.app-main .tile-card").filter({ hasText: name }).first();
    if ((await t.count()) === 0) return false;
    await t.click(); await page.waitForTimeout(300);
    return true;
  }

  // AD1: signed-out live Sign In has neutral mobile placeholder (no demo phone)
  {
    const e = await adEnv(false);
    try {
      const tel = e.page.locator("[data-testid='login-form'] input[type='tel']");
      const ph = (await tel.count()) > 0 ? await tel.first().getAttribute("placeholder") : null;
      const txt = await e.page.locator("body").innerText();
      await e.ov("sign in");
      record(SEC_AD, "POS", "AD1: Live Sign In mobile placeholder is 'Mobile number' with no demo phone (+60 12-310 4407) or demo names",
        ph === "Mobile number" && !/12-310 4407/.test(txt) && !FAKE.test(txt), "placeholder=" + JSON.stringify(ph));
    } catch (err) { record(SEC_AD, "ERR", "Uncaught AD1", false, err.message.slice(0, 260)); }
    harvestAD(e); await e.ctx.close();
  }

  const e = await adEnv(true);
  const pg = e.page;
  try {
    // AD2: More tab hides dead Switch Role; profile shows no demo phone/email fallback
    await pg.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await pg.waitForTimeout(200);
    const moreTxt = await e.main();
    const switchRoleBtns = await pg.locator("main.app-main button").filter({ hasText: /^Switch Role$/ }).count();
    await e.ov("more");
    record(SEC_AD, "POS", "AD2: Live More tab hides the dead 'Switch Role' button and shows the real signed-in name without demo phone/email fallback",
      switchRoleBtns === 0 && moreTxt.includes("HARVINDER") && !/12-310 44|@mycitihotel\.com/.test(moreTxt) && !FAKE.test(moreTxt),
      "switchRole=" + switchRoleBtns + " txt=" + JSON.stringify(moreTxt.slice(0, 200)));

    // AD3: CSV templates download real staff only
    const reportsOpened = await openMoreTile(pg, "Reports Hub");
    let csvOk = false, csvDetail = "";
    if (reportsOpened) {
      const excelTab = pg.locator("main.app-main .seg button").filter({ hasText: /Excel/ }).first();
      if ((await excelTab.count()) > 0) { await excelTab.click(); await pg.waitForTimeout(200); }
      const tplSel = pg.locator("main.app-main select").filter({ has: pg.locator("option[value='staff_directory']") }).first();
      const results = [];
      for (const tpl of ["staff_directory", "leave_entitlements", "roster_targets", "payroll_attendance", "default_shifts", "staff_birthdays", "shifts_holidays", "rooms_master", "inventory_reorder"]) {
        if ((await tplSel.count()) > 0) { await tplSel.selectOption(tpl); await pg.waitForTimeout(150); }
        const dlBtn = pg.locator("main.app-main button").filter({ hasText: /Download.*Template|Template/ }).first();
        if ((await dlBtn.count()) === 0) { results.push(tpl + ":nobtn"); continue; }
        const [dl] = await Promise.all([pg.waitForEvent("download", { timeout: 8000 }), dlBtn.click()]);
        const content = fs.readFileSync(await dl.path(), "utf8");
        const bad = /\b(Siti|Mina)\b|Nadia Azman|Kamal Hassan|att-000\d|MC-002[12]|12-310 44/.test(content);
        const lines = content.trim().split("\n");
        const staffTpl = ["staff_directory", "leave_entitlements", "roster_targets", "payroll_attendance", "default_shifts", "staff_birthdays"].includes(tpl);
        const real = staffTpl ? content.includes("BALRAJ SINGH") || content.includes("0014") : lines.length === 1;
        results.push(tpl + ":" + (bad ? "FAKE" : "clean") + "/" + (real ? "real" : "missing") + "/" + lines.length);
      }
      csvDetail = results.join(", ");
      csvOk = results.length === 9 && results.every((r) => r.includes(":clean/real/"));
      await e.ov("reports excel");
    }
    record(SEC_AD, "POS", "AD3: Live CSV templates contain only real staff (real staffCode/name) or headers-only — zero Siti / Mina / Nadia Azman / Kamal Hassan / att-000x",
      reportsOpened && csvOk, "opened=" + reportsOpened + " " + csvDetail);

    // AD4: Reports / My Performance shows real signed-in user; turnaround from real timestamps
    await pg.locator(".bottom-nav button").filter({ hasText: "Personal" }).first().click(); await pg.waitForTimeout(200);
    let perfOk = false, perfDetail = "";
    if (await openMoreTile(pg, "Reports Hub")) {
      const ownerTab = pg.locator("main.app-main .seg button").filter({ hasText: /Owner/ }).first();
      let ownerTxt = "";
      if ((await ownerTab.count()) > 0) { await ownerTab.click(); await pg.waitForTimeout(200); ownerTxt = await e.main(); }
      const turnCells = await pg.locator("[data-testid='owner-kpi-dashboard'] table.tbl tbody tr td:last-child").allInnerTexts().catch(() => []);
      const perfTab = pg.locator("main.app-main .seg button").filter({ hasText: /My Performance/ }).first();
      let perfTxt = "";
      if ((await perfTab.count()) > 0) { await perfTab.click(); await pg.waitForTimeout(200); perfTxt = await e.main(); }
      const dates = await pg.locator("main.app-main input[type='date']").evaluateAll((els) => els.map((x) => x.value)).catch(() => []);
      const turnOk = turnCells.length > 0 && turnCells.includes("30 min") && !turnCells.some((c) => /^(38|34|29|25|21) min$/.test(c.trim()));
      const dateOk = dates.length === 0 || dates.includes(klToday);
      perfOk = perfTxt.includes("HARVINDER") && !FAKE.test(perfTxt + " " + ownerTxt) && turnOk && dateOk;
      perfDetail = "perf=" + JSON.stringify(perfTxt.slice(0, 120)) + " turn=" + JSON.stringify(turnCells) + " dates=" + JSON.stringify(dates) + " klToday=" + klToday;
      await e.ov("reports");
    }
    record(SEC_AD, "POS", "AD4: Live Reports / My Performance binds to the signed-in user (real uid), uses current KL dates, and computes turnaround from real task timestamps (30 min) instead of 38/34/29/25/21",
      perfOk, perfDetail);

    // AD5: Laundry live — no KL Fresh Linen / HK Store / 14 / 148
    await pg.locator(".bottom-nav button").filter({ hasText: "Personal" }).first().click(); await pg.waitForTimeout(200);
    let lauOk = false, lauDetail = "";
    await pg.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click(); await pg.waitForTimeout(200);
    await pg.locator("main.app-main .tile-card").filter({ hasText: "Laundry & Amenities" }).first().click();
    await pg.waitForTimeout(300);
    let lau = await e.main();
    const segBtns = pg.locator("main.app-main .seg button");
    for (let i = 0; i < await segBtns.count(); i++) {
      if (await segBtns.nth(i).isVisible().catch(() => false)) { await segBtns.nth(i).click().catch(() => {}); await pg.waitForTimeout(150); lau += " " + (await e.main()) + " " + (await e.placeholders()); }
    }
    const flowBtn = pg.locator("main.app-main .seg button").filter({ hasText: "8-Stage Flow" }).first();
    let flowStages = [];
    if ((await flowBtn.count()) > 0) { await flowBtn.click(); await pg.waitForTimeout(150); flowStages = await pg.locator("main.app-main .kpi-card .kpi-num").allInnerTexts(); lau += " " + (await e.main()); }
    const sendBtn = pg.locator("main.app-main .seg button").filter({ hasText: "Send Out" }).first();
    let sendVals = [];
    if ((await sendBtn.count()) > 0) {
      await sendBtn.click(); await pg.waitForTimeout(150);
      sendVals = await pg.locator("main.app-main .step-val").allInnerTexts();
      lau += " " + (await e.main());
      const wa = pg.locator("main.app-main button").filter({ hasText: "Print / WhatsApp Summary" }).first();
      if ((await wa.count()) > 0) { await wa.click(); await pg.waitForTimeout(150); lau += " " + (await e.main()); }
      await pg.locator("main.app-main button").filter({ hasText: "Confirm Send Out" }).first().click(); await pg.waitForTimeout(250);
      lau += " " + (await e.main());
    }
    const sendZero = sendVals.length > 0 && sendVals.every((v) => v.trim() === "0");
    const flowZero = flowStages.length >= 6 && flowStages[4].trim() === "0" && flowStages[5].trim() === "0";
    const dynBatch = lau.includes("EXT-" + klToday.slice(0, 4) + "-" + klToday.slice(5).replace("-", ""));
    lauOk = !/KL Fresh Linen|(?<!Main )HK Store|EXT-2026-1219N|20 Dec, 2:00 PM|Prepared by HK/.test(lau) && !FAKE.test(lau) && sendZero && flowZero && dynBatch && /External Laundry/.test(lau);
    lauDetail = "send=" + JSON.stringify(sendVals) + " flow=" + JSON.stringify(flowStages) + " dynBatch=" + dynBatch + " fake=" + JSON.stringify((lau.match(FAKE) || [])[0] || "");
    await e.ov("laundry");
    record(SEC_AD, "POS", "AD5: Live Laundry has no 'KL Fresh Linen' / 'HK Store' / demo batch, send-out counts start at 0, new batch uses EXT-YYYY-MMDD + 'External Laundry', and Return Inspection / Clean Return are 0 with no live batches",
      lauOk, lauDetail);

    // AD6: Rooms — Quick Demo hidden in live mode
    await pg.locator(".bottom-nav button").filter({ hasText: "Personal" }).first().click(); await pg.waitForTimeout(200);
    let roomsOk = false, roomsDetail = "";
    await pg.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click(); await pg.waitForTimeout(200);
    await pg.locator("main.app-main .tile-card").filter({ hasText: "Rooms & Cleaning" }).first().click(); await pg.waitForTimeout(300);
    const opened = /Rooms/.test(await e.main());
    await pg.waitForTimeout(300);
    const roomsTxt = await e.main();
    const quick = await pg.locator("button:has-text('Quick Demo')").count();
    roomsOk = opened && quick === 0 && !/Quick Demo/.test(roomsTxt);
    roomsDetail = "opened=" + opened + " quick=" + quick + " head=" + JSON.stringify(roomsTxt.slice(0, 120));
    await e.ov("rooms");
    record(SEC_AD, "POS", "AD6: Live Rooms hides the 'Take all 8 (Quick Demo)' photo button", roomsOk, roomsDetail);

    // AD7: Admin Settings — real live shifts (26)
    await pg.locator(".bottom-nav button").filter({ hasText: "Personal" }).first().click(); await pg.waitForTimeout(200);
    let admOk = false, admDetail = "";
    if (await openMoreTile(pg, "Admin Settings")) {
      let wizTxt = "", ph = "";
      const wizBtns = pg.locator("main.app-main button").filter({ hasText: "Open Wizard" });
      if ((await wizBtns.count()) >= 3) {
        await wizBtns.nth(2).click(); await pg.waitForTimeout(300);
        // GR-98: Shifts Management lives directly on the 3. Shifts & Clock Rules tile (no Step 2)
        await pg.locator("[data-testid='shifts-table'] tbody tr").first().waitFor({ timeout: 5000 }).catch(() => {});
        wizTxt = await e.main(); ph = await e.placeholders();
      }
      const shiftCount = await pg.locator("[data-testid^='shift-row-']").count();
      const demoShifts = /HK-DAY|HK-NIGHT|FO-AM|MNT-DAY|MGMT/.test(wizTxt);
      admOk = shiftCount === 26 && !demoShifts && !/e\.g\./.test(ph) && !FAKE.test(wizTxt);
      admDetail = "shiftCount=" + shiftCount + " demoShifts=" + demoShifts + " placeholders=" + JSON.stringify(ph.slice(0, 200));
      await e.ov("admin shifts");
    }
    record(SEC_AD, "POS", "AD7: Live Admin Settings shows all 26 live shifts (no demo 6 shifts) and no 'e.g.' example placeholders", admOk, admDetail);

    // AD8: Leave advisor neutral
    await pg.locator(".bottom-nav button").filter({ hasText: "Personal" }).first().click(); await pg.waitForTimeout(200);
    let leaveOk = false, leaveDetail = "";
    await pg.locator("main.app-main .tile-card").filter({ hasText: "Leave Application and Status" }).first().click(); await pg.waitForTimeout(300);
    const lvTxt = await e.main();
    const lvDates = await pg.locator("main.app-main input[type='date']").evaluateAll((els) => els.map((x) => x.value)).catch(() => []);
    leaveOk = !/% occupancy|% occ/.test(lvTxt) && !FAKE.test(lvTxt) && (lvDates.length === 0 || lvDates.every((d) => d === klToday));
    leaveDetail = "dates=" + JSON.stringify(lvDates) + " klToday=" + klToday + " head=" + JSON.stringify(lvTxt.slice(0, 160));
    await e.ov("leave");
    record(SEC_AD, "POS", "AD8: Live Leave screen shows no hardcoded ADVISOR_70D occupancy figures, defaults dates to today (KL), and has no demo names", leaveOk, leaveDetail);

    // AD9: Shift advisor live room load
    await pg.locator(".bottom-nav button").filter({ hasText: "Personal" }).first().click(); await pg.waitForTimeout(200);
    let shiftOk = false, shiftDetail = "";
    await pg.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click(); await pg.waitForTimeout(200);
    await pg.locator("main.app-main .tile-card").filter({ hasText: "Shift Builder" }).first().click(); await pg.waitForTimeout(300);
    const advBtn = pg.locator("main.app-main .seg button").filter({ hasText: "Leave Request Advisor" }).first();
    if ((await advBtn.count()) > 0) { await advBtn.click(); await pg.waitForTimeout(200); }
    const sbTxt = await e.main();
    shiftOk = !/Normal \(28 rooms\)|Peak Weekend \(44 rooms\)/.test(sbTxt) && /Live room load today/.test(sbTxt) && !FAKE.test(sbTxt);
    shiftDetail = JSON.stringify(sbTxt.slice(0, 240));
    await e.ov("shift advisor");
    record(SEC_AD, "POS", "AD9: Live Shift Leave Advisor computes room load from live rooms (no 'Normal (28 rooms)' / 'Peak Weekend (44 rooms)')", shiftOk, shiftDetail);
  } catch (err) { record(SEC_AD, "ERR", "Uncaught AD", false, err.message.slice(0, 260)); }
  harvestAD(e); await e.ctx.close();

  record(SEC_AD, "POS", "AD10: Live-mode purge sweep has 0 console errors, 0 page errors, 0 horizontal overflows",
    errsAD.c.length === 0 && errsAD.p.length === 0 && errsAD.o.length === 0,
    "console=" + JSON.stringify(errsAD.c.slice(0, 4)) + " page=" + JSON.stringify(errsAD.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAD.o));
  allConsoleErrors.push(...errsAD.c.map((s) => "AD: " + s));
  allPageErrors.push(...errsAD.p.map((s) => "AD: " + s));
  allOverflows.push(...errsAD.o.map((s) => "AD: " + s));
}
}
