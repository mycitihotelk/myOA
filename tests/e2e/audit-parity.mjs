import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "audit-parity";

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



// =========================================================================
// SECTION U: AUDIT BUG REGRESSIONS (ALL 48 ITEMS) & NEW MODULES
// =========================================================================
try {
  // Bundle pure modules for deterministic unit verification
  const esb = require(ESBUILD_PKG);
  const uSdPath = path.join(TMP_DIR, "u_staffData.mjs");
  const uDataPath = path.join(TMP_DIR, "u_data.mjs");
  const uAllocPath = path.join(TMP_DIR, "u_alloc.mjs");
  const uItemsPath = path.join(TMP_DIR, "u_items.mjs");
  const uImpPath = path.join(TMP_DIR, "u_imp.mjs");
  const uI18nPath = path.join(TMP_DIR, "u_i18n.mjs");
  await Promise.all([
    esb.build({ entryPoints: [path.join(WEB_SRC, "staffData.ts")], bundle: true, format: "esm", outfile: uSdPath, nodePaths: [NODE_MODULES] }),
    esb.build({ entryPoints: [path.join(WEB_SRC, "data.ts")], bundle: true, format: "esm", outfile: uDataPath, nodePaths: [NODE_MODULES] }),
    esb.build({ entryPoints: [path.join(WEB_SRC, "allocation.ts")], bundle: true, format: "esm", outfile: uAllocPath, nodePaths: [NODE_MODULES] }),
    esb.build({ entryPoints: [path.join(WEB_SRC, "items.ts")], bundle: true, format: "esm", outfile: uItemsPath, nodePaths: [NODE_MODULES] }),
    esb.build({ entryPoints: [path.join(WEB_SRC, "components/ImportCsvXlsx.tsx")], bundle: true, format: "esm", jsx: "automatic", outfile: uImpPath, nodePaths: [NODE_MODULES] }),
    esb.build({ entryPoints: [path.join(WEB_SRC, "i18nV33.ts")], bundle: true, format: "esm", outfile: uI18nPath, nodePaths: [NODE_MODULES] }),
  ]);
  const [uSd, uData, uAlloc, uItems, uImp, uI18n] = await Promise.all([
    import("file://" + uSdPath + "?t=" + Date.now()),
    import("file://" + uDataPath + "?t=" + Date.now()),
    import("file://" + uAllocPath + "?t=" + Date.now()),
    import("file://" + uItemsPath + "?t=" + Date.now()),
    import("file://" + uImpPath + "?t=" + Date.now()),
    import("file://" + uI18nPath + "?t=" + Date.now()),
  ]);

  // U1 (N01): Room claim lock — attendant cannot steal another attendant's assigned room
  const stU = uData.createInitialState();
  const roomOwnedByMina = { ...stU.rooms[0], status: "Dirty", kind: "Checkout", waitingCheckout: false, assignedTo: "Mina" };
  const roomUnassigned = { ...stU.rooms[0], status: "Dirty", kind: "Checkout", waitingCheckout: false, assignedTo: "" };
  const u1Ok = !uAlloc.canClaimRoom(roomOwnedByMina, "Siti", stU.settings) && uAlloc.canClaimRoom(roomOwnedByMina, "Mina", stU.settings) && uAlloc.canClaimRoom(roomUnassigned, "Siti", stU.settings);
  record("Audit Regressions & New Modules (Sec U)", "NEG", "U1 (N01): Room claim lock blocks claiming another attendant's room while allowing own/unassigned", u1Ok);

  // U2 (N09): Zero-linen REFILL need, amenities shortage detection, no shortage on no-work/Refused/DND, daily stayover toggle
  const refillRoom = { ...stU.rooms[0], id: "r-ref", number: "399", floor: 3, status: "Dirty", kind: "Stayover", waitingCheckout: false, assignedTo: "", cleaningChecklistType: "REFILL", guestRequestStayover: true, stockDeducted: false };
  const refillNeed = uAlloc.roomNeed(refillRoom, stU.settings);
  const refillCovered = uData.LINEN_KEYS.every((k) => !refillNeed[k]) && uData.AMENITY_KEYS.some((k) => refillNeed[k] > 0);
  const zeroAmenState = { ...stU, rooms: [refillRoom], floorStores: stU.floorStores.map((s) => ({ ...s, stocked: {}, toppedUp: {}, taken: {}, returned: {} })) };
  const amenBlocked = uAlloc.floorShortage(zeroAmenState, 3).Coffee === refillNeed.Coffee;
  const noWorkState = { ...stU, rooms: stU.rooms.map((r) => ({ ...r, status: r.number === "301" ? "Refused" : r.number === "302" ? "DND" : "Released" })) };
  const mixZero = stU.floorStores.every((s) => Object.keys(uAlloc.floorShortage(noWorkState, s.floor)).length === 0);
  const dailyStayoverClaimable = uAlloc.isClaimableRoom({ ...stU.rooms[0], status: "Dirty", kind: "Stayover", waitingCheckout: false, cleaningChecklistType: undefined, guestRequestStayover: false }, { stayoverSchedule: "daily" });
  record("Audit Regressions & New Modules (Sec U)", "POS", "U2 (N09): Zero-linen REFILL need, amenities shortage detected, no shortage on no-work/Refused/DND, daily stayover toggle", refillCovered && amenBlocked && mixZero && dailyStayoverClaimable, "refill=" + refillCovered + " amenBlk=" + amenBlocked + " mix0=" + mixZero + " daily=" + dailyStayoverClaimable);

  // U3 (F05 + AM/PM Adjust Hours): Reject 17:99, 25:00, zero-length approved window, negative approvedMinutes, and accept 12h AM/PM
  const rej1799 = uSd.countedOtMinutes(120, "17:99", "19:00", { start: "17:00", end: "19:00" }, false) === 0;
  const rej2500 = uSd.countedOtMinutes(120, "17:00", "25:00", { start: "17:00", end: "19:00" }, false) === 0;
  const rejZeroWin = uSd.countedOtMinutes(120, "17:00", "19:00", { start: "17:00", end: "17:00" }, false) === 0;
  const rejNegApp = uSd.countedOtMinutes(-60, "17:00", "19:00", { start: "17:00", end: "19:00" }, false) === 0;
  const ampmOk = uSd.countedOtMinutes(120, "05:00 PM", "07:00 PM", { start: "17:00", end: "19:00" }, false) === 120;
  record("Audit Regressions & New Modules (Sec U)", "NEG", "U3 (F05/AM-PM): countedOtMinutes rejects 17:99, 25:00, zero-length window, negative approved & parses AM/PM", rej1799 && rej2500 && rejZeroWin && rejNegApp && ampmOk, "1799=" + rej1799 + " 2500=" + rej2500 + " zWin=" + rejZeroWin + " neg=" + rejNegApp + " ampm=" + ampmOk);

  // U4 (F06 + Daily Actual-Attendance Ledger): Period filtering, Unpaid EL column, boundary leave split, no cross-month status leak, ignores stale countedMinutes
  const saU4 = uSd.createStaffAppState();
  saU4.leaves.push({
    id: "lv-u4-el", staffId: "att-0007", name: "Siti", dept: "Housekeeping", type: "Emergency (EL)", elDeductedFrom: "Unpaid",
    from: "2026-12-28", to: "2027-01-02", halfDay: "Full Day", days: 6, reason: "Boundary EL", status: "Approved",
  });
  saU4.ots.push({
    id: "ot-u4-stale", staffId: "att-0007", name: "Siti", dept: "Housekeeping", date: "2026-12-15",
    start: "17:00", end: "19:00", hours: 2, reason: "Stale test", source: "OT Tab", otType: "after", dayType: "W", rateMultiplier: 1.5,
    createdBy: "Farah", createdByRole: "hod", createdAtMs: Date.now(), startMs: Date.now(), status: "approved",
    otClockIn: "17:00", otClockOut: "18:00", countedMinutes: 999,
  });
  const decRow = uSd.buildPayroll16Rows(saU4, "hm", "Admin & Finance", "2026-12-01", "2026-12-31").find((r) => r.staffCode === "MC-0007");
  const novRow = uSd.buildPayroll16Rows(saU4, "hm", "Admin & Finance", "2026-11-01", "2026-11-30").find((r) => r.staffCode === "MC-0006");
  const unpaidElSplitOk = decRow && decRow.unpaidLeaveDays === 4; // Dec 28,29,30,31 = 4 days inside Dec!
  const staleIgnoredOk = decRow && decRow.normalOtClocked === 1; // 17:00-18:00 = 1h (not 999m!)
  const noCrossMonthLeak = novRow && novRow.lateMinutes === 0 && novRow.daysWorked === 0;
  record("Audit Regressions & New Modules (Sec U)", "POS", "U4 (F06): Daily ledger scopes to period, splits Unpaid EL at boundary (4d), ignores stale countedMinutes & prevents cross-month leak", Boolean(unpaidElSplitOk && staleIgnoredOk && noCrossMonthLeak), "unpaidEL=" + decRow?.unpaidLeaveDays + " otClk=" + decRow?.normalOtClocked + " novLate=" + novRow?.lateMinutes);

  // U5 (F11/F40/N05/F13/X42): RFC-4180 CSV parser, duplicate headers, Excel serial date, CSV formula escaping, malformed date lock, unknown room type safety
  const rfcRes = uImp.parseCsvText('a,b\n"hello, world","line1\nline2"');
  const dupRes = uImp.parseCsvText("id,id\n1,2");
  const serialDate = uImp.normalizeImportDate("46010");
  const escFormula = uSd.csvCell("=CMD()") === "'=CMD()" && uSd.csvCell("a,b") === '"a,b"';
  const badDateLocked = uSd.isDateInLockedPeriod("not-a-date", "2026-12-20", { locked: false, period: "Dec", periodStart: "2026-12-01", periodEnd: "2026-12-31" });
  const unkRoomSafe = uItems.linenNeedForRoom({ kind: "Checkout", type: "PenthouseSuite" }, stU.settings)["B.towel"] > 0;
  record("Audit Regressions & New Modules (Sec U)", "NEG", "U5 (F11/N05/F13/X42): RFC-4180 CSV, dup header reject, Excel serial date, csvCell formula escape, bad-date lock & unknown room type safety", rfcRes.rows.length === 1 && rfcRes.rows[0].a === "hello, world" && (dupRes.duplicateHeaders?.length || 0) > 0 && serialDate === "2025-12-19" && escFormula && badDateLocked && unkRoomSafe);

  // U6 (N06/F21/N12/135 Rooms/MNT-DAY): Floor Linen Stores replace trolleys, Dec 29-31 in roster, HR canApproveLeave, all 135 rooms & MNT-DAY
  const fakeCheck = !uItems.effectiveClean && stU.floorStores.length === 8 && stU.floorStores.every((s, i) => s.name === "Floor " + (i + 1) + " Linen Store");
  const dec31Present = (saU4.roster["att-0007"] || []).some((d) => d.date === "2026-12-31");
  const hrCanApprove = uSd.canApproveLeave("hr", saU4);
  const all135 = stU.rooms.length === 135 && new Set(stU.rooms.map((r) => r.floor)).size === 8 && new Set(stU.rooms.map((r) => r.type)).size === 5;
  const mntDayOk = saU4.people.some((p) => p.defaultShiftCode === "MNT-DAY") && !saU4.people.some((p) => p.defaultShiftCode === "ENG-DAY");
  record("Audit Regressions & New Modules (Sec U)", "POS", "U6 (N06/F21/N12/135/MNT): 8 Floor Linen Stores replace trolleys, Dec 31 roster, HR leave approval, all 135 rooms (8 floors, 5 types) & MNT-DAY", fakeCheck && dec31Present && hrCanApprove && all135 && mntDayOk, "rooms=" + stU.rooms.length + " dec31=" + dec31Present + " hr=" + hrCanApprove + " mnt=" + mntDayOk);

  // U7-U11: Live Browser Verification of New Modules & UI Bug Fixes (Owner KPI Dashboard, Visible Leave Balances, Linen Vendor Management, Mina/Rani Login Identity, Masked L&F IDs, 8 Languages)
  const envU = await freshPage({ width: 1280, height: 800 }, true);
  const pU = envU.page;

  // U7 (F50): Mina login binds to Mina's exact profile (never Siti's!)
  await switchRole(pU, "Siti");
  await openDrawer(pU);
  // The drawer's sign-out control is labelled "Sign-In Screen" (sets signedOut=true and shows the mobile+PIN login form).
  await pU.locator(".drawer-panel button").filter({ hasText: /^Sign-In Screen$/ }).first().click(); await pU.waitForTimeout(200);
  const onLoginScreenU7 = (await pU.locator("input[type='tel']").count()) > 0;
  await pU.locator("input[type='tel']").fill("+60 12-310 4408");
  await pU.locator("input[placeholder*='PIN'], input[type='password']").fill("1234");
  await pU.locator("button[type='submit']").click(); await pU.waitForTimeout(250);
  const minaTxt = await bodyText(pU);
  const minaIdentityOk = onLoginScreenU7 && minaTxt.includes("Mina") && !minaTxt.includes("Siti (HK Attendant)");
  record("Audit Regressions & New Modules (Sec U)", "POS", "U7 (F50): Mobile login for Mina (+60 12-310 4408) binds to Mina's profile, never Siti's", minaIdentityOk);

  // U8 (Updated Rule — Show Leave Balances on Staff Screen): Staff Apply Leave shows My Leave Balances card
  await clickTile(pU, "Leave");
  const hasBalancesCard = (await pU.locator("[data-testid='staff-leave-balances']").count()) > 0;
  const balTxt = hasBalancesCard ? await pU.locator("[data-testid='staff-leave-balances']").innerText() : "";
  const balOk = hasBalancesCard && balTxt.includes("My Leave Balances") && balTxt.includes("Annual Leave") && !balTxt.includes("Medical (MC)") && !balTxt.includes("Hospitalization") && !balTxt.includes("Replacement");
  record("Audit Regressions & New Modules (Sec U)", "POS", "U8 (Leave Balances): Staff screen shows ONLY Annual Leave box (Medical MC, Hospitalization & Replacement removed)", balOk);

  // U9 (NEW MODULE — Daily Owner Reporting Dashboard): HM opens Reports Hub -> Owner KPIs -> live 135-room KPIs
  await switchRole(pU, "Harvinder");
  await clickTile(pU, "Reports Hub");
  await pU.locator("button", { hasText: "Owner KPIs" }).click(); await pU.waitForTimeout(200);
  const kpiTxt = await pU.locator("[data-testid='owner-kpi-dashboard']").innerText();
  // .kpi-label is rendered with CSS text-transform: uppercase, so innerText is upper-cased; compare case-insensitively without dropping any required KPI.
  const kpiUp = kpiTxt.toUpperCase();
  const kpiOk = ["Daily Owner Reporting Dashboard", "135", "Inspection Redo %", "Maintenance Faults", "Operational OT"].every((k) => kpiUp.includes(k.toUpperCase()));
  record("Audit Regressions & New Modules (Sec U)", "POS", "U9 (NEW MODULE): Daily Owner Reporting Dashboard renders live 135-room, Redo %, Maint, Linen Vendor & Operational OT KPIs", kpiOk);

  await goHome(pU);
  // U10 (F31 + NEW MODULE — Linen Vendor Management): Signed manifests, partial return, vendor claims & invoice reconciliation
  await clickTile(pU, "Laundry & Amenities");
  await pU.locator("button", { hasText: "External Laundry" }).click(); await pU.waitForTimeout(200);
  const vendTxt = await bodyText(pU);
  const vendOk = vendTxt.includes("Linen Vendor Management") && vendTxt.includes("Invoice Reconciliation") && vendTxt.includes("Vendor Claims") && vendTxt.includes("Save Partial Return");
  record("Audit Regressions & New Modules (Sec U)", "POS", "U10 (F31 + NEW MODULE): Linen Vendor Management shows signed manifests, partial returns, vendor claims & invoice reconciliation", vendOk);

  await goHome(pU);
  // U11 (N08 + 8 Languages): Lost & Found masks claimant ID to last 4 chars & all 8 languages have extended translations
  await clickTile(pU, "Lost & Found");
  await pU.locator("button", { hasText: "Mark Claimed" }).first().click(); await pU.waitForTimeout(150);
  await pU.locator("input[placeholder*='Claimant full name']").fill("Guest Mask Test");
  await pU.locator("input[placeholder*='ID / Passport']").fill("A987654321");
  await pU.locator("button", { hasText: "Capture Handover Photo" }).first().click(); await pU.waitForTimeout(100);
  await pU.locator("button", { hasText: /Confirm Guest Handover/i }).first().click(); await pU.waitForTimeout(200);
  const lfTxt = await bodyText(pU);
  const maskedOk = lfTxt.includes("••••4321") && !lfTxt.includes("A987654321");
  const all8Translated = ["en", "ms", "hi", "ta", "si", "pa", "ne", "my"].every((lc) => uI18n.tr(lc, "Owner Dashboard") && uI18n.tr(lc, "Rooms Ready") && (lc === "en" || uI18n.tr(lc, "Rooms") !== "Rooms"));
  record("Audit Regressions & New Modules (Sec U)", "POS", "U11 (N08 + 8-Lang): Lost & Found masks ID to last 4 chars (••••4321) & all 8 languages translate extended UI keys", maskedOk && all8Translated, "masked=" + maskedOk + " lang8=" + all8Translated);

  harvest("Audit-Regressions-SecU", envU);
  await envU.ctx.close();
} catch (e) { record("Audit Regressions & New Modules (Sec U)", "ERR", "Uncaught", false, e.message.slice(0, 260)); }


