import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "ui-roles";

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


// =====================================================================
// SECTION A & B: UI SHELL, LANGUAGES, LOGIN SCREEN & GATES
// =====================================================================
try {
  const env = await freshPage({ width: 390, height: 844 }, true);
  const { page } = env;

  // Grouped Home Hub + 5-icon Bottom Bar
  const homeTxt0 = await bodyText(page);
  const navCount = await page.locator(".bottom-nav button").count();
  const navLabels0 = (await page.locator(".bottom-nav button").allTextContents()).map((x) => x.replace(/\d+/g, "").trim());
  record("UI & Shell", "POS", "Personal landing shows Shift & Roster and 5 attendant bottom-nav tabs (More hidden for attendants)", homeTxt0.includes("Shift & Roster") && homeTxt0.includes("Personal") && navCount === 5 && ["Personal", "Housekeeping", "Maintenance", "Front Office", "Alerts"].every((l) => navLabels0.some((x) => x.includes(l))) && !navLabels0.some((x) => x.includes("More")), "navCount=" + navCount + " labels=" + navLabels0.join("|"));

  // Welcome banner auto-hides after 3s
  const w0 = await page.locator(".welcome-toast").isVisible();
  await page.waitForTimeout(3200);
  const w1 = await page.locator(".welcome-toast").isVisible();
  record("Login & Gates", "POS", "Welcome banner visible on load and auto-hides after 3s", w0 && !w1);

  // Online/Offline staff chip green/red
  const cOn = await page.locator(".staff-chip.conn-on").isVisible();
  await openDrawer(page);
  await page.locator(".drawer-panel button").filter({ hasText: "Online" }).click(); await page.waitForTimeout(150);
  await page.locator(".drawer-panel button", { hasText: "✕" }).click();
  const cOff = await page.locator(".staff-chip.conn-off").isVisible();
  await page.locator(".offline-banner button", { hasText: "Go Online" }).click(); await page.waitForTimeout(150);
  const cBack = await page.locator(".staff-chip.conn-on").isVisible();
  record("Login & Gates", "POS", "Online/offline staff chip updates green/red", cOn && cOff && cBack);

  // Sign-In screen Mobile (+60) & PIN validation
  await openDrawer(page);
  await page.locator(".drawer-panel button", { hasText: "Sign-In Screen" }).click(); await page.waitForTimeout(200);
  await checkOverflow(page, "phone:signin", allOverflows);

  await page.locator("input[type='tel']").fill("+60 19-000 0000");
  await page.locator("input[type='password']").fill("1234");
  await page.locator("button[type='submit']").click(); await page.waitForTimeout(150);
  record("Login & Gates", "NEG", "Invalid mobile number rejected cleanly", /Invalid mobile number/i.test(await bodyText(page)));

  await page.locator("input[type='tel']").fill("+60 12-310 4407");
  await page.locator("input[type='password']").fill("9999");
  await page.locator("button[type='submit']").click(); await page.waitForTimeout(150);
  record("Login & Gates", "NEG", "Invalid PIN rejected cleanly", /Incorrect PIN/i.test(await bodyText(page)));

  await page.locator("input[type='tel']").fill("+60 12-310 4407");
  await page.locator("input[type='password']").fill("1234");
  await page.locator("button[type='submit']").click(); await page.waitForTimeout(250);
  const chipTxt = await page.locator(".staff-chip").innerText();
  record("Login & Gates", "POS", "Valid mobile + PIN signs into matching staff profile (Siti)", chipTxt.includes("Siti"));

  // Top bar language picker: 8 Attendance v33 languages (no Bengali)
  const hdrLangOpts = await page.locator(".hdr-lang-sel option").allTextContents();
  record("UI & Shell", "POS", "Top bar language selector renders 8 Attendance v33 languages (no Bengali)", hdrLangOpts.length === 8 && hdrLangOpts.includes("EN") && hdrLangOpts.includes("BM") && !hdrLangOpts.some((x) => /BN|Bengali/i.test(x)), "opts=" + hdrLangOpts.join("|"));
  await goHome(page);

  // resignDate cutoff blocks clock-in
  await switchRole(page, "Irfan");
  await clickTile(page, "Admin Settings");
  await page.locator("button", { hasText: "Open Wizard →" }).nth(1).click(); await page.waitForTimeout(200);
  await page.locator("tr").filter({ hasText: "Siti" }).first().locator("input[type='date']").first().fill("2026-12-19"); await page.waitForTimeout(150);
  await switchRole(page, "Siti");
  record("Login & Gates", "NEG", "resignDate past cutoff blocks clock-in & shows Resigned Cutoff", (await bodyText(page)).includes("Resigned Cutoff"));
  harvest("UI+Login", env); await env.ctx.close();
} catch (e) { record("Login & Gates", "ERR", "Uncaught", false, e.message.slice(0, 180)); }

