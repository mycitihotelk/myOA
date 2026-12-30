import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "view-as-live-hk";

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



// ==================== SECTION Y: SUPERUSER VIEW-AS-USER & HARDCODED DEFAULTS REMOVED ====================
{
  const envY = await freshPage({ width: 1280, height: 820 }, true);
  const { page: pY } = envY;
  try {
    // Y1: Hardcoded form defaults removed on Guest Requests & Staff Requests + empty submit blocked
    await switchRole(pY, "Harvinder");
    await pY.locator(".quick-tile", { hasText: "Guest Requests" }).first().click(); await pY.waitForTimeout(200);
    const guestRoomInp = pY.locator("input[aria-label='Guest request room number']");
    const guestRoomVal = await guestRoomInp.inputValue();
    const guestRoomPh = (await guestRoomInp.getAttribute("placeholder")) || "";
    const guestReqCountBefore = await pY.locator("main.app-main .box").count();
    await pY.locator("button", { hasText: "Submit Guest Request" }).click(); await pY.waitForTimeout(150);
    const guestBlocked = (await pY.locator(".toast").innerText().catch(() => "")).toLowerCase().includes("room") || (await pY.locator("main.app-main .box").count()) === guestReqCountBefore;

    await pY.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await pY.waitForTimeout(150);
    await clickTile(pY, "Staff Requests");
    const staffLocInp = pY.locator("main.app-main input.inp").first();
    const staffLocVal = await staffLocInp.inputValue();
    record("View-as & Defaults (Sec Y)", "POS", "Y1: Guest Requests & Staff Requests inputs start empty (not '305'/'Floor 2 Pantry') and block empty submit",
      guestRoomVal === "" && guestRoomPh.length > 0 && guestBlocked && staffLocVal === "",
      "guestVal=" + JSON.stringify(guestRoomVal) + " ph=" + JSON.stringify(guestRoomPh) + " blocked=" + guestBlocked + " staffVal=" + JSON.stringify(staffLocVal));

    // Y2: Non-superusers (Attendant, Admin, HR) do NOT see the View-as switcher
    let nonSuHidden = true;
    for (const who of ["Siti", "Irfan", "Aina"]) {
      await switchRole(pY, who);
      const cnt = await pY.locator("[data-testid='view-as-switcher']").count();
      if (cnt !== 0) nonSuHidden = false;
    }
    record("View-as & Defaults (Sec Y)", "NEG", "Y2: Non-superusers (Attendant, Admin, HR) do NOT see View-as switcher", nonSuHidden, "allHidden=" + nonSuHidden);

    // Y3: Superuser sees View-as switcher, switches to Attendant (Siti), sees sticky banner & no More tab, and returns cleanly
    await switchRole(pY, "Superuser");
    const suHasSwitcher = (await pY.locator("[data-testid='view-as-switcher']").count()) === 1;
    const switcher = pY.locator("[data-testid='view-as-switcher']");
    await switcher.click(); await pY.waitForTimeout(150);
    const sitiOpt = pY.locator("[data-testid='view-as-menu'] button").filter({ hasText: /Siti/i }).first();
    const attOpt = (await sitiOpt.count()) > 0 ? "Siti" : "";
    if (attOpt) { await sitiOpt.click(); await pY.waitForTimeout(250); }
    const bannerTxt = await pY.locator("[data-testid='impersonation-banner']").innerText().catch(() => "");
    const attMoreCount = await pY.locator(".bottom-nav button").filter({ hasText: "More" }).count();
    await pY.locator("[data-testid='stop-impersonate-btn']").click(); await pY.waitForTimeout(250);
    const bannerGone = (await pY.locator("[data-testid='impersonation-banner']").count()) === 0;
    const suMoreRestored = (await pY.locator(".bottom-nav button").filter({ hasText: "More" }).count()) === 1;
    record("View-as & Defaults (Sec Y)", "POS", "Y3: Superuser View-as switches to Attendant with sticky banner & exact nav, then Return to Superuser restores view",
      suHasSwitcher && Boolean(attOpt) && /Viewing as/i.test(bannerTxt) && /Siti/i.test(bannerTxt) && attMoreCount === 0 && bannerGone && suMoreRestored,
      "su=" + suHasSwitcher + " opt=" + attOpt + " banner=" + bannerTxt.slice(0, 60) + " attMore=" + attMoreCount + " gone=" + bannerGone + " suMore=" + suMoreRestored);

    // Y4: Superuser can also launch View-as from Admin Settings -> Users table
    await pY.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await pY.waitForTimeout(150);
    await clickTile(pY, "Admin Settings");
    const usrCard = pY.locator(".box").filter({ hasText: "2. Roles, Permissions & Staff Directory" }).first();
    await usrCard.locator("button", { hasText: "Open Wizard" }).click(); await pY.waitForTimeout(200);
    const viewAsRowBtn = pY.locator("button[data-testid^='user-mgmt-view-as-']").first();
    const rowBtnExists = (await viewAsRowBtn.count()) > 0;
    if (rowBtnExists) {
      await viewAsRowBtn.click(); await pY.waitForTimeout(250);
    }
    const y4Banner = (await pY.locator("[data-testid='impersonation-banner']").count()) === 1;
    if (y4Banner) {
      await pY.locator("[data-testid='stop-impersonate-btn']").click(); await pY.waitForTimeout(200);
    }
    const y4Restored = (await pY.locator("[data-testid='impersonation-banner']").count()) === 0;
    record("View-as & Defaults (Sec Y)", "POS", "Y4: Superuser can click 'View as' on User Management row and return to Superuser",
      rowBtnExists && y4Banner && y4Restored,
      "btn=" + rowBtnExists + " banner=" + y4Banner + " restored=" + y4Restored);

    harvest("View-as-and-Defaults-SecY", envY);
  } catch (e) { record("View-as & Defaults (Sec Y)", "ERR", "Uncaught", false, e.message.slice(0, 260)); }
  await envY.ctx.close();
}


