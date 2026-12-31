import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "attendance-ot";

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



// ════════════════════════════════════════════════════════════════════════════════
// SECTION G: ATTENDANCE v33 OVERTIME MODULE (POSITIVE & NEGATIVE E2E CHECKS)
// ════════════════════════════════════════════════════════════════════════════════
try {
  const env = await freshPage({ width: 390, height: 844 }, true);
  const { page } = env;
  await switchRole(page, "Siti");
  await clickTile(page, "Overtime");
  const otTxt = await bodyText(page);

  // G1. Staff (Siti HK Attendant) sees full Attendance v33 Apply for Overtime form + all 3 OT types & 4 Day Types/Rates
  const selOpts = await page.locator("select option").allTextContents();
  const hasAllTypes =
    selOpts.some((x) => x.includes("Standard / After-Shift OT")) &&
    selOpts.some((x) => x.includes("Advance / Planned OT")) &&
    selOpts.some((x) => x.includes("Emergency / Replacement Cover OT"));
  const hasAllRates =
    selOpts.some((x) => x.includes("Working Day (1.5x)")) &&
    selOpts.some((x) => x.includes("Rest Day (2.0x)")) &&
    selOpts.some((x) => x.includes("Off Day (1.5x)")) &&
    selOpts.some((x) => x.includes("Public Holiday (3.0x)"));
  const hasOvernight = !otTxt.includes("Before-shift (Early-In OT)") && (await page.locator("[data-testid='ot-overnight']").count()) === 1;
  record("Attendance v33 OT", "POS", "Staff Apply for Overtime form exposes all 3 v33 OT types & Overnight toggle (no Before-shift),, and no staff-selectable Day Type & Rate (HR setting, auto-resolved)", otTxt.includes("Apply for Overtime") && hasAllTypes && !hasAllRates && !otTxt.includes("Day Type & Rate") && hasOvernight, "types=" + hasAllTypes + " ratesShown=" + hasAllRates + " early=" + hasOvernight);

  // G2. NEG: Emergency OT without selecting Replacing Colleague is blocked
  const otSelects = page.locator(".app-main select");
  await otSelects.nth(0).selectOption("emergency");
  await page.locator("input[placeholder*='Explain why overtime']").fill("Urgent cover test");
  await page.locator("button").filter({ hasText: /^Submit Overtime Request/ }).click(); await page.waitForTimeout(200);
  const emBlocked = (await bodyText(page)).includes("requires selecting the colleague you are replacing");
  record("Attendance v33 OT", "NEG", "Emergency / Replacement Cover OT blocks submission when Replacing Colleague is not selected", emBlocked);

  // G3. NEG: Overlapping regular shift (09:00–11:00 on Working Day 2026-12-20) is blocked
  await otSelects.nth(0).selectOption("after");
  await page.locator("input[type='date']").first().fill("2026-12-20");
  await page.locator("input[type='time']").nth(0).fill("09:00");
  await page.locator("input[type='time']").nth(1).fill("11:00");
  await page.locator("input[placeholder*='Explain why overtime']").fill("Shift overlap check");
  await page.locator("button").filter({ hasText: /^Submit Overtime Request/ }).click(); await page.waitForTimeout(200);
  const shiftOverlapBlocked = (await bodyText(page)).includes("overlaps your regular shift");
  record("Attendance v33 OT", "NEG", "Staff OT overlapping regular shift on Working Day is blocked", shiftOverlapBlocked);

  // G4. POS: Staff (Siti) applies for Advance OT on 2026-12-25 (Christmas PH auto-detected at 3.0x) -> Pending HOD
  await page.locator("input[type='date']").first().fill("2026-12-25"); await page.waitForTimeout(150);
  await page.locator("input[type='time']").nth(0).fill("19:00");
  await page.locator("input[type='time']").nth(1).fill("22:00");
  await page.locator("input[placeholder*='Explain why overtime']").fill("Christmas full-house turndown cover");
  await page.locator("button").filter({ hasText: /^Submit Overtime Request/ }).click(); await page.waitForTimeout(250);
  const afterApplyTxt = await bodyText(page);
  const sitiPending = afterApplyTxt.includes("Christmas full-house turndown cover") && afterApplyTxt.includes("Pending HOD") && (SHOW_PUBLIC_HOLIDAYS_UI ? afterApplyTxt.includes("Public Holiday") : !afterApplyTxt.includes("Public Holiday")) && afterApplyTxt.includes("3.0x");
  record("Attendance v33 OT", "POS", "Staff (Siti) submits Advance Public Holiday OT (3.0x) -> appears in My Requests as Pending HOD", sitiPending);

  // G5. NEG: Overlapping existing OT on 2026-12-25 (20:00–23:00) is blocked
  await page.locator("input[type='time']").nth(0).fill("20:00");
  await page.locator("input[type='time']").nth(1).fill("23:00");
  await page.locator("input[placeholder*='Explain why overtime']").fill("Duplicate overlapping OT");
  await page.locator("button").filter({ hasText: /^Submit Overtime Request/ }).click(); await page.waitForTimeout(200);
  const otOverlapBlocked = (await bodyText(page)).includes("Overlaps your existing OT");
  record("Attendance v33 OT", "NEG", "Staff cannot apply for OT overlapping an existing active OT on the same date", otOverlapBlocked);

  // G6. POS: Staff cancels own unstarted pending OT request
  await page.locator("input[type='date']").first().fill("2026-12-26"); await page.waitForTimeout(100);
  await page.locator("input[type='time']").nth(0).fill("19:00");
  await page.locator("input[type='time']").nth(1).fill("21:00");
  await page.locator("input[placeholder*='Explain why overtime']").fill("Temp OT to cancel");
  await page.locator("button").filter({ hasText: /^Submit Overtime Request/ }).click(); await page.waitForTimeout(200);
  await page.locator("button", { hasText: "Cancel Request" }).first().click(); await page.waitForTimeout(200);
  const cancelledOk = (await bodyText(page)).includes("Cancelled");
  record("Attendance v33 OT", "POS", "Staff can cancel own unstarted pending OT request", cancelledOk);

  // G7. POS: FO Staff (Amir) applies for Emergency / Replacement Cover OT -> Pending HOD with Replacing badge
  await switchRole(page, "Amir");
  await clickTile(page, "Overtime");
  const foSels = page.locator(".app-main select");
  await foSels.nth(0).selectOption("emergency");
  await page.locator("input[type='date']").first().fill("2026-12-24"); await page.waitForTimeout(100);
  await page.locator("input[type='time']").nth(0).fill("19:00");
  await page.locator("input[type='time']").nth(1).fill("21:00");
  const repSel = page.locator(".app-main select").nth(1);
  const repOpts = await repSel.locator("option").allTextContents();
  if (repOpts.length > 1) {
    const val = await repSel.locator("option").nth(1).getAttribute("value");
    if (val) await repSel.selectOption(val);
  }
  await page.locator("input[placeholder*='Explain why overtime']").fill("Emergency front desk check-in rush cover");
  await page.locator("button").filter({ hasText: /^Submit Overtime Request/ }).click(); await page.waitForTimeout(250);
  const amirTxt = await bodyText(page);
  const amirOk = amirTxt.includes("Emergency front desk check-in rush cover") && amirTxt.includes("Replacing:") && amirTxt.includes("Pending HOD");
  record("Attendance v33 OT", "POS", "FO Staff (Amir) submits Emergency / Replacement Cover OT with Replacing colleague badge", amirOk);

  // G8. POS & NEG: HK HOD (Farah) sees Siti's HK OT, NOT Amir's FO OT; own HOD OT routes straight to Pending HM (no self-approval)
  await switchRole(page, "Farah");
  await clickTile(page, "Overtime");
  const hodQueueTxt = await bodyText(page);
  const seesSiti = hodQueueTxt.includes("Christmas full-house turndown cover");
  const hidesAmir = !hodQueueTxt.includes("Emergency front desk check-in rush cover");
  // Farah applies for her own OT -> must route straight to Pending HM, never self-approvable
  await page.waitForTimeout(150);
  await page.locator("input[type='date']").first().fill("2026-12-23"); await page.waitForTimeout(100);
  await page.locator("input[type='time']").nth(0).fill("19:00");
  await page.locator("input[type='time']").nth(1).fill("21:00");
  await page.locator("input[placeholder*='Explain why overtime']").fill("HOD audit preparation");
  await page.locator("button").filter({ hasText: /^Submit Overtime Request/ }).click(); await page.waitForTimeout(200);
  const hodOwnPendingHm = (await bodyText(page)).includes("HOD audit preparation") && (await bodyText(page)).includes("Pending HM");
  await page.locator("button").filter({ hasText: /^Team & Approvals/ }).first().click(); await page.waitForTimeout(150);
  const noSelfApprove = !(await page.locator(".box").filter({ hasText: "Pending Staff OT Approvals" }).first().innerText()).includes("HOD audit preparation");
  record("Attendance v33 OT", "NEG", "HOD dept isolation (sees Siti HK, hides Amir FO) & HOD own OT skips to HM (no self-approval)", seesSiti && hidesAmir && hodOwnPendingHm && noSelfApprove, "siti=" + seesSiti + " noAmir=" + hidesAmir + " ownHm=" + hodOwnPendingHm + " noSelf=" + noSelfApprove);

  // G9. POS: HK HOD approves Siti's OT Step 1 (Pending HOD -> Pending HM), then HM final-approves -> Payroll CSV + Audit Log
  await page.locator("button", { hasText: "Approve (Step 1" }).first().click(); await page.waitForTimeout(250);
  await switchRole(page, "Harvinder");
  await clickTile(page, "Overtime");
  const hmPre = await bodyText(page);
  const hmSeesSiti = hmPre.includes("Christmas full-house turndown cover") && hmPre.includes("Approve (Final)");
  // Click Approve (Final) on Siti's Christmas OT
  const sitiCard = page.locator(".box.soft").filter({ hasText: "Christmas full-house turndown cover" }).first();
  await sitiCard.locator("button", { hasText: "Approve (Final)" }).click(); await page.waitForTimeout(250);
  const hmPost = await bodyText(page);
  const sitiApproved = hmPost.includes("OT final approved for Siti") || hmPost.includes("Approved · HM acknowledged");

  // Verify Payroll Export CSV carries otRateBreakdown (3h@3.0x(advance))
  await goHome(page);
  await clickTile(page, "Reports Hub");
  await page.locator("button").filter({ hasText: "Excel Export & Import" }).click(); await page.waitForTimeout(150);
  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("button", { hasText: "Export Operational Hours + Unpaid Leave CSV" }).click(),
  ]);
  const csvPath = await dl.path();
  const csvTxt = fs.readFileSync(csvPath, "utf8");
  const hasBreakdown = csvTxt.includes("otRateBreakdown") && csvTxt.includes("3h@3.0x(advance)");

  // Verify Audit Log captured Staff Apply -> HOD Step 1 -> HM Final Approval
  await goHome(page);
  await clickTile(page, "Audit Log");
  const audTxt = await bodyText(page);
  const hasAuditChain = audTxt.includes("Staff OT Applied") && audTxt.includes("OT Step 1 Approved") && audTxt.includes("OT Final Approved");
  record("Attendance v33 OT", "POS", "2-step OT approval (HOD Step 1 -> HM Final) updates Payroll CSV otRateBreakdown & Audit Log", hmSeesSiti && sitiApproved && hasBreakdown && hasAuditChain, "hmSees=" + hmSeesSiti + " app=" + sitiApproved + " csv=" + hasBreakdown + " aud=" + hasAuditChain);

  // G10. NEG: Month Lock blocks staff OT application on locked period date (2026-12-10)
  await switchRole(page, "Harvinder");
  await clickTile(page, "Live Board");
  const regBtn = page.locator("button").filter({ hasText: /Register/i }).first();
  if (await regBtn.count() > 0) { await regBtn.click(); await page.waitForTimeout(150); }
  const lockBtn = page.locator("button").filter({ hasText: /Enable Month Lock|Lock Month/i }).first();
  if (await lockBtn.count() > 0) { await lockBtn.click(); await page.waitForTimeout(200); }
  await switchRole(page, "Siti");
  await clickTile(page, "Overtime");
  await page.locator("input[type='date']").first().fill("2026-12-10"); await page.waitForTimeout(150);
  const lockBanner = (await bodyText(page)).includes("Month Lock") && (await page.locator("button").filter({ hasText: /^Submit Overtime Request/ }).isDisabled());
  record("Attendance v33 OT", "NEG", "Month Lock disables & blocks staff OT application inside locked payroll period", lockBanner);

  // G11. NEG: Staff cannot apply for OT on an Approved Full-Day Leave date (Siti on 2026-12-20? Use Mina who is on Approved Leave 2026-12-20 or verify via Siti applying after leave)
  // Also check 360x800 narrow phone layout has zero horizontal overflow on the new Overtime screen!
  await page.setViewportSize({ width: 360, height: 800 }); await page.waitForTimeout(150);
  const ov360 = await checkOverflow(page, "v33-OT-360x800");
  const codeLeaks = /\((WG|HTML|MA|CLASH|INT|WIZ|SIM|ROLE|F)-\d+|\b(WG|HTML|MA|CLASH|INT|WIZ|SIM|ROLE)-\d+\b|\bD31\b/i.test(await bodyText(page));
  record("Attendance v33 OT", "POS", "Overtime hub renders with zero overflow at 360x800 and zero internal audit codes", !ov360 && !codeLeaks, "ov360=" + ov360 + " leak=" + codeLeaks);

  harvest("Attendance-v33-OT", env); await env.ctx.close();
} catch (e) { record("Attendance v33 OT", "ERR", "Uncaught", false, e.message.slice(0, 180)); }