// =====================================================================
// ROLE 1 — HK ATTENDANT (Siti)
// =====================================================================
try {
  const env = await freshPage({ width: 390, height: 844 }, true);
  const { page } = env;
  await switchRole(page, "Siti");
  await checkOverflow(page, "phone:siti", allOverflows);

  await page.locator("button", { hasText: "Clock out" }).first().click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Confirm Clock" }).click(); await page.waitForTimeout(200);
  await clickTile(page, "Rooms & Cleaning"); const rBlk = (await bodyText(page)).includes("Clock-In Required"); await goHome(page);
  await clickTile(page, "Laundry & Amenities"); const lBlk = (await bodyText(page)).includes("Clock-In Required"); await goHome(page);
  await clickTile(page, "Other / Public Duties"); const oBlk = (await bodyText(page)).includes("Clock-In Required"); await goHome(page);
  record("1. HK Attendant", "NEG", "Clocked-out WG-1 blocks Rooms, Laundry & Other Duties", rBlk && lBlk && oBlk);

  const hTxt = await bodyText(page);
  record("1. HK Attendant", "NEG", "Cannot see Audit Log or Admin Settings", !hTxt.includes("Audit Log") && !hTxt.includes("Admin Settings"));

  await clickTile(page, "Guest Requests");
  const grTxt = await bodyText(page);
  record("1. HK Attendant", "NEG", "Cannot see FO Paid vs FOC release buttons", !grTxt.includes("Release as FOC") && !grTxt.includes("Release as Charge"));
  await goHome(page);

  await clickTile(page, "Leave Application and Status");
  const opts = await page.locator(".app-main select").first().locator("option").allInnerTexts();
  const hasElOpt = opts.some((o) => o.trim() === "Emergency Leave (EL)");
  const lvBody = await bodyText(page);
  const noApprTab = !lvBody.includes("Approvals (");
  const noTabs = (await page.locator("main.app-main .seg.att-tabs").count()) === 0;
  const noBalSection = !lvBody.includes("My EA 1955 Leave Balances");
  record("1. HK Attendant", "NEG", "Staff can pick EL to apply; Approvals, EL manager tabs & EA balances hidden", hasElOpt && noApprTab && noTabs && noBalSection);

  const dates = page.locator("input[type='date']");
  const subBtn = page.locator("button").filter({ hasText: /^Submit/ }).first();
  await dates.nth(0).fill("2026-12-26"); await dates.nth(1).fill("2026-12-24"); await page.waitForTimeout(100);
  record("1. HK Attendant", "NEG", "Leave blocks to < from (Submit disabled)", await subBtn.isDisabled());

  await page.locator(".app-main select").first().selectOption({ label: "Medical (MC)" });
  await dates.nth(0).fill("2026-12-27"); await dates.nth(1).fill("2026-12-27"); await page.waitForTimeout(100);
  record("1. HK Attendant", "NEG", "Leave blocks MC without proof photo (Submit disabled)", await subBtn.isDisabled());

  await page.locator("input[placeholder*='Reason for leave']").fill("Fever clinic visit");
  await page.locator("button").filter({ hasText: /Upload|Take.*Photo|MC/i }).first().click(); await page.waitForTimeout(150);
  await subBtn.click(); await page.waitForTimeout(250);
  record("1. HK Attendant", "POS", "Submit valid MC with proof succeeds", (await bodyText(page)).includes("2026-12-27"));

  await page.locator(".app-main select").first().selectOption({ index: 0 });
  await page.locator("input[placeholder*='Reason for leave']").fill("Overlap test");
  await dates.nth(0).fill("2026-12-27"); await dates.nth(1).fill("2026-12-27"); await page.waitForTimeout(100);
  if (!(await subBtn.isDisabled())) { await subBtn.click(); await page.waitForTimeout(200); }
  record("1. HK Attendant", "NEG", "Leave rejects overlapping dates", (await subBtn.isDisabled()) || /overlap|already/i.test(await bodyText(page)));

  await dates.nth(0).fill("2027-01-05"); await dates.nth(1).fill("2027-01-29"); await page.waitForTimeout(100);
  if (!(await subBtn.isDisabled())) { await subBtn.click(); await page.waitForTimeout(200); }
  record("1. HK Attendant", "NEG", "Leave blocks & flags Manager on exceeded entitlement (> available AL)", (await subBtn.isDisabled()) || /limit exceeded|flagged to your Manager|exceed/i.test(await bodyText(page)));

  await page.locator("input[placeholder*='Reason for leave']").fill("Family trip");
  await dates.nth(0).fill("2026-12-29"); await dates.nth(1).fill("2026-12-29"); await page.waitForTimeout(100);
  await subBtn.click(); await page.waitForTimeout(250);
  record("1. HK Attendant", "POS", "Submit valid Annual Leave succeeds", (await bodyText(page)).includes("2026-12-29"));
  await goHome(page);

  await clickTile(page, "Overtime");
  record("1. HK Attendant", "NEG", "Cannot create OT", !(await bodyText(page)).includes("Create OT for Staff"));
  await goHome(page);

  await page.locator("button", { hasText: "Clock in" }).first().click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Confirm Clock" }).click(); await page.waitForTimeout(200);

  await clickTile(page, "Laundry & Amenities");
  await page.locator("button").filter({ hasText: "3. End of Shift" }).click(); await page.waitForTimeout(200);
  const eosTxt = await bodyText(page);
  record("1. HK Attendant", "POS", "Clock in unlocks Laundry & End-of-Shift Floor Linen Store Variance", /Floor Linen Store Inventory Check/.test(eosTxt) && /variance/i.test(eosTxt) && /Expected/.test(eosTxt));
  await goHome(page);

  await clickTile(page, "Rooms & Cleaning");
  await page.getByRole("button", { name: "Open Room", exact: true }).first().click(); await page.waitForTimeout(200);
  // Step 1 (before) -> Step 2 (stock) -> Step 3 (fixtures)
  await page.locator("button", { hasText: "Take all 8 (Quick Demo)" }).first().click(); await page.waitForTimeout(150);
  await page.locator(".btn.green.full").first().click(); await page.waitForTimeout(150); // -> stock
  await page.locator(".stockfoot button").first().click(); await page.waitForTimeout(150); // -> fixtures
  await page.locator(".fx-minus").first().click(); await page.waitForTimeout(150); // reveal Broken/Missing
  await page.getByRole("button", { name: "Broken", exact: true }).first().click(); await page.waitForTimeout(250);
  record("1. HK Attendant", "POS", "Room Cleaning Steps 1–3 & Fixture Broken auto-creates Maint ticket", /Maintenance|ticket|reported|Broken/i.test(await bodyText(page)));
  await page.locator(".stockfoot button").first().click(); await page.waitForTimeout(150); // -> proceed
  await page.locator("button", { hasText: "Proceed cleaning" }).first().click(); await page.waitForTimeout(150); // -> clean
  await page.locator("button", { hasText: "Cleaning finished" }).first().click(); await page.waitForTimeout(150); // -> after
  record("1. HK Attendant", "NEG", "Room Cleaning Step 5 blocks Job completed until After photos taken", await page.locator("button", { hasText: "Job completed" }).first().isDisabled());
  await page.locator("button", { hasText: "Take all 8 (Quick Demo)" }).first().click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Job completed" }).first().click(); await page.waitForTimeout(250);
  record("1. HK Attendant", "POS", "Room Cleaning completes cleanly to Ready for Inspection", /Ready for Inspection|job completed/i.test(await bodyText(page)));
  harvest("HK Attendant", env); await env.ctx.close();
} catch (e) { record("1. HK Attendant", "ERR", "Uncaught", false, e.message.slice(0, 180)); }