// ==================== SECTION Z: MULTI-ROLE SETUP & WORKSPACE SWITCHER ====================
{
  const envZ = await freshPage({ width: 1280, height: 820 }, true);
  const { page: pZ } = envZ;
  try {
    // Z1: Admin Settings -> Users shows multi-role checkboxes and assigns 2 roles (HK Manager + HR Manager)
    await switchRole(pZ, "Superuser");
    await pZ.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await pZ.waitForTimeout(150);
    await clickTile(pZ, "Admin Settings");
    const usrCard = pZ.locator(".box").filter({ hasText: "2. Roles, Permissions & Staff Directory" }).first();
    await usrCard.locator("button", { hasText: "Open Wizard" }).click(); await pZ.waitForTimeout(200);

    const firstEditBtn = pZ.locator("button[data-testid^='edit-roles-']").first();
    const editTestId = (await firstEditBtn.getAttribute("data-testid")) || "";
    const targetId = editTestId.replace("edit-roles-", "");
    await firstEditBtn.click(); await pZ.waitForTimeout(150);

    // Ensure hk_hod and hr are checked, and uncheck initial single role if different
    const hkHodCb = pZ.locator("[data-testid='role-toggle-" + targetId + "-hk_hod']");
    const hrCb = pZ.locator("[data-testid='role-toggle-" + targetId + "-hr']");
    const cbCount = (await hkHodCb.count()) + (await hrCb.count());
    if (cbCount === 2) {
      if (!(await hkHodCb.isChecked())) await hkHodCb.check();
      if (!(await hrCb.isChecked())) await hrCb.check();
      const hkStaffCb = pZ.locator("[data-testid='role-toggle-" + targetId + "-hk_staff']");
      if ((await hkStaffCb.count()) > 0 && (await hkStaffCb.isChecked())) await hkStaffCb.uncheck();
      await pZ.locator("[data-testid='save-roles-" + targetId + "']").click();
      await pZ.waitForTimeout(200);
    }
    const rolesCellTxt = await pZ.locator("[data-testid='user-roles-" + targetId + "']").innerText().catch(() => "");
    record("Multi-Role & Switcher (Sec Z)", "POS", "Z1: Admin Settings -> Users shows multi-role checkboxes and assigns 2 roles (HK Manager + HR Manager)",
      cbCount === 2 && /HK Manager/i.test(rolesCellTxt) && /HR Manager/i.test(rolesCellTxt),
      "targetId=" + targetId + " rolesCell=" + JSON.stringify(rolesCellTxt));

    // Z2: Multi-role staff member sees Personal + assigned role tabs, defaults to Personal, switches cleanly without signing out
    const viewBtn = pZ.locator("[data-testid='user-mgmt-view-as-" + targetId + "']");
    if ((await viewBtn.count()) > 0) {
      await viewBtn.click();
      await pZ.waitForTimeout(250);
    }
    // GR-100: the View: switcher is hidden on the Personal tab; multi-role switching is reached from a department tab.
    const zPersonalNoSwitcher = (await pZ.locator("[data-testid='workspace-switcher']").count()) === 0;
    await pZ.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click(); await pZ.waitForTimeout(200);
    const wsVisible = zPersonalNoSwitcher && (await pZ.locator("[data-testid='workspace-switcher']").count()) === 1;
    const personalSelectedInit = (await pZ.locator("[data-testid='ws-tab-personal']").getAttribute("aria-selected")) === "true";
    const hasHkTab = (await pZ.locator("[data-testid='ws-tab-hk_hod']").count()) === 1;
    const hasHrTab = (await pZ.locator("[data-testid='ws-tab-hr']").count()) === 1;

    // Switch to HK Manager
    await pZ.locator("[data-testid='ws-tab-hk_hod']").click(); await pZ.waitForTimeout(200);
    const hkSelected = (await pZ.locator("[data-testid='ws-tab-hk_hod']").getAttribute("aria-selected")) === "true";
    const hkHasRoomOps = /Housekeeping|Rooms/i.test(await pZ.locator("main.app-main").innerText());

    // Switch to HR Manager (HR workspace lands on the Personal-hub layout, where GR-100 hides the switcher;
    // the HR selection is then confirmed from the More tab, which keeps the operational switcher).
    await pZ.locator("[data-testid='ws-tab-hr']").click(); await pZ.waitForTimeout(200);
    const zHrLandingNoSwitcher = (await pZ.locator("[data-testid='workspace-switcher']").count()) === 0;
    if (zHrLandingNoSwitcher) { await pZ.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await pZ.waitForTimeout(200); }
    const hrSelected = (await pZ.locator("[data-testid='ws-tab-hr']").getAttribute("aria-selected")) === "true";
    const stillSignedIn = (await pZ.locator("[data-testid='workspace-switcher']").count()) === 1;

    // Switch back to Personal (lands on the Personal tab, where the switcher is hidden again)
    await pZ.locator("[data-testid='ws-tab-personal']").click(); await pZ.waitForTimeout(200);
    const backToPersonal = (await pZ.locator("[data-testid='workspace-switcher']").count()) === 0 && (await pZ.locator(".bottom-nav button.active").filter({ hasText: "Personal" }).count()) === 1;

    record("Multi-Role & Switcher (Sec Z)", "POS", "Z2: Multi-role staff sees Personal + assigned role tabs, defaults to Personal, and switches roles without signing out",
      wsVisible && personalSelectedInit && hasHkTab && hasHrTab && hkSelected && hkHasRoomOps && hrSelected && stillSignedIn && backToPersonal,
      "ws=" + wsVisible + " initPers=" + personalSelectedInit + " hkTab=" + hasHkTab + " hrTab=" + hasHrTab + " hkSel=" + hkSelected + " hrSel=" + hrSelected + " back=" + backToPersonal);

    // Z3: Mobile viewport (390x844) has 0 horizontal overflow with workspace switcher visible
    await pZ.setViewportSize({ width: 390, height: 844 });
    await pZ.waitForTimeout(200);
    const z3PersonalHidden = (await pZ.locator("[data-testid='workspace-switcher']").count()) === 0;
    await pZ.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await pZ.waitForTimeout(200);
    const mobMetrics = await pZ.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      wsPresent: Boolean(document.querySelector("[data-testid='workspace-switcher']")),
    }));
    record("Multi-Role & Switcher (Sec Z)", "POS", "Z3: Mobile viewport (390x844) has 0 horizontal overflow with workspace switcher visible",
      z3PersonalHidden && mobMetrics.wsPresent && mobMetrics.scrollWidth <= mobMetrics.innerWidth,
      "scrollWidth=" + mobMetrics.scrollWidth + " innerWidth=" + mobMetrics.innerWidth + " ws=" + mobMetrics.wsPresent + " personalHidden=" + z3PersonalHidden);

    harvest("Multi-Role-and-Switcher-SecZ", envZ);
  } catch (e) { record("Multi-Role & Switcher (Sec Z)", "ERR", "Uncaught", false, e.message.slice(0, 260)); }
  await envZ.ctx.close();
}