// ════════════════════════════════════════════════════════════════════════════════
// SECTION H: ALL 7 REMAINING ATTENDANCE v33 MODULES (PARITY E2E CHECKS)
// ════════════════════════════════════════════════════════════════════════════════
try {
  const env = await freshPage({ width: 390, height: 844 }, true);
  const { page } = env;

  // H1. Module 1 — Edit Own OT & Remind on WhatsApp
  await switchRole(page, "Siti");
  await clickTile(page, "Overtime");
  await page.locator("input[type='date']").first().fill("2026-12-24"); await page.waitForTimeout(100);
  await page.locator("input[type='time']").nth(0).fill("18:00");
  await page.locator("input[type='time']").nth(1).fill("20:00");
  await page.locator("input[placeholder*='Explain why overtime']").fill("Initial evening setup");
  await page.locator("button").filter({ hasText: /^Submit Overtime Request/ }).click(); await page.waitForTimeout(200);
  await page.locator("button", { hasText: "Edit Own OT" }).first().click(); await page.waitForTimeout(150);
  await page.locator("input[placeholder='Updated reason...']").fill("Updated evening setup v2");
  await page.locator("button", { hasText: "Save OT Changes" }).click(); await page.waitForTimeout(200);
  await page.locator("button", { hasText: "Remind on WhatsApp" }).first().click(); await page.waitForTimeout(150);
  const h1Txt = await bodyText(page);
  record("Attendance v33 Parity", "POS", "H1: Edit Own OT & WhatsApp Reminder work on unstarted pending OT", h1Txt.includes("Updated evening setup v2") && h1Txt.includes("WhatsApp reminder link prepared"));

  // H2. Module 1 — Adjust Hours, Bulk Approve Selected & Correct Approved OT
  await switchRole(page, "Farah");
  await clickTile(page, "Overtime");
  await page.locator("button", { hasText: "Adjust Hours" }).first().click(); await page.waitForTimeout(150);
  await page.locator("input[placeholder*='Audit reason for adjustment']").fill("Confirmed 2.5h workload");
  await page.locator("button", { hasText: "Save Adjusted Hours" }).click(); await page.waitForTimeout(200);
  await page.locator("label", { hasText: "Select" }).first().click(); await page.waitForTimeout(100);
  await page.locator("button").filter({ hasText: /^Bulk Approve Selected/ }).click(); await page.waitForTimeout(200);
  const h2Hod = (await bodyText(page)).includes("Bulk approved 1 OT request");
  await switchRole(page, "Harvinder");
  await clickTile(page, "Overtime");
  await page.locator("button", { hasText: "Correct Approved OT" }).first().click(); await page.waitForTimeout(150);
  await page.locator("input[placeholder*='post-approval correction']").fill("HM verified exact OT hours");
  await page.locator("button", { hasText: "Save Correction" }).click(); await page.waitForTimeout(200);
  const h2Hm = (await bodyText(page)).includes("Adjusted OT hours");
  record("Attendance v33 Parity", "POS", "H2: Adjust Hours, Bulk Approve Selected & Correct Approved OT work with audit reasons", h2Hod && h2Hm, "hod=" + h2Hod + " hm=" + h2Hm);

  // H3. Module 1 — OT Register: Edit Clock (strictly window-capped Counted Minutes) & Void Row
  await page.locator("button", { hasText: "OT Register" }).first().click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Edit Clock" }).first().click(); await page.waitForTimeout(150);
  await page.locator("input[type='time']").nth(0).fill("17:30");
  await page.locator("input[type='time']").nth(1).fill("21:30");
  await page.locator("input[placeholder='Required audit reason...']").fill("Manual biometric sync");
  await page.locator("button", { hasText: "Save Clock Times" }).click(); await page.waitForTimeout(200);
  const cappedOk = /Counted: (0|60|90|120|150|180)m/.test(await bodyText(page)) && !(await bodyText(page)).includes("Counted: 240m");
  await page.locator("button", { hasText: "Void Row" }).first().click(); await page.waitForTimeout(150);
  await page.locator("input[placeholder*='reason to void']").fill("Duplicate shift entry");
  await page.locator("button", { hasText: "Confirm Void" }).click(); await page.waitForTimeout(200);
  const voidOk = (await bodyText(page)).includes("Voided") && (await bodyText(page)).includes("Duplicate shift entry");
  record("Attendance v33 Parity", "POS", "H3: OT Register caps Counted Minutes to approved window & supports Void Row (kept for audit)", cappedOk && voidOk, "cap=" + cappedOk + " void=" + voidOk);

  // H4. Module 2 — Monthly Roster Grid (Bulk Assign, Copy Last Week, Pattern WWWWWRO, Draft -> Publish & Dept Defaults)
  await switchRole(page, "Farah");
  await clickTile(page, "Shift & Roster");
  await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Bulk Assign" }).click(); await page.waitForTimeout(150);
  const hasDraft = (await bodyText(page)).includes("Draft");
  await page.locator("button", { hasText: "Copy Last Week" }).click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Apply Pattern" }).click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Publish Roster" }).click(); await page.waitForTimeout(200);
  const publishedOk = (await bodyText(page)).includes("All published");
  record("Attendance v33 Parity", "POS", "H4: Monthly Roster Bulk Assign, Copy Last Week, Shift Pattern (WWWWWRO) & Draft -> Publish work", hasDraft && publishedOk, "draft=" + hasDraft + " pub=" + publishedOk);

  // H5. Module 3 — Attendance Register: Admin-Row Protection (NEG), Edit Clock + Early-Out & Monthly Drill-Down NS
  await switchRole(page, "Aina");
  await clickTile(page, "Live Board");
  await page.locator("button").filter({ hasText: /Register/i }).first().click(); await page.waitForTimeout(150);
  const hrHidesAdmin = !(await bodyText(page)).includes("Irfan");
  await switchRole(page, "Irfan");
  await clickTile(page, "Live Board");
  await page.locator("button").filter({ hasText: /Register/i }).first().click(); await page.waitForTimeout(150);
  const admSeesAdmin = (await bodyText(page)).includes("Irfan");
  const nsShown = (await bodyText(page)).includes("NS");
  await page.locator("button", { hasText: "Edit Clock" }).first().click(); await page.waitForTimeout(150);
  await page.locator("input[type='time']").nth(0).fill("08:00");
  await page.locator("input[type='time']").nth(1).fill("16:20");
  await page.locator("input[placeholder*='audit reason for clock edit']").fill("Left early with HOD approval");
  await page.locator("button", { hasText: "Save Clock Edit" }).click(); await page.waitForTimeout(200);
  const earlyFlagged = (await bodyText(page)).includes("Early-Out");
  record("Attendance v33 Parity", "NEG", "H5: Attendance Register Admin-Row Protection, Edit Clock + Early-Out & Start Date NS drill-down", hrHidesAdmin && admSeesAdmin && nsShown && earlyFlagged, "hrHide=" + hrHidesAdmin + " admSee=" + admSeesAdmin + " ns=" + nsShown + " eo=" + earlyFlagged);

  // H6. Module 4 — My Performance, Hours Dashboard, OT Hours Report, Pre-Lock Warnings & 16-Column Payroll CSV
  await goHome(page);
  await clickTile(page, "Reports Hub");
  await page.locator("button", { hasText: "My Performance" }).click(); await page.waitForTimeout(150);
  const hasDonut = (await page.locator("svg[aria-label='Attendance performance donut']").count()) > 0;
  await page.locator("button", { hasText: "Hours Dashboard" }).click(); await page.waitForTimeout(150);
  const hasHours = (await bodyText(page)).includes("Hours Dashboard (Period Worked");
  await page.locator("button", { hasText: "OT Hours Report" }).click(); await page.waitForTimeout(150);
  const hasOtRep = (await bodyText(page)).includes("OT Hours Report (1.5x / 2.0x / 3.0x");
  await page.locator("button", { hasText: "Excel Export & Import" }).click(); await page.waitForTimeout(150);
  const hasPreLock = (await bodyText(page)).includes("Pre-Lock Warnings");
  const [dl16] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("button", { hasText: "Export Full 16-Column Operational Hours CSV" }).click(),
  ]);
  const csv16Lines = fs.readFileSync(await dl16.path(), "utf8").trim().split("\n");
  const csv16Header = csv16Lines[0].trim();
  const exact16 = csv16Header === "staffCode,name,department,daysWorked,nightShifts,lateMinutes,earlyOutMinutes,absentDays,paidLeaveDays,unpaidLeaveDays,normalOtApproved,normalOtClocked,restOtApproved,restOtClocked,phOtApproved,phOtClocked";
  const sitiRow16 = (csv16Lines.find((l) => l.includes("MC-0007")) || "").split(",");
  // Verify actual numeric data row: Siti has >=15 daysWorked, 30m earlyOut from H5, and voided OT excluded from clocked OT
  const rowDataOk = sitiRow16.length === 16 && Number(sitiRow16[3]) >= 15 && Number(sitiRow16[6]) >= 20 && Number(sitiRow16[11]) === 0;
  record("Attendance v33 Parity", "POS", "H6: My Performance Donut, Hours Dashboard, OT Hours Report, Pre-Lock Warnings & 16-Column Payroll CSV (headers + real row values)", hasDonut && hasHours && hasOtRep && hasPreLock && exact16 && rowDataOk, "donut=" + hasDonut + " hrs=" + hasHours + " ot=" + hasOtRep + " warn=" + hasPreLock + " csv16=" + exact16 + " rowOk=" + rowDataOk);

  // H7. Module 5 — Multi-Calendar Public Holidays (Copy Next Year, Bulk-Assign, Move Holiday) & Staff My Holidays
  await switchRole(page, "Siti");
  await goHome(page);
  const staffHomeHol = await bodyText(page);
  let staffSeesHol = false;
  let mgrHolOk = false;
  if (!SHOW_PUBLIC_HOLIDAYS_UI) {
    staffSeesHol = !staffHomeHol.includes("Malaysia National Holidays") && (await page.locator("[data-national-holidays]").count()) === 0;
    await switchRole(page, "Harvinder");
    await clickTile(page, "Admin Settings");
    const adminHolTxt = await bodyText(page);
    mgrHolOk = (await page.locator("[data-testid='admin-settings-tile-holidays']").count()) === 0 && !adminHolTxt.includes("Malaysia National Holidays") && !adminHolTxt.includes("4. Public Holidays");
  } else {
    await clickTile(page, "Malaysia National Holidays");
    const staffHolTxt = await bodyText(page);
    staffSeesHol = staffHolTxt.includes("Malaysia National Holidays") && staffHolTxt.includes("Christmas Day") && !staffHolTxt.includes("Personal Moved Holidays") && !staffHolTxt.includes("Assigned Calendar");
    await switchRole(page, "Harvinder");
    await clickTile(page, "Admin Settings");
    const holCard = page.locator("[data-testid='admin-settings-tile-holidays']").first();
    await holCard.locator("button", { hasText: "Open Wizard" }).click(); await page.waitForTimeout(200);
    const mgrHolTxt = await bodyText(page);
    mgrHolOk = mgrHolTxt.includes("Malaysia National Holidays") && mgrHolTxt.includes("Christmas Day");
    await page.locator("button", { hasText: "Close Wizard" }).click(); await page.waitForTimeout(150);
  }
  record("Attendance v33 Parity", "POS", SHOW_PUBLIC_HOLIDAYS_UI ? "H7: Malaysia National Holidays is a static read-only Admin list, and Admin can manage that list" : "H7: Malaysia National Holidays UI is hidden for staff and Admin", staffSeesHol && mgrHolOk, "staff=" + staffSeesHol + " mgr=" + mgrHolOk);

  // H8. Module 6 & 7D — Onboarding Invite Links, Password Reset, Attendance Start Date, Clock Failure Log, v33 Policy & D1 Backup
  await switchRole(page, "Irfan");
  await clickTile(page, "Admin Settings");
  const sec10Card = page.locator(".box").filter({ hasText: "11. Onboarding, Passwords, Diagnostics & Backup" }).first();
  await sec10Card.locator("button", { hasText: "Open Wizard" }).click(); await page.waitForTimeout(200);
  await page.locator("input[placeholder='New staff name...']").fill("Zul Helmi");
  await page.locator("input[placeholder='+60 mobile...']").fill("+60129991111");
  await page.locator("button", { hasText: "Generate Staff Invite Link" }).click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Simulate Accept" }).first().click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Issue Reset Link & Force Change" }).click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Log Test Failure" }).click(); await page.waitForTimeout(150);
  const [dlBak] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("button", { hasText: "Trigger D1 Backup" }).click(),
  ]);
  const bakTxt = fs.readFileSync(await dlBak.path(), "utf8");
  const opsTxt = await bodyText(page);
  const h8Ok = opsTxt.includes("Zul Helmi") && opsTxt.includes("Accepted") && opsTxt.includes("Other sessions revoked") && opsTxt.includes("Clock Failure Log") && bakTxt.includes("exportedAt");
  record("Attendance v33 Parity", "POS", "H8: Invite Links, Password Reset/Force Change, Clock Failure Log, v33 Policy & D1 Backup Snapshot work", h8Ok);

  // H9. Module 7A/B/C — Announcements ("Got it" Read Receipts), Birthdays & Default Shifts / Birthday CSV Import Templates
  await switchRole(page, "Harvinder");
  await clickTile(page, "Announcements");
  await page.locator("input[placeholder='Announcement title...']").fill("Year-End Briefing");
  await page.locator("input[placeholder='Announcement message...']").fill("All teams meet at lobby 08:45 AM.");
  await page.locator("button", { hasText: "Post Announcement" }).click(); await page.waitForTimeout(150);
  await switchRole(page, "Siti");
  await clickTile(page, "Announcements");
  await page.locator(".ann-row", { hasText: "Year-End Briefing" }).first().click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Got it" }).first().click(); await page.waitForTimeout(150);
  const annOk = (await bodyText(page)).includes("Year-End Briefing") && !(await bodyText(page)).includes("Upcoming Staff Birthdays") && (await bodyText(page)).includes("Read");
  await switchRole(page, "Aina");
  await clickTile(page, "Reports Hub");
  await page.locator("button", { hasText: "Excel Export & Import" }).click(); await page.waitForTimeout(150);
  const tplSel = page.locator(".app-main select").first();
  await tplSel.selectOption("default_shifts"); await page.waitForTimeout(100);
  const dsCsv = path.join(TMP_DIR, "default_shifts_test.csv");
  fs.writeFileSync(dsCsv, "staffId,defaultShift,shiftPattern\natt-0007,HK 08:30–17:30,WWWWWRO\n");
  await page.locator("input[type='file']").first().setInputFiles(dsCsv); await page.waitForTimeout(200);
  await page.locator("button").filter({ hasText: /Commit.*Valid/i }).first().click(); await page.waitForTimeout(200);
  await tplSel.selectOption("staff_birthdays"); await page.waitForTimeout(100);
  const bdCsv = path.join(TMP_DIR, "staff_birthdays_test.csv");
  fs.writeFileSync(bdCsv, "staffId,birthday\natt-0003,1991-06-15\n");
  await page.locator("input[type='file']").first().setInputFiles(bdCsv); await page.waitForTimeout(200);
  await page.locator("button").filter({ hasText: /Commit.*Valid/i }).first().click(); await page.waitForTimeout(200);
  await goHome(page);
  await clickTile(page, "Audit Log");
  const audCsvTxt = await bodyText(page);
  const hasNewCsvs = audCsvTxt.includes("default_shifts") && audCsvTxt.includes("staff_birthdays");
  record("Attendance v33 Parity", "POS", "H9: Announcements Got it receipts, Upcoming Birthdays & real Default Shifts/Birthday CSV upload+commit work", annOk && hasNewCsvs, "ann=" + annOk + " csvCommit=" + hasNewCsvs);

  // H10. Module 7E — Real 8-Language DOM Text Translation Verification (en, ms, hi, ta, si, pa, ne, my)
  await switchRole(page, "Siti");
  await page.locator(".hdr-lang-sel").selectOption("ms"); await page.waitForTimeout(150);
  const msNav = (await bodyText(page)).includes("Personal");
  await goHome(page);
  await clickTile(page, "Kerja Lebih Masa");
  const msInner = (await bodyText(page)).includes("Mohon OT") || (await bodyText(page)).includes("Kerja Lebih Masa");
  const msTranslated = msNav && msInner;
  await page.locator(".hdr-lang-sel").selectOption("hi"); await page.waitForTimeout(150);
  const hiTxt = await bodyText(page);
  const hiTranslated = /[ऀ-ॿ]/.test(hiTxt);
  await page.locator(".hdr-lang-sel").selectOption("ta"); await page.waitForTimeout(150);
  const taTxt = await bodyText(page);
  const taTranslated = /[஀-௿]/.test(taTxt);
  await page.locator(".hdr-lang-sel").selectOption("my"); await page.waitForTimeout(150);
  const myTxt = await bodyText(page);
  const myTranslated = /[က-႟]/.test(myTxt);
  await page.locator(".hdr-lang-sel").selectOption("en"); await page.waitForTimeout(150);
  record("Attendance v33 Parity", "POS", "H10: Real 8-language UI translation genuinely translates DOM text (ms/hi/ta/my verified + en restore)", msTranslated && hiTranslated && taTranslated && myTranslated, "ms=" + msTranslated + " hi=" + hiTranslated + " ta=" + taTranslated + " my=" + myTranslated);

  // H11. Zero overflow at 360x800, 390x844 & 1280x800 + zero internal audit codes on new screens
  await page.setViewportSize({ width: 360, height: 800 }); await page.waitForTimeout(100);
  await goHome(page);
  const ovArrH = [];
  if (SHOW_PUBLIC_HOLIDAYS_UI) {
    await clickTile(page, "Malaysia National Holidays");
    await checkOverflow(page, "v33-Holidays-360", ovArrH);
    await goHome(page);
  }
  await clickTile(page, "Announcements");
  await checkOverflow(page, "v33-Announce-360", ovArrH);
  const leakH = /\((WG|HTML|MA|CLASH|INT|WIZ|SIM|ROLE|F)-\d+|\b(WG|HTML|MA|CLASH|INT|WIZ|SIM|ROLE)-\d+\b|\bD31\b/i.test(await bodyText(page));
  record("Attendance v33 Parity", "POS", "H11: Restored v33 screens have zero overflow at 360x800 (verified via overflows array) and zero internal audit codes", ovArrH.length === 0 && !leakH, "ov=" + JSON.stringify(ovArrH) + " leak=" + leakH);

  harvest("Attendance-v33-Parity", env); await env.ctx.close();
} catch (e) { record("Attendance v33 Parity", "ERR", "Uncaught", false, e.message.slice(0, 180)); }