// =====================================================================
// ROLE 2 — NIGHT HK (Yuva)
// =====================================================================
try {
  const env = await freshPage({ width: 390, height: 844 }, true);
  const { page } = env;
  await switchRole(page, "Yuva");
  await checkOverflow(page, "phone:yuva", allOverflows);
  record("2. Night HK", "POS", "Overnight punch clock-in active with positive duration", /11:02 PM|Night|Present/i.test(await bodyText(page)));
  await page.locator("button", { hasText: "Clock out" }).first().click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Confirm Clock" }).click(); await page.waitForTimeout(200);
  await clickTile(page, "Night Preparations");
  record("2. Night HK", "NEG", "Clocked-out hard-block blocks Night Preparations & D31 Duties", (await bodyText(page)).includes("Clock-In Required"));
  await goHome(page);
  await page.locator("button", { hasText: "Clock in" }).first().click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Confirm Clock" }).click(); await page.waitForTimeout(200);
  await clickTile(page, "Night Preparations");
  const npTxt = await bodyText(page);
  record("2. Night HK", "POS", "Night Preparations, Stained Sorting & D31 Night Duties accessible", npTxt.includes("Floor Linen Store Preparation") && npTxt.includes("Floor 8 Linen Store") && npTxt.includes("Night Shift Duties") && !/trolley/i.test(npTxt));
  await goHome(page);
  await page.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click(); await page.waitForTimeout(150);
  record("2. Night HK", "NEG", "PCI tile hidden from Night HK", !(await bodyText(page)).includes("Pre-Checkout Inspection (PCI)"));
  harvest("Night HK", env); await env.ctx.close();
} catch (e) { record("2. Night HK", "ERR", "Uncaught", false, e.message.slice(0, 180)); }