// ==================== SECTION AA: REAL SHIFT HK STAFF, ZERO DEMO DATA, 3-FILTER DISPATCH & CLICK-TO-REASSIGN ====================
{
  const envAA = await freshPage({ width: 1280, height: 820 }, true);
  const { page: pAA } = envAA;
  try {
    // AA1: Simulated live mode (via HTTP origin + /api/* mock) has ZERO demo names in Notifications & Alerts and Manager Dispatch
    const liveCtx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const livePage = await liveCtx.newPage(); livePage.setDefaultTimeout(10000);
    const htmlContent = fs.readFileSync(path.join(WEB_DIST, "index.html"), "utf8");
    const jsContent = fs.readFileSync(path.join(WEB_DIST, "app.js"), "utf8");
    await livePage.route("https://myoa-test.local/**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === "/" || u.pathname === "/index.html") {
        return route.fulfill({ status: 200, contentType: "text/html", body: htmlContent });
      }
      if (u.pathname === "/sw.js" || u.pathname === "/manifest.webmanifest" || u.pathname.startsWith("/icons/")) { return route.fulfill({ status: 404, body: "" }); }
      if (u.pathname === "/app.js") {
        return route.fulfill({ status: 200, contentType: "application/javascript", body: jsContent });
      }
      if (u.pathname === "/api/auth/me") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          user: { uid: "u_hod", staffCode: "HK01", name: "YUVARAJAH A/L AMURUTHA LINGAM", mobile: "+60120000001", email: null, role: "hod", roles: ["hk_hod"], department: "Housekeeping", anywhere: false, active: true, mustChangePassword: false, canActAsHm: false },
          impersonating: { active: false },
        }) });
      }
      if (u.pathname === "/api/housekeeping/shift-staff") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          date: "2026-12-27",
          rosterPublished: true,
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
            { room_number: "201", floor: 2, room_type: "Deluxe", occupancy_status: "vacant", cleanliness_status: "in_progress", inspection_status: "pending", block_status: "none", maintenance_status: "ok", assigned_to_uid: "u_hk1", assigned_to_name: "BALRAJ SINGH", task_started_at: new Date(Date.now() - 15 * 60000).toISOString(), task_expected_finish_at: new Date(Date.now() + 20 * 60000).toISOString() },
            { room_number: "202", floor: 2, room_type: "Standard", occupancy_status: "due_in", cleanliness_status: "dirty", inspection_status: "pending", block_status: "none", maintenance_status: "ok", assigned_to_uid: "u_hk2", assigned_to_name: "CHAHAT ALI" },
            { room_number: "305", floor: 3, room_type: "Superior", occupancy_status: "stayover", cleanliness_status: "dirty", inspection_status: "pending", block_status: "none", maintenance_status: "ok" },
          ],
        }) });
      }
      if (u.pathname === "/api/notifications") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ notifications: [] }) });
      }
      if (u.pathname === "/api/settings") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ settings: { ezee_guest_snapshot: { businessDate: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()), rooms: [
          { roomNo: "201", stayKind: "departed_today", occupancy: "vacant", cleanliness: "in_progress", blockStatus: "none" },
          { roomNo: "202", stayKind: "arrival_expected_after_checkout", occupancy: "due_in", cleanliness: "dirty", blockStatus: "none" },
          { roomNo: "305", stayKind: "stayover", occupancy: "stayover", cleanliness: "dirty", blockStatus: "none" },
        ] } } }) });
      }
      if (u.pathname.startsWith("/api/rooms/") && u.pathname.endsWith("/assign")) {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ task: { id: "t1" }, room: {} }) });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ users: [], items: [], otRequests: [], leaves: [], rosters: [], announcements: [], ledger: null, al: { entitlement: 8, used: 0 } }) });
    });
    await livePage.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await livePage.waitForTimeout(500);
    // Check Alerts screen has 0 demo names & 0 unread
    await livePage.locator(".bottom-nav button").filter({ hasText: "Alerts" }).first().click();
    await livePage.waitForTimeout(250);
    const alertsTxt = await livePage.locator("main.app-main").innerText();
    const demoRegex = /\b(Siti|Farah|Mina|Rani|Lina)\b/;
    const alertsClean = !demoRegex.test(alertsTxt) && /No alerts for your role right now/i.test(alertsTxt);
    // Check Rooms Dispatch has real HK staff names & 0 demo names & excludes Stayover Rm 305
    await livePage.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click();
    await livePage.waitForTimeout(200);
    await clickTile(livePage, "Rooms & Cleaning");
    await livePage.waitForTimeout(300);
    const dispatchTxt = await livePage.locator("[data-testid=manager-dispatch-panel]").innerText();
    const dispatchClean = !demoRegex.test(dispatchTxt) && dispatchTxt.includes("BALRAJ SINGH") && dispatchTxt.includes("Rm 201") && !dispatchTxt.includes("Rm 305");
    record("Real Shift HK & 3-Filter Dispatch (Sec AA)", "POS", "AA1: Live mode shows ZERO demo names in Notifications & Alerts and Manager Dispatch, hydrates real shift HK staff, and excludes Stayover rooms from Filter 1",
      alertsClean && dispatchClean,
      "alertsClean=" + alertsClean + " dispatchClean=" + dispatchClean);
    await liveCtx.close();

    // AA2: Filter 1 (Floor by Floor) — checkout-only rooms, floor grouping, color legend, cleaning staff name + start/expected finish timer
    await switchRole(pAA, "Farah");
    await clickTile(pAA, "Rooms & Cleaning");
    await pAA.waitForTimeout(250);
    const floorViewTxt = await pAA.locator("[data-testid=dispatch-view-floor]").innerText();
    const hasLegend = (await pAA.locator("[data-testid=dispatch-color-legend]").count()) === 1;
    const hasFloorHeading = /Floor 2|Floor 3|Floor 4/.test(floorViewTxt);
    const hasTimer = (await pAA.locator("[data-testid^=cleaning-timer-]").count()) >= 1;
    const timerTxt = await pAA.locator("[data-testid^=cleaning-timer-]").first().innerText();
    const timerValid = /Started\s+\d/i.test(timerTxt) && /Est\. finish\s+\d/i.test(timerTxt);
    const stayoverExcluded = !floorViewTxt.includes("Rm 309") && !floorViewTxt.includes("Rm 308") && !floorViewTxt.includes("Rm 305");
    record("Real Shift HK & 3-Filter Dispatch (Sec AA)", "POS", "AA2: Filter 1 (Floor by Floor) shows checkout-only rooms, floor groups, color legend, and live start/expected-finish timer on cleaning rooms",
      hasLegend && hasFloorHeading && hasTimer && timerValid && stayoverExcluded,
      "legend=" + hasLegend + " floors=" + hasFloorHeading + " timer=" + timerValid + " stayoverExcl=" + stayoverExcluded);

    // AA3: Filter 2 (By Names) — Cleaning, Waiting, Completed grouped per staff member
    await pAA.locator("[data-testid=dispatch-tab-names]").click();
    await pAA.waitForTimeout(200);
    const namesViewTxt = await pAA.locator("[data-testid=dispatch-view-names]").innerText();
    const namesValid = /Cleaning\s*\(/i.test(namesViewTxt) && /Pending\s*\(/i.test(namesViewTxt) && /Completed\s*\(/i.test(namesViewTxt);
    record("Real Shift HK & 3-Filter Dispatch (Sec AA)", "POS", "AA3: Filter 2 (By Names) shows Cleaning, Pending, and Completed rooms per HK staff member",
      namesValid,
      "namesValid=" + namesValid);

    // AA4: Filter 3 (Next Assigned Rooms) — dynamic next assigned room per staff + Auto-Assign actions
    await pAA.locator("[data-testid=dispatch-tab-next]").click();
    await pAA.waitForTimeout(200);
    const hasAutoAll = (await pAA.locator("[data-testid=auto-assign-all-btn]").count()) === 1;
    await pAA.locator("[data-testid=auto-assign-all-btn]").click();
    await pAA.waitForTimeout(150);
    const hasAutoNext = (await pAA.locator("[data-testid^=next-assigned-room-]").count()) >= 1;
    record("Real Shift HK & 3-Filter Dispatch (Sec AA)", "POS", "AA4: Filter 3 (Next Assigned Rooms) shows assigned pending checkout rooms after Auto-Assign",
      hasAutoAll && hasAutoNext,
      "autoAll=" + hasAutoAll + " autoNext=" + hasAutoNext);

    // AA5: Click-to-Reassign works from ALL 3 filter views for HK Supervisor, HK Manager, FO Manager, and HM + 390x844 mobile zero overflow
    let allRolesCanReassign = true;
    const roleCheckDetails = [];
    for (const [rLabel, rName] of [["HK Supervisor", "Nurul"], ["HK Manager", "Farah"], ["FO Manager", "Zainab"], ["HM", "Harvinder"]]) {
      await switchRole(pAA, rName);
      if (rName === "Zainab") {
        await clickTile(pAA, "Room Dispatch");
      } else {
        await clickTile(pAA, "Rooms & Cleaning");
      }
      await pAA.waitForTimeout(200);
      // Test click-to-reassign from Filter 1
      await pAA.locator("[data-testid=dispatch-tab-floor]").click();
      await pAA.waitForTimeout(120);
      await pAA.locator("[data-testid^=dispatch-room-card-]").first().click();
      await pAA.waitForTimeout(120);
      const m1 = (await pAA.locator("[data-testid=reassign-modal]").count()) === 1;
      if (m1) {
        await pAA.locator("[data-testid=confirm-reassign-btn]").click();
        await pAA.waitForTimeout(120);
      }
      // Test click-to-reassign from Filter 2
      await pAA.locator("[data-testid=dispatch-tab-names]").click();
      await pAA.waitForTimeout(120);
      await pAA.locator("[data-testid^=names-room-]").first().click();
      await pAA.waitForTimeout(120);
      const m2 = (await pAA.locator("[data-testid=reassign-modal]").count()) === 1;
      if (m2) {
        await pAA.locator("[data-testid=confirm-reassign-btn]").click();
        await pAA.waitForTimeout(120);
      }
      // Test click-to-reassign from Filter 3
      await pAA.locator("[data-testid=dispatch-tab-next]").click();
      await pAA.waitForTimeout(120);
      const nextBtn = pAA.locator("[data-testid^=next-room-reassign-]").first();
      let m3 = false;
      if ((await nextBtn.count()) > 0) {
        await nextBtn.click();
        await pAA.waitForTimeout(120);
        m3 = (await pAA.locator("[data-testid=reassign-modal]").count()) === 1;
        if (m3) {
          await pAA.locator("[data-testid=confirm-reassign-btn]").click();
          await pAA.waitForTimeout(120);
        }
      }
      const ok = m1 && m2 && m3;
      if (!ok) allRolesCanReassign = false;
      roleCheckDetails.push(rLabel + ":" + (ok ? "ok" : [m1, m2, m3].join("/")));
    }

    // Check 390x844 mobile viewport zero horizontal overflow on all 3 filter tabs
    await pAA.setViewportSize({ width: 390, height: 844 });
    await pAA.waitForTimeout(200);
    let mobileClean = true;
    for (const tabId of ["dispatch-tab-floor", "dispatch-tab-names", "dispatch-tab-next"]) {
      await pAA.locator('[data-testid="' + tabId + '"]').click();
      await pAA.waitForTimeout(150);
      const ov = await pAA.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      if (ov) mobileClean = false;
    }

    record("Real Shift HK & 3-Filter Dispatch (Sec AA)", "POS", "AA5: Click-to-Reassign works from all 3 filter views for HK Supervisor, HK Manager, FO Manager, and HM with 0 mobile overflow (390x844)",
      allRolesCanReassign && mobileClean,
      roleCheckDetails.join(", ") + " mobileClean=" + mobileClean);

    harvest("Real-Shift-HK-Dispatch-SecAA", envAA);
  } catch (e) { record("Real Shift HK & 3-Filter Dispatch (Sec AA)", "ERR", "Uncaught", false, e.message.slice(0, 260)); }
  await envAA.ctx.close();
}
}