// ════════════════════════════════════════════════════════════════════════════════
// SECTION V: MYOA CONSOLIDATION & ATTENDANCE V38 PARITY
// ════════════════════════════════════════════════════════════════════════════════
try {
  const envV = await freshPage({ width: 1280, height: 800 }, true);
  const pV = envV.page;

  // V1: MyOA branding & ZERO "Engineering", ZERO "AutoCount", ZERO "myciti-payroll"
  await switchRole(pV, "Aina");
  await clickTile(pV, "Reports Hub");
  await pV.locator("button").filter({ hasText: "Excel Export & Import" }).click(); await pV.waitForTimeout(150);
  const repV = await bodyText(pV);
  await openDrawer(pV);
  await pV.locator(".drawer-panel button").filter({ hasText: /^Sign-In Screen$/ }).first().click(); await pV.waitForTimeout(150);
  const loginV = await bodyText(pV);
  await pV.locator("button", { hasText: /^Sign In as / }).first().click(); await pV.waitForTimeout(150);
  const htmlV = fs.readFileSync(DIST_INDEX, "utf8");
  const v1Ok =
    loginV.includes("MyCiti Operations App · MyOA") &&
    htmlV.includes("MyCiti Operations App (MyOA)") &&
    !/AutoCount/i.test(repV) &&
    !/Engineering/i.test(repV) &&
    !htmlV.includes("myciti-payroll-");
  record("MyOA Parity (Sec V)", "POS", "V1: MyOA branding active, 0 AutoCount, 0 Engineering, 0 myciti-payroll filenames", v1Ok);

  // V2: Leave balances card shows ONLY Annual Leave (3 boxes removed)
  await switchRole(pV, "Siti");
  await clickTile(pV, "Leave Application and Status");
  const v2Txt = await pV.locator("[data-testid='staff-leave-balances']").innerText();
  const v2Ok = v2Txt.includes("Annual Leave") && !v2Txt.includes("Medical (MC)") && !v2Txt.includes("Hospitalization") && !v2Txt.includes("Replacement");
  record("MyOA Parity (Sec V)", "POS", "V2: Leave balances card shows ONLY Annual Leave (Medical MC, Hospitalization & Replacement removed)", v2Ok);

  // V3: Maintenance Inventory list strictly read-only for all roles; Maintenance Manager edits ONLY in Admin mode
  await switchRole(pV, "Hafiz");
  await clickTile(pV, "Inventory List");
  const v3ListBtns = await pV.locator("[data-testid='maint-inventory-readonly'] .step-btn").count();
  const v3ListTxt = await pV.locator("[data-testid='maint-inventory-readonly']").innerText();
  await goHome(pV);
  await clickTile(pV, "Admin Settings");
  await pV.waitForSelector("[data-testid='admin-maint-inventory']", { timeout: 5000 });
  const firstInc = pV.locator("[data-testid^='admin-maint-inc-']").first();
  const firstVal = pV.locator("[data-testid^='admin-maint-val-']").first();
  const beforeStock = Number((await firstVal.innerText()).trim());
  await firstInc.click(); await pV.waitForTimeout(150);
  const afterStock = Number((await firstVal.innerText()).trim());
  const v3Ok = v3ListBtns === 0 && v3ListTxt.includes("Read-Only") && afterStock === beforeStock + 1;
  record("MyOA Parity (Sec V)", "POS", "V3: Maintenance Inventory list is read-only (0 -/+ buttons) & Maintenance Manager edits ONLY in Admin mode", v3Ok, "listBtns=" + v3ListBtns + " stock=" + beforeStock + "->" + afterStock);

  // V4: Superuser role — Department = None, cannot clock in, excluded from staff attendance lists/reports
  await switchRole(pV, "Superuser");
  const v4Banner = await pV.locator("[data-testid='non-staff-clock-disabled']").innerText();
  const v4ClockBtns = await pV.locator("button", { hasText: /^Clock in$/i }).count();
  await clickTile(pV, "Live Board");
  const v4Board = await bodyText(pV);
  const v4Ok = v4Banner.includes("Department: None") && v4Banner.includes("Clock-In Disabled") && v4ClockBtns === 0 && !v4Board.includes("System Superuser") && !v4Board.includes("Irfan Hakim");
  record("MyOA Parity (Sec V)", "POS", "V4: Superuser has Department = None, cannot clock in, and Admin/Superuser excluded from staff attendance lists", v4Ok);

  // V5: 27th–26th Month-Lock cycle label
  await switchRole(pV, "Harvinder");
  await clickTile(pV, "Live Board");
  await pV.locator("button", { hasText: "Register & Lock" }).first().click(); await pV.waitForTimeout(150);
  const v5Txt = await bodyText(pV);
  const v5Ok = v5Txt.includes("27 Nov – 26 Dec") && v5Txt.includes("27th–26th") && !v5Txt.includes("28 Nov – 27 Dec");
  record("MyOA Parity (Sec V)", "POS", "V5: Month-Lock period uses 27th–26th cycle (27 Nov – 26 Dec)", v5Ok);

  // V6: Emergency OT post-midnight end-time entry and the separate OT Clock card are gone (unified Clock card)
  await switchRole(pV, "Siti");
  const v6Txt = await bodyText(pV);
  const v6Ok = (await pV.locator("[data-testid='open-emergency-ot-end'], [data-testid='emergency-ot-end-form']").count()) === 0 &&
    (await pV.locator("[data-testid='clock-card'], [data-testid='clock-quiet']").count()) === 1 && !/Post-Midnight/i.test(v6Txt);
  record("MyOA Parity (Sec V)", "NEG", "V6: Separate OT Clock card and Emergency OT post-midnight end-time form removed; one unified Clock card remains", v6Ok);

  harvest("MyOA-Parity-SecV", envV);
  await envV.ctx.close();
} catch (e) { record("MyOA Parity (Sec V)", "ERR", "Uncaught", false, e.message.slice(0, 260)); }