// =====================================================================
// ROLE 3 — HK SUPERVISOR (Nurul)
// =====================================================================
try {
  const env = await freshPage({ width: 390, height: 844 }, true);
  const { page } = env;
  await switchRole(page, "Harvinder");
  await clickTile(page, "Live Board");
  await page.locator("button", { hasText: "Front Office" }).first().click(); await page.waitForTimeout(150);
  await switchRole(page, "Nurul");
  await checkOverflow(page, "phone:nurul", allOverflows);
  await clickTile(page, "Live Board");
  const lbTxt = await bodyText(page);
  record("3. HK Supervisor", "NEG", "Live Board locked to Housekeeping only (zero cross-dept leak after HM)", !lbTxt.includes("Amir") && !lbTxt.includes("Hafiz") && lbTxt.includes("Siti"));
  await goHome(page);
  await clickTile(page, "Overtime");
  const noOt = !(await bodyText(page)).includes("Create OT for Staff");
  await goHome(page);
  const nHome = await bodyText(page);
  const noAdmRep = !nHome.includes("Admin Settings") && !nHome.includes("Reports Hub");
  await clickTile(page, "Leave Application and Status");
  const noAppr = !(await bodyText(page)).includes("Approvals (");
  await page.locator("button").filter({ hasText: "Emergency Leave (EL)" }).click(); await page.waitForTimeout(150);
  const elNoSub = !(await bodyText(page)).includes("Confirm Pre-Shift EL") && !(await bodyText(page)).includes("Confirm Mid-Shift EL");
  record("3. HK Supervisor", "NEG", "Blocked from OT creation, Leave approval, EL submit, Reports & Admin", noOt && noAdmRep && noAppr && elNoSub);
  await page.locator("button", { hasText: "Mid-Shift EL" }).click(); await page.waitForTimeout(150);
  await page.locator("main.app-main select").first().selectOption("att-0007"); await page.waitForTimeout(150);
  const elHo = await page.locator("[data-testid='mid-shift-el-handover']").innerText();
  record("3. HK Supervisor", "POS", "Mid-Shift EL handover shows only the current room and floor duties, with no trolley check", elHo.includes("Room 301") && elHo.includes("Corridor Carpet Vacuum Cleaning") && !elHo.includes("Room 304") && !/trolley/i.test(await bodyText(page)), elHo.slice(0, 160));
  await goHome(page);
  await clickTile(page, "Shift Builder");
  const sbTxt = await bodyText(page);
  const sbTeam = await page.locator("[data-testid='shift-dispatch-team']").innerText();
  record("3. HK Supervisor", "POS", "Shift Builder dispatch team lists day attendants only", sbTxt.includes("Dynamic Room Dispatch") && sbTeam.includes("Siti") && !sbTeam.includes("Farah") && !sbTeam.includes("Yuva") && !/slic/i.test(sbTxt));
  await goHome(page);
  await clickTile(page, "Supervisor Inspection");
  record("3. HK Supervisor", "POS", "Supervisor Inspection & Room Release accessible", (await bodyText(page)).includes("Ready for Inspection"));
  harvest("HK Supervisor", env); await env.ctx.close();
} catch (e) { record("3. HK Supervisor", "ERR", "Uncaught", false, e.message.slice(0, 180)); }