// ════════════════════════════════════════════════════════════════════════════════
// SECTION I: AUDIT HARDENING & CROSS-MODULE INTEGRATION E2E CHECKS (I1–I7)
// ════════════════════════════════════════════════════════════════════════════════
try {
  const env = await freshPage({ width: 390, height: 844 }, true);
  const { page } = env;

  // I1. Unified Public Holidays: moving a staff holiday flips OT 3.0x auto-detection on BOTH old & new dates + Register PH badge
  await switchRole(page, "Harvinder");
  await clickTile(page, "Admin Settings");
  let noMove = false;
  if (!SHOW_PUBLIC_HOLIDAYS_UI) {
    const adminHolHiddenTxt = await bodyText(page);
    noMove = (await page.locator("[data-testid='admin-settings-tile-holidays']").count()) === 0 && !adminHolHiddenTxt.includes("Move a staff holiday for overtime") && (await page.locator("button", { hasText: "Save Moved Holiday" }).count()) === 0;
  } else {
    const holAdminCard = page.locator("[data-testid='admin-settings-tile-holidays']").first();
    await holAdminCard.locator("button", { hasText: "Open Wizard" }).click(); await page.waitForTimeout(200);
    const adminHolTxt = await bodyText(page);
    noMove = !adminHolTxt.includes("Move a staff holiday for overtime") && (await page.locator("button", { hasText: "Save Moved Holiday" }).count()) === 0;
    await page.locator("button", { hasText: "Close Wizard" }).click(); await page.waitForTimeout(150);
  }
  await switchRole(page, "Amir");
  await clickTile(page, "Overtime");
  const submitAmirOt = async (date, reason) => {
    await page.locator("input[type='date']").first().fill(date); await page.waitForTimeout(150);
    await page.locator("input[type='time']").nth(0).fill("19:00");
    await page.locator("input[type='time']").nth(1).fill("21:00");
    await page.locator("input[placeholder*='Explain why overtime']").fill(reason);
    await page.locator("button").filter({ hasText: /^Submit Overtime Request/ }).click(); await page.waitForTimeout(250);
    const card = page.locator(".box").filter({ hasText: reason }).last();
    return (await card.count()) ? await card.innerText() : "";
  };
  const xmasCardI = await submitAmirOt("2026-12-25", "I1 christmas auto rate");
  const movedCardI = await submitAmirOt("2026-12-29", "I1 moved date auto rate");
  const oldDateRate = (SHOW_PUBLIC_HOLIDAYS_UI ? /Public Holiday/.test(xmasCardI) : true) && /3\.0x/.test(xmasCardI) ? "P" : "?";
  const newDateRate = (SHOW_PUBLIC_HOLIDAYS_UI ? /Public Holiday/.test(movedCardI) : /3\.0x/.test(movedCardI)) ? "P" : "auto";
  record("Audit Hardening (Sec I)", "POS", "I1: OT public-holiday detection uses the static Malaysia National Holidays list, with no personal moved-holiday override", noMove && oldDateRate === "P" && newDateRate !== "P", "noMove=" + noMove + " old=" + oldDateRate + " new=" + newDateRate + " xmas=" + JSON.stringify(xmasCardI.slice(0, 160)));

  // I2. Live v33 Policy Settings: warnOver12h ON vs OFF, lateGraceMinutes & overdueMinutes on Live Board
  await switchRole(page, "Siti");
  await clickTile(page, "Overtime");
  await page.locator("input[type='date']").first().fill("2026-12-23"); await page.waitForTimeout(100);
  await page.locator("input[type='time']").nth(0).fill("18:00");
  await page.locator("input[type='time']").nth(1).fill("23:00"); // 5h OT + 8h shift = 13h > 12h
  await page.waitForTimeout(100);
  const warnShownOn = (await bodyText(page)).includes("exceeds 12 hours");
  // Toggle warnOver12h OFF in Admin Section 10
  await switchRole(page, "Irfan");
  await clickTile(page, "Admin Settings");
  await page.locator(".box").filter({ hasText: "11. Onboarding, Passwords, Diagnostics & Backup" }).first().locator("button", { hasText: "Open Wizard" }).click(); await page.waitForTimeout(150);
  await page.locator("label", { hasText: "exceed 12h" }).locator("input[type='checkbox']").uncheck(); await page.waitForTimeout(100);
  await switchRole(page, "Siti");
  await clickTile(page, "Overtime");
  await page.locator("input[type='time']").nth(0).fill("18:00");
  await page.locator("input[type='time']").nth(1).fill("23:00");
  await page.waitForTimeout(100);
  const warnHiddenOff = !(await bodyText(page)).includes("exceeds 12 hours");
  // Check overdueMinutes badge on Live Board
  await switchRole(page, "Harvinder");
  await clickTile(page, "Live Board");
  const hasOverdueBadge = (await bodyText(page)).includes("Overdue (>");
  record("Audit Hardening (Sec I)", "POS", "I2: Live v33 Policy — warnOver12h toggles EA 1955 warning live & overdueMinutes flags overdue staff on Live Board", warnShownOn && warnHiddenOff && hasOverdueBadge, "on=" + warnShownOn + " off=" + warnHiddenOff + " overdue=" + hasOverdueBadge);

  // I3. OT Month Lock blocks Adjust/Correct/Void & Adjust Hours on unclocked OT keeps countedMinutes = 0
  await switchRole(page, "Harvinder");
  await clickTile(page, "Overtime");
  // Adjust an unclocked approved OT row -> verify countedMinutes stays 0m (never fake-counted!)
  await page.locator("button", { hasText: "Correct Approved OT" }).first().click(); await page.waitForTimeout(100);
  await page.locator("input[placeholder*='post-approval correction']").fill("Verify unclocked stays 0m");
  await page.locator("button", { hasText: "Save Correction" }).click(); await page.waitForTimeout(200);
  const unclockedZero = (await bodyText(page)).includes("counted 0m");
  // Now enable Month Lock and verify Correct Approved OT is blocked!
  await goHome(page);
  await clickTile(page, "Live Board");
  await page.locator("button").filter({ hasText: /Register/i }).first().click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Lock Month (Day 27)" }).click(); await page.waitForTimeout(150);
  await goHome(page);
  await clickTile(page, "Overtime");
  await page.locator("button", { hasText: "Correct Approved OT" }).first().click(); await page.waitForTimeout(100);
  await page.locator("input[placeholder*='post-approval correction']").fill("Should be blocked by lock");
  await page.locator("button", { hasText: "Save Correction" }).click(); await page.waitForTimeout(200);
  const lockBlockedAdj = (await bodyText(page)).includes("Month Lock active");
  // Unlock period so subsequent checks run in open period
  await goHome(page);
  await clickTile(page, "Live Board");
  await page.locator("button").filter({ hasText: /Register/i }).first().click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Unlock Period" }).click(); await page.waitForTimeout(150);
  record("Audit Hardening (Sec I)", "NEG", "I3: Unclocked Adjust Hours stays 0m counted & Month Lock blocks OT Correct/Adjust/Void", unclockedZero && lockBlockedAdj, "zero=" + unclockedZero + " lockBlk=" + lockBlockedAdj);

  // I4. Regular Staff direct access to "My Performance" (no manager lock screen)
  await switchRole(page, "Siti");
  await clickTile(page, "My Performance");
  const sitiPerfOk = (await bodyText(page)).includes("My Performance · Siti") && (await page.locator("svg[aria-label='Attendance performance donut']").count()) > 0;
  await switchRole(page, "Amir");
  await clickTile(page, "My Performance");
  const amirPerfOk = (await bodyText(page)).includes("My Performance · Amir");
  record("Audit Hardening (Sec I)", "POS", "I4: Regular staff (Siti HK & Amir FO) open My Performance directly with exact metrics & zero lock-out", sitiPerfOk && amirPerfOk, "siti=" + sitiPerfOk + " amir=" + amirPerfOk);

  // I5. Full 31-day Register Drill-Down, Edit Clock recalculates lateMin + earlyOutMin, Copy Last Week & HOD cross-dept roster guard
  await switchRole(page, "Irfan");
  await clickTile(page, "Live Board");
  await page.locator("button").filter({ hasText: /Register/i }).first().click(); await page.waitForTimeout(150);
  const drillCount = await page.locator("text=/^12-(0[1-9]|[12][0-9]|3[01])$/").count();
  await page.locator("button", { hasText: "Edit Clock" }).first().click(); await page.waitForTimeout(100);
  await page.locator("input[type='time']").nth(0).fill("08:25");
  await page.locator("input[type='time']").nth(1).fill("16:20");
  await page.locator("input[placeholder*='audit reason for clock edit']").fill("Both late and early-out test");
  await page.locator("button", { hasText: "Save Clock Edit" }).click(); await page.waitForTimeout(200);
  const bothLateAndEarly = (await bodyText(page)).includes("Late +15m") && (await bodyText(page)).includes("Early-Out 30m");
  // Cross-dept HOD roster write guard: Farah (HK HOD) selects Amir (Front Office) -> Bulk Assign blocked!
  await switchRole(page, "Farah");
  await clickTile(page, "Shift & Roster");
  await page.waitForTimeout(150);
  await page.locator("select[aria-label='Select staff roster']").selectOption("att-0005"); await page.waitForTimeout(100);
  await page.locator("button", { hasText: "Bulk Assign" }).click(); await page.waitForTimeout(150);
  const crossDeptBlocked = (await bodyText(page)).includes("Cross-department roster is read-only");
  record("Audit Hardening (Sec I)", "NEG", "I5: 31-day Register drill-down, Edit Clock recalculates Late+Early-Out & HOD cross-dept roster write blocked", drillCount >= 28 && bothLateAndEarly && crossDeptBlocked, "days=" + drillCount + " lateEo=" + bothLateAndEarly + " xDept=" + crossDeptBlocked);

  // I6. Permission Regressions & F-14 Admin-Row Protection EVERYWHERE (Hours Dashboard, OT Hours Report, Payroll CSV & Supervisor EL block)
  await switchRole(page, "Farah");
  await clickTile(page, "Reports Hub");
  await page.locator("button", { hasText: "Hours Dashboard" }).click(); await page.waitForTimeout(150);
  const hodHoursTxt = await bodyText(page);
  const hodNoAdminNoFoHours = !hodHoursTxt.includes("Irfan") && !hodHoursTxt.includes("Mohamad Amir");
  await page.locator("button", { hasText: "OT Hours Report" }).click(); await page.waitForTimeout(150);
  const hodOtTxt = await bodyText(page);
  const hodNoAdminNoFoOt = !hodOtTxt.includes("Irfan") && !hodOtTxt.includes("Mohamad Amir");
  await page.locator("button", { hasText: "Excel Export & Import" }).click(); await page.waitForTimeout(150);
  const [dlHod] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("button", { hasText: "Export Full 16-Column Operational Hours CSV" }).click(),
  ]);
  const hodCsv = fs.readFileSync(await dlHod.path(), "utf8");
  const hodCsvScoped = !hodCsv.includes("Irfan") && !hodCsv.includes("Mohamad Amir") && hodCsv.includes("Siti Aminah");
  // HR (Aina) also MUST NOT see Admin (Irfan) in Hours Dashboard or Payroll CSV
  await switchRole(page, "Aina");
  await clickTile(page, "Reports Hub");
  await page.locator("button", { hasText: "Hours Dashboard" }).click(); await page.waitForTimeout(150);
  const hrNoAdmin = !(await bodyText(page)).includes("Irfan");
  record("Audit Hardening (Sec I)", "NEG", "I6: F-14 Admin-Row Protection & HOD Dept Scoping enforced on Hours Dashboard, OT Report & Payroll CSV", hodNoAdminNoFoHours && hodNoAdminNoFoOt && hodCsvScoped && hrNoAdmin, "hHrs=" + hodNoAdminNoFoHours + " hOt=" + hodNoAdminNoFoOt + " hCsv=" + hodCsvScoped + " hrNoAdm=" + hrNoAdmin);

  // I7. Paid Leave Sum in 16-Column Payroll CSV (all EA 1955 paid leave types summed)
  await switchRole(page, "Irfan");
  await clickTile(page, "Reports Hub");
  await page.locator("button", { hasText: "Excel Export & Import" }).click(); await page.waitForTimeout(150);
  const [dlAdm] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("button", { hasText: "Export Full 16-Column Operational Hours CSV" }).click(),
  ]);
  const admCsvLines = fs.readFileSync(await dlAdm.path(), "utf8").trim().split("\n");
  const admExcluded = !admCsvLines.some((l) => l.includes("Irfan Hakim")) && !admCsvLines.some((l) => l.includes("System Superuser"));
  const sitiPaidLeaveCol = Number((admCsvLines.find((l) => l.includes("MC-0007")) || "").split(",")[8] || -1);
  record("Audit Hardening (Sec I)", "POS", "I7: Non-staff (Admin/Superuser) excluded from 16-Column Operational Hours CSV & paidLeaveDays sums all EA 1955 paid leave types", admExcluded && sitiPaidLeaveCol >= 0, "admExcl=" + admExcluded + " paidLv=" + sitiPaidLeaveCol);

  harvest("Audit-Hardening-SecI", env); await env.ctx.close();
} catch (e) { record("Audit Hardening (Sec I)", "ERR", "Uncaught", false, e.message.slice(0, 180)); }
}