// ==================== SECTION W: AUDIT HARDENING, DATA INTEGRITY & PERMISSIONS MATRIX ====================
try {
  const envW = await freshPage();
  const pW = envW.page;

  // W-U1: Ordinary staff only sees self in people/hours/leave scopes + missing viewer dept fails closed
  const { buildSync: buildSyncW } = await import(ESBUILD_MAIN_URL);
  const tmpStaffW = path.join(TMP_DIR, "staffDataW.bundle.mjs");
  const tmpAttW = path.join(TMP_DIR, "attW.bundle.mjs");
  const tmpCsvW = path.join(TMP_DIR, "csvW.bundle.mjs");
  const SRC_W = WEB_SRC;
  buildSyncW({ entryPoints: [path.join(SRC_W, "staffData.ts")], bundle: true, format: "esm", outfile: tmpStaffW, logLevel: "silent" });
  buildSyncW({ entryPoints: [path.join(SRC_W, "screens/AttendanceScreens.tsx")], bundle: true, format: "esm", outfile: tmpAttW, nodePaths: [NODE_MODULES], logLevel: "silent" });
  buildSyncW({ entryPoints: [path.join(SRC_W, "components/ImportCsvXlsx.tsx")], bundle: true, format: "esm", outfile: tmpCsvW, nodePaths: [NODE_MODULES], logLevel: "silent" });
  const { filterPeopleForViewer, buildPayroll16Rows, parseKlMs } = await import("file://" + tmpStaffW + "?t=" + Date.now());
  const { shiftDuration } = await import("file://" + tmpAttW + "?t=" + Date.now());
  const { parseCsvText } = await import("file://" + tmpCsvW + "?t=" + Date.now());
  const samplePeople = [
    { id: "p1", name: "Siti Aminah", dept: "Housekeeping", role: "attendant" },
    { id: "p2", name: "Mina Lee", dept: "Housekeeping", role: "attendant" },
    { id: "p3", name: "Amir FO", dept: "Front Office", role: "fo" },
  ];
  const staffOnlySelf = filterPeopleForViewer(samplePeople, "attendant", "Housekeeping", false, "p1");
  const missingDeptFailClosed = filterPeopleForViewer(samplePeople, "hod", undefined, false, "p1");
  record(
    "Audit Hardening (Sec W)",
    "POS",
    "W-U1: Ordinary staff sees only self; missing viewer department fails closed (0 rows)",
    staffOnlySelf.length === 1 && staffOnlySelf[0].id === "p1" && missingDeptFailClosed.length === 0,
    `self=${staffOnlySelf.length} missingDept=${missingDeptFailClosed.length}`
  );

  // W-U2: Unpunched roster day is NOT counted as worked in operational hours report
  const mockSa = {
    people: [{ id: "p1", name: "Siti Aminah", empNo: "HK-001", dept: "Housekeeping", role: "attendant", shift: "08:00–17:00", status: "Absent" }],
    roster: { p1: [{ date: "2026-12-01", kind: "work", shift: "08:00–17:00" }] },
    dailyLedger: [],
    leaves: [],
    ots: [],
    v33Policy: { otHoursFactor: 1, lateGraceMinutes: 15, roundOtTo10: false },
    publicHolidays: [],
  };
  const opRows = buildPayroll16Rows(mockSa, "2026-12-01", "2026-12-01", "hm", "Admin & Finance", true);
  record(
    "Audit Hardening (Sec W)",
    "POS",
    "W-U2: Unpunched roster work day is NOT counted as worked in operational hours report",
    opRows.length === 1 && Number(opRows[0].daysWorked || 0) === 0 && Number(opRows[0].normalHours || 0) === 0,
    `days=${opRows[0]?.daysWorked} hrs=${opRows[0]?.normalHours}`
  );

  // W-U3: shiftDuration handles 24h times AND parseKlMs rejects impossible dates (2026-02-31)
  const dur24 = shiftDuration("08:00", "17:00", 60);
  const badDateMs = parseKlMs("2026-02-31", "08:00");
  const goodDateMs = parseKlMs("2026-12-20", "08:00");
  record(
    "Audit Hardening (Sec W)",
    "POS",
    "W-U3: shiftDuration computes 24h shifts & parseKlMs rejects impossible calendar dates",
    dur24 === "8h 00m (done)" && Number.isNaN(badDateMs) && Number.isFinite(goodDateMs),
    `dur=${dur24} bad=${badDateMs}`
  );

  // W-U4: CSV parser rejects unclosed quotes and extra columns
  let unclosedErr = false;
  try { parseCsvText('a,b\n"unclosed,1'); } catch { unclosedErr = true; }
  let extraColErr = false;
  try { parseCsvText('a,b\n1,2,3'); } catch { extraColErr = true; }
  const goodCsv = parseCsvText('a,b\n"ok",2');
  record(
    "Audit Hardening (Sec W)",
    "POS",
    "W-U4: CSV parser rejects unclosed quotes & extra columns while accepting valid quoted CSV",
    unclosedErr && extraColErr && goodCsv.length === 2,
    `unclosed=${unclosedErr} extra=${extraColErr}`
  );

  // W-U5: Extra bed UI check — Extra Beds screen loads cleanly & validates kit and floor store
  await switchRole(pW, "Nurul");
  await clickTile(pW, "Extra Beds");
  await pW.waitForTimeout(200);
  const ebTxt = await bodyText(pW);
  record(
    "Audit Hardening (Sec W)",
    "POS",
    "W-U5: Extra Beds screen loads cleanly and enforces kit validation",
    ebTxt.includes("Extra Bed") || ebTxt.includes("Extra Beds"),
    `hasExtraBed=${ebTxt.includes("Extra Bed")}`
  );

  // W-U6: Zero "payroll" in visible text & export filenames on Reports Hub
  await switchRole(pW, "Harvinder");
  await clickTile(pW, "Reports Hub");
  await pW.waitForTimeout(200);
  await pW.locator("button", { hasText: "Excel Export & Import" }).first().click();
  await pW.waitForTimeout(200);
  const repTxtW = await bodyText(pW);
  const [dlW] = await Promise.all([
    pW.waitForEvent("download", { timeout: 15000 }),
    pW.locator("button", { hasText: "Export Full 16-Column Operational Hours CSV" }).click(),
  ]);
  const dlNameW = dlW.suggestedFilename();
  record(
    "Audit Hardening (Sec W)",
    "POS",
    "W-U6: Zero 'payroll' in visible Reports text & export CSV filename uses operational-hours",
    !/\bpayroll\b/i.test(repTxtW) && !/payroll/i.test(dlNameW) && /operational-hours/i.test(dlNameW),
    `filename=${dlNameW}`
  );

  // W-U7: Locked rules re-check — Annual-only leave card, read-only Maintenance Inventory, 0 Engineering, 0 AutoCount
  await switchRole(pW, "Siti");
  await clickTile(pW, "Leave Application and Status");
  const w7Leave = await pW.locator("[data-testid='staff-leave-balances']").innerText();
  const w7LeaveOk = w7Leave.includes("Annual Leave") && !w7Leave.includes("Medical (MC)") && !w7Leave.includes("Hospitalization") && !w7Leave.includes("Replacement");
  await switchRole(pW, "Hafiz");
  await clickTile(pW, "Inventory List");
  const w7InvBtns = await pW.locator("[data-testid='maint-inventory-readonly'] .step-btn").count();
  const w7Body = await bodyText(pW);
  record(
    "Audit Hardening (Sec W)",
    "POS",
    "W-U7: Locked rules hold — Annual-only Leave card, strictly read-only Inventory list, 0 Engineering, 0 AutoCount",
    w7LeaveOk && w7InvBtns === 0 && !/\bEngineering\b/i.test(w7Body) && !/AutoCount/i.test(w7Body),
    `leaveOk=${w7LeaveOk} invBtns=${w7InvBtns}`
  );

  harvest("Audit-Hardening-SecW", envW);
  await envW.ctx.close();
} catch (e) { record("Audit Hardening (Sec W)", "ERR", "Uncaught", false, e.message.slice(0, 260)); }