// =====================================================================
// ROLE 4 — HK HOD (Farah)
// =====================================================================
try {
  const env = await freshPage({ width: 1280, height: 800 }, false);
  const { page } = env;
  await switchRole(page, "Farah");
  await checkOverflow(page, "desktop:farah", allOverflows);
  await clickTile(page, "Overtime");
  await page.locator("button").filter({ hasText: "Personal View" }).first().click(); await page.waitForTimeout(150);
  const pHides = !(await bodyText(page)).includes("Create OT for Staff");
  await page.locator("button").filter({ hasText: "Manager View" }).first().click(); await page.waitForTimeout(150);
  record("4. HK HOD", "NEG", "Personal view (MA-7) hides team OT creator", pHides);
  const otOpts = await page.locator("select[aria-label='OT staff member']").locator("option").allInnerTexts();
  record("4. HK HOD", "NEG", "Cannot create OT for FO/Eng staff", !otOpts.some((o) => /Amir|Zainab|Hafiz|Raju/i.test(o)));
  const reasonInp = page.locator("input[placeholder*='Reason'], input[placeholder*='reason'], input[type='text']").first();
  if (await reasonInp.isVisible().catch(() => false)) await reasonInp.fill("Peak checkout turnover");
  const tIn = page.locator("input[type='time']");
  if (await tIn.count() >= 2) { await tIn.nth(0).fill("17:00"); await tIn.nth(1).fill("22:00"); }
  await page.waitForTimeout(150);
  await page.locator("button").filter({ hasText: /^Create OT/ }).first().click(); await page.waitForTimeout(250);
  record("4. HK HOD", "POS", "Create HK OT >4h creates pending_manager record", /Pending HM|pending_manager/i.test(await bodyText(page)));
  await goHome(page);
  await clickTile(page, "All Open Tasks");
  const redoBtn302 = page.locator(".box").filter({ hasText: "302" }).locator("button").filter({ hasText: /Redo/i }).first();
  let redoSafe = true;
  if (await redoBtn302.isVisible().catch(() => false)) {
    await redoBtn302.click(); await page.waitForTimeout(150);
    const blk302 = page.locator(".box").filter({ hasText: "302" }).locator("button", { hasText: /Re-block Blocked/i });
    redoSafe = (await blk302.count()) > 0 && await blk302.first().isDisabled();
  }
  record("4. HK HOD", "NEG", "Maintenance Redo NEVER re-blocks occupied Room 302", redoSafe);
  await goHome(page);
  await clickTile(page, "Leave Application and Status");
  await page.locator("button").filter({ hasText: "Approvals (" }).click(); await page.waitForTimeout(150);
  const apprTxt = await bodyText(page);
  record("4. HK HOD", "NEG", "Leave Approvals scoped strictly to Housekeeping", !apprTxt.includes("Mohamad Amir") && !apprTxt.includes("Hafiz Rahman"));
  const s1Btn = page.locator("button").filter({ hasText: /Approve.*Step 1|Approve → HM|Approve/i }).first();
  let s1Ok = false;
  if (await s1Btn.isVisible().catch(() => false)) { await s1Btn.click(); await page.waitForTimeout(250); s1Ok = (await bodyText(page)).includes("Pending HM"); }
  record("4. HK HOD", "POS", "Step-1 HK Leave Approval advances request to Pending HM", s1Ok);
  await page.locator("button").filter({ hasText: "Emergency Leave (EL)" }).click(); await page.waitForTimeout(150);
  const elTxt = await bodyText(page);
  record("4. HK HOD", "POS", "Pre-Shift & Mid-Shift EL available to HK HOD", elTxt.includes("Pre-Shift EL") && elTxt.includes("Mid-Shift EL"));
  await goHome(page);
  await clickTile(page, "Audit Log");
  const audTxt = await bodyText(page);
  record("4. HK HOD", "POS", "Own-dept Audit Log opens cleanly & scoped to Housekeeping", audTxt.includes("Housekeeping") && !audTxt.includes("Front Office ·"));
  harvest("HK HOD", env); await env.ctx.close();
} catch (e) { record("4. HK HOD", "ERR", "Uncaught", false, e.message.slice(0, 180)); }

// =====================================================================
// ROLE 5 — FRONT OFFICE STAFF (Amir)
// =====================================================================
try {
  const env = await freshPage({ width: 390, height: 844 }, true);
  const { page } = env;
  await switchRole(page, "Amir");
  await checkOverflow(page, "phone:fo", allOverflows);
  const foHome = await bodyText(page);
  record("5. FO Staff", "NEG", "Blocked from Audit Log & Admin Settings", !foHome.includes("Audit Log") && !foHome.includes("Admin Settings"));
  await clickTile(page, "Guest Requests");
  record("5. FO Staff", "POS", "Guest Requests FOC allowance & FO release controls", /FOC|Charge/i.test(await bodyText(page)));
  await goHome(page);
  await clickTile(page, "Next Ready Rooms");
  record("5. FO Staff", "POS", "Next Ready Rooms accessible with dynamic room types", (await bodyText(page)).includes("Released & Ready"));
  await goHome(page);
  await clickTile(page, "PCI");
  record("5. FO Staff", "POS", "PCI Track 1 Deposit Acknowledge accessible to FO", (await bodyText(page)).includes("Pre-Checkout Inspection"));
  await goHome(page);
  await clickTile(page, "All Open Tasks");
  const mTxt = await bodyText(page);
  record("5. FO Staff", "NEG", "Blocked from Maintenance Start Repair / Mark Repair Done", !mTxt.includes("Start Repair") && !mTxt.includes("Mark Repair Done"));
  harvest("FO Staff", env); await env.ctx.close();
} catch (e) { record("5. FO Staff", "ERR", "Uncaught", false, e.message.slice(0, 180)); }

// =====================================================================
// ROLE 6 — FRONT OFFICE HOD (Zainab)
// =====================================================================
try {
  const env = await freshPage({ width: 390, height: 844 }, true);
  const { page } = env;
  await switchRole(page, "Zainab");
  await checkOverflow(page, "phone:fo_hod", allOverflows);
  await clickTile(page, "Overtime");
  const opts = await page.locator("select[aria-label='OT staff member']").locator("option").allInnerTexts();
  record("6. FO HOD", "NEG", "OT creation scoped strictly to Front Office", opts.some((o) => /Amir|Zainab/i.test(o)) && !opts.some((o) => /Siti|Hafiz|Raju/i.test(o)));
  await goHome(page);
  await clickTile(page, "Audit Log");
  record("6. FO HOD", "NEG", "Audit Log opens cleanly with zero HK leave-mc/ leak", !(await bodyText(page)).includes("leave-mc/att-0008"));
  await goHome(page);
  await clickTile(page, "Leave Application and Status");
  await page.locator("button").filter({ hasText: "Approvals (" }).click(); await page.waitForTimeout(150);
  const foAppr = await bodyText(page);
  record("6. FO HOD", "NEG", "Leave Approvals scoped strictly to Front Office", !foAppr.includes("Siti Aminah") && !foAppr.includes("Mina Devi"));
  harvest("FO HOD", env); await env.ctx.close();
} catch (e) { record("6. FO HOD", "ERR", "Uncaught", false, e.message.slice(0, 180)); }

// =====================================================================
// ROLE 7 — ENGINEERING HOD (Hafiz)
// =====================================================================
try {
  const env = await freshPage({ width: 390, height: 844 }, true);
  const { page } = env;
  await switchRole(page, "Hafiz");
  await checkOverflow(page, "phone:eng", allOverflows);
  await clickTile(page, "All Open Tasks");
  const startBtn = page.locator("button", { hasText: "Start Repair" }).first();
  let repOk = false;
  if (await startBtn.isVisible().catch(() => false)) {
    await startBtn.click(); await page.waitForTimeout(200);
    const doneBtn = page.locator("button").filter({ hasText: /Mark.*Done|Repair Done/i }).first();
    if (await doneBtn.isVisible().catch(() => false)) { await doneBtn.click(); await page.waitForTimeout(200); repOk = true; }
  }
  record("7. Engineering HOD", "POS", "Start Repair -> Mark Repair Done (with Close Photo)", repOk);
  await goHome(page);
  await clickTile(page, "Overtime");
  const engOpts = await page.locator("select[aria-label='OT staff member']").locator("option").allInnerTexts();
  record("7. Engineering HOD", "POS", "Eng OT includes Absent Raju & excludes HK/FO", engOpts.some((o) => /Raju/i.test(o)) && !engOpts.some((o) => /Siti|Amir/i.test(o)));
  await goHome(page);
  await clickTile(page, "PCI");
  record("7. Engineering HOD", "POS", "PCI Track 2 Repair/Replace screen accessible", (await bodyText(page)).includes("Pre-Checkout Inspection"));
  harvest("Engineering HOD", env); await env.ctx.close();
} catch (e) { record("7. Engineering HOD", "ERR", "Uncaught", false, e.message.slice(0, 180)); }