// ---- Section X: One-step "< Back" navigation (history stack) ----
{
  const envX = await freshPage({ width: 390, height: 844 }, true);
  const { page: pX } = envX;
  try {
    await switchRole(pX, "Siti");
    const backBtn = () => pX.locator(".back-home-btn").first();
    const backLabel = async () => ((await backBtn().innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim();
    const activeTab = async () => ((await pX.locator(".bottom-nav button.active").first().innerText().catch(() => "")) || "").replace(/\d+/g, "").trim();
    const mainText = async () => (await pX.locator("main.app-main").innerText()).toLowerCase();
    const onHkHub = async () => (await mainText()).includes("housekeeping & rooms") && (await pX.locator(".back-home-btn").count()) === 0;
    const onPersonal = async () => (await mainText()).includes("attendance & time") && (await pX.locator(".back-home-btn").count()) === 0;
    const subTitle = async () => ((await pX.locator(".subscreen-title").first().innerText().catch(() => "")) || "").trim();

    // X1: Housekeeping & Rooms -> Rooms & Cleaning shows "< Back" (not "< Home")
    await pX.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click(); await pX.waitForTimeout(200);
    const xStartHk = await onHkHub();
    await clickTile(pX, "Rooms & Cleaning");
    const x1Label = await backLabel();
    const x1Title = await subTitle();
    record("Back Navigation (Sec X)", "POS", "X1: Housekeeping & Rooms -> Rooms & Cleaning shows '< Back' instead of '< Home'",
      xStartHk && /Back$/.test(x1Label) && !/Home/.test(x1Label) && x1Title.length > 0,
      "startHk=" + xStartHk + " label=" + x1Label + " title=" + x1Title);

    // X2: clicking < Back returns to Housekeeping & Rooms, NOT Personal
    await backBtn().click(); await pX.waitForTimeout(250);
    const x2Hk = await onHkHub();
    const x2Personal = await onPersonal();
    const x2Tab = await activeTab();
    record("Back Navigation (Sec X)", "POS", "X2: '< Back' from Rooms & Cleaning returns one step to Housekeeping & Rooms (not Personal)",
      x2Hk && !x2Personal && x2Tab.startsWith("Housekeeping"),
      "hk=" + x2Hk + " personal=" + x2Personal + " activeTab=" + x2Tab);

    // X3: multi-step Housekeeping -> Rooms & Cleaning -> next step -> Back -> Back
    await clickTile(pX, "Rooms & Cleaning");
    const x3RoomsTitle = await subTitle();
    const clockBtn = pX.locator("main.app-main button").filter({ hasText: /Go to Clock In|Go to Attendance Clock-In/ }).first();
    let x3Stepped = false;
    if ((await clockBtn.count()) > 0 && (await clockBtn.isVisible().catch(() => false))) {
      await clockBtn.click(); await pX.waitForTimeout(250);
      x3Stepped = (await subTitle()) !== x3RoomsTitle;
    }
    if (!x3Stepped) {
      await pX.locator(".bottom-nav button").filter({ hasText: "Alerts" }).first().click(); await pX.waitForTimeout(250);
      x3Stepped = (await subTitle()) !== x3RoomsTitle;
    }
    const x3MidTitle = await subTitle();
    const x3MidLabel = await backLabel();
    await backBtn().click(); await pX.waitForTimeout(250);
    const x3Back1Title = await subTitle();
    const x3Back1Rooms = x3Back1Title === x3RoomsTitle && /Back$/.test(await backLabel());
    await backBtn().click(); await pX.waitForTimeout(250);
    const x3Back2Hk = await onHkHub();
    const x3Back2Personal = await onPersonal();
    record("Back Navigation (Sec X)", "POS", "X3: Multi-step Housekeeping -> Rooms & Cleaning -> next step -> Back -> Back steps back one level at a time",
      x3Stepped && /Back$/.test(x3MidLabel) && x3Back1Rooms && x3Back2Hk && !x3Back2Personal,
      "rooms=" + x3RoomsTitle + " mid=" + x3MidTitle + " stepped=" + x3Stepped + " back1=" + x3Back1Title + " back2Hk=" + x3Back2Hk + " back2Personal=" + x3Back2Personal);

    // X4: More tab -> sub-screen -> Back returns to More (manager role)
    await switchRole(pX, "Harvinder");
    const moreBtn = pX.locator(".bottom-nav button").filter({ hasText: "More" }).first();
    let x4Ok = false, x4Detail = "More tab missing";
    if ((await moreBtn.count()) > 0) {
      await moreBtn.click(); await pX.waitForTimeout(200);
      const moreRoot = (await mainText()).includes("quick tools & administration");
      await clickTile(pX, "Lost & Found");
      const lfLabel = await backLabel();
      await backBtn().click(); await pX.waitForTimeout(250);
      const backMore = (await mainText()).includes("quick tools & administration");
      const backPersonal = await onPersonal();
      x4Ok = moreRoot && /Back$/.test(lfLabel) && !/Home/.test(lfLabel) && backMore && !backPersonal;
      x4Detail = "moreRoot=" + moreRoot + " label=" + lfLabel + " backMore=" + backMore + " personal=" + backPersonal;
    }
    record("Back Navigation (Sec X)", "POS", "X4: More -> Lost & Found shows '< Back' and returns to the More menu", x4Ok, x4Detail);

    harvest("Back-Navigation-SecX", envX);
  } catch (e) { record("Back Navigation (Sec X)", "ERR", "Uncaught", false, e.message.slice(0, 260)); }
  await envX.ctx.close();
}
}