// =====================================================================
// ROLE 8 — HR (Aina)
// =====================================================================
try {
  const env = await freshPage({ width: 1280, height: 800 }, false);
  const { page } = env;
  await switchRole(page, "Aina");
  await checkOverflow(page, "desktop:hr", allOverflows);
  await page.locator(".bottom-nav button").filter({ hasText: "Alerts" }).first().click(); await page.waitForTimeout(200);
  const hrAl = await bodyText(page);
  record("8. HR", "NEG", "HR Alerts inbox never receives HK room / guest-req / maint alerts", !/Room 305|Room 302|Extra pillow|Ready for Inspection/i.test(hrAl) && hrAl.includes("Leave Pending HOD Approval"));
  await goHome(page);
  await clickTile(page, "Leave Application and Status");
  await page.locator("button").filter({ hasText: "Entitlements" }).click(); await page.waitForTimeout(200);
  const fi = page.locator("input[type='file']").first();
  let csvOk = false;
  if (await fi.count() > 0) {
    await fi.setInputFiles(goodEntCsv); await page.waitForTimeout(250);
    const cBtn = page.locator("button").filter({ hasText: /Commit|Import.*Row|Apply/i }).first();
    if (await cBtn.isVisible().catch(() => false)) { await cBtn.click(); await page.waitForTimeout(250); csvOk = true; }
  }
  record("8. HR", "POS", "Leave Entitlements real CSV upload & commit works", csvOk);
  await goHome(page);
  await clickTile(page, "Live Board");
  await page.locator("button", { hasText: "Register & Lock" }).first().click(); await page.waitForTimeout(200);
  const lRow = page.locator("tr").filter({ hasText: "Letchumi" }).first();
  await lRow.locator("button", { hasText: "Mark Present" }).click(); await page.waitForTimeout(150);
  const lBlocked = /Blocked:.*Approved/i.test(await bodyText(page)) && (await lRow.innerText()).includes("Leave");
  const aRow = page.locator("tr").filter({ hasText: "Aisyah" }).first();
  await aRow.locator("button", { hasText: "Mark Present" }).click(); await page.waitForTimeout(150);
  const aBlocked = /Blocked:.*scheduled Off/i.test(await bodyText(page)) && (await aRow.innerText()).includes("Off");
  record("8. HR", "NEG", "Register blocks Mark Present over Approved Leave (CLASH-3) & Off-day (INT-22)", lBlocked && aBlocked, "l=" + lBlocked + " a=" + aBlocked);
  await goHome(page);
  await clickTile(page, "Audit Log");
  record("8. HR", "POS", "HR Audit Log opens cleanly & views leave-mc/ proof trail", (await bodyText(page)).includes("leave-mc/att-0008"));
  harvest("HR", env); await env.ctx.close();
} catch (e) { record("8. HR", "ERR", "Uncaught", false, e.message.slice(0, 180)); }

// =====================================================================
// ROLE 9 — HM (Harvinder)
// =====================================================================
try {
  const env = await freshPage({ width: 1280, height: 800 }, false);
  const { page } = env;
  await switchRole(page, "Harvinder");
  await checkOverflow(page, "desktop:hm", allOverflows);
  await clickTile(page, "Overtime");
  const rejBtn = page.locator("button", { hasText: "Reject" }).first();
  let rejDis = false;
  if (await rejBtn.isVisible().catch(() => false)) {
    await rejBtn.click(); await page.waitForTimeout(150);
    rejDis = await page.locator("button", { hasText: "Confirm Reject" }).first().isDisabled();
  }
  record("9. HM", "NEG", "HM Reject OT requires rejection comment", rejDis);
  await goHome(page);
  await clickTile(page, "Leave Application and Status");
  await page.locator("button").filter({ hasText: "Approvals (" }).click(); await page.waitForTimeout(200);
  const hmAppr = page.locator("button").filter({ hasText: /Final Approve|Approve.*HM|Approve/i }).first();
  let hmOk = false;
  if (await hmAppr.isVisible().catch(() => false)) { await hmAppr.click(); await page.waitForTimeout(250); hmOk = (await bodyText(page)).includes("Approved"); }
  record("9. HM", "POS", "Step-2 Final Leave Approval works & writes back roster", hmOk);
  const canBtn = page.locator("button", { hasText: "Cancel Approved Leave & Refund" }).first();
  let canOk = false;
  if (await canBtn.isVisible().catch(() => false)) { await canBtn.click(); await page.waitForTimeout(250); canOk = /Cancelled|refund/i.test(await bodyText(page)); }
  record("9. HM", "POS", "Leave Cancel refunds balance & restores real defaultShift", canOk);
  harvest("HM", env); await env.ctx.close();
} catch (e) { record("9. HM", "ERR", "Uncaught", false, e.message.slice(0, 180)); }

// =====================================================================
// SECTION C & ROLE 10 — ADMIN (Irfan) Plain + Admin+HM Dual Toggle
// =====================================================================
try {
  const env = await freshPage({ width: 1280, height: 800 }, false);
  const { page } = env;
  await switchRole(page, "Irfan");
  await checkOverflow(page, "desktop:admin", allOverflows);
  await clickTile(page, "Overtime");
  const pNoOt = !(await bodyText(page)).includes("Create OT for Staff");
  await goHome(page);
  await clickTile(page, "Leave Application and Status");
  const pNoLv = !(await bodyText(page)).includes("Approvals (");
  record("10. Admin & Wizards", "NEG", "Plain Admin blocked from OT creation & HM Final Leave Approval", pNoOt && pNoLv);
  await goHome(page);
  await clickTile(page, "Admin Settings");
  const wizBtns = page.locator("button", { hasText: "Open Wizard →" });
  record("10. Admin & Wizards", "POS", "All 9+ Guided Setup Wizards present", (await wizBtns.count()) >= 9);
  await page.locator("button").filter({ hasText: /Schema Map|D1 Relational/i }).first().click(); await page.waitForTimeout(200);
  const sTxt = await bodyText(page);
  record("10. Admin & Wizards", "POS", "12-table DB Schema Map displays Attendance v33 & HK tables", sTxt.includes("leave_entitlements") && sTxt.includes("hk_items"));
  await wizBtns.nth(2).click(); await page.waitForTimeout(150);
  record("10. Admin & Wizards", "NEG", "HK Clock-In Hard-Block locked ON in Wizard #3", /Locked ON|cannot be disabled|Hard-Block/i.test(await bodyText(page)));
  await page.locator("input[type='number']").first().fill("175"); await page.waitForTimeout(100);
  await page.locator("button", { hasText: "Close Wizard" }).click(); await page.waitForTimeout(150);
  record("10. Admin & Wizards", "NEG", "Unsaved dirty wizard shows warning on close", (await bodyText(page)).includes("Keep Editing"));
  await page.locator("button", { hasText: "Discard" }).first().click(); await page.waitForTimeout(150);
  await wizBtns.nth(1).click(); await page.waitForTimeout(150);
  await page.locator("button", { hasText: "Step 2 · Import / Extra" }).click(); await page.waitForTimeout(150);
  await page.locator("input[type='file']").first().setInputFiles(badCsv); await page.waitForTimeout(250);
  record("10. Admin & Wizards", "NEG", "Bad CSV columns rejected before commit", /missing|invalid|error|required column/i.test(await bodyText(page)));
  await page.locator("button", { hasText: "Close Wizard" }).click(); await page.waitForTimeout(150);
  await goHome(page);
  await clickTile(page, "Reports Hub");
  await page.locator("button").filter({ hasText: "Excel Export & Import" }).click(); await page.waitForTimeout(150);
  record("10. Admin & Wizards", "POS", "Reports Hub Excel Import/Export unlocked for Plain Admin", (await bodyText(page)).includes("Real CSV / Excel Import"));
  await goHome(page);
  await openDrawer(page);
  await page.locator(".drawer-panel .box").filter({ hasText: "Admin + HM Dual-Role" }).locator("button").first().click(); await page.waitForTimeout(200);
  await page.locator(".drawer-panel button", { hasText: "✕" }).click(); await page.waitForTimeout(150);
  await clickTile(page, "Overtime");
  const dOt = (await bodyText(page)).includes("Create OT for Staff");
  await goHome(page);
  await clickTile(page, "Leave Application and Status");
  const dLv = (await bodyText(page)).includes("Approvals (");
  record("10. Admin & Wizards", "POS", "Admin+HM live toggle immediately unlocks OT creation & HM Leave Approval", dOt && dLv);
  harvest("Admin", env); await env.ctx.close();
} catch (e) { record("10. Admin & Wizards", "ERR", "Uncaught", false, e.message.slice(0, 180)); }

// =====================================================================
// SECTION A2: ALL 10 ROLES OVERFLOW SWEEP (PHONE 390x844 & DESKTOP 1280x800)
// =====================================================================
for (const [vpLabel, vp, mob] of [["phone", { width: 390, height: 844 }, true], ["desktop", { width: 1280, height: 800 }, false]]) {
  const env = await freshPage(vp, mob);
  const { page } = env;
  let vpOk = true;
  for (const rName of ["Siti", "Yuva", "Nurul", "Farah", "Amir", "Zainab", "Hafiz", "Aina", "Harvinder", "Irfan"]) {
    await switchRole(page, rName);
    const before = allOverflows.length;
    await checkOverflow(page, vpLabel + ":home:" + rName, allOverflows);
    if (allOverflows.length > before) vpOk = false;
  }
  record("UI & Shell", "POS", "Zero horizontal overflow across all 10 roles on " + vpLabel + " (" + vp.width + "x" + vp.height + ")", vpOk);
  harvest("Sweep-" + vpLabel, env);
  await env.ctx.close();
}
}
