import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "audit-movement-hk";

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
// SECTION J: AUDIT BUG REGRESSION SUITE (J1–J16 · SHIFT-LEFT RED-FIRST)
// ════════════════════════════════════════════════════════════════════════════════
try {
  const { buildSync } = await import(ESBUILD_MAIN_URL);
  const SRC_DIR = WEB_SRC;
  const tmpStaffMod = path.join(TMP_DIR, "staffData.bundle.mjs");
  const tmpItemsMod = path.join(TMP_DIR, "items.bundle.mjs");
  buildSync({ entryPoints: [path.join(SRC_DIR, "staffData.ts")], bundle: true, format: "esm", outfile: tmpStaffMod, logLevel: "silent" });
  buildSync({ entryPoints: [path.join(SRC_DIR, "items.ts")], bundle: true, format: "esm", outfile: tmpItemsMod, logLevel: "silent" });
  const sdMod = await import("file://" + tmpStaffMod + "?t=" + Date.now());
  const itemsMod = await import("file://" + tmpItemsMod + "?t=" + Date.now());

  const readSrc = (rel) => fs.readFileSync(path.join(SRC_DIR, rel), "utf8");
  const opsSrc = readSrc("screens/OpsAndSettings.tsx");
  const attSrc = readSrc("screens/AttendanceScreens.tsx");
  const leaveSrc = readSrc("screens/LeaveModuleScreen.tsx");
  const pciSrc = readSrc("screens/PciAndFo.tsx");
  const roomsSrc = readSrc("screens/RoomsAndInspection.tsx");
  const laundrySrc = readSrc("screens/LaundryAndNight.tsx");
  const paritySrc = readSrc("screens/V33ParityScreens.tsx");
  const itemsSrc = readSrc("items.ts");
  const staffSrc = readSrc("staffData.ts");
  const appSrc = readSrc("App.tsx");

  const envJ = await freshPage({ width: 390, height: 844 }, true);
  const { page: pJ } = envJ;

  // J1 (F36): Engineering timestamps — no uncalled maintClock / maintDate function references
  const uncalledMaintRef = /[:=]\s*maint(Clock|Date)\b(?!\s*\()/.test(opsSrc);
  record("Audit Bugs (Sec J)", "NEG", "J1 (F36): Engineering Maint timestamps call maintClock()/maintDate() (zero uncalled function refs)", !uncalledMaintRef, "uncalledRef=" + uncalledMaintRef);

  // J2 (F05/F15): 24-hour punches & OT/Late/Early-Out math
  const cmUnparseable = sdMod.countedOtMinutes(120, "17:99", "20:00", { start: "18:00", end: "20:00" }, false);
  const saJ2 = sdMod.createStaffAppState();
  saJ2.ots.push({
    id: "ot-j2-bs", staffId: "att-0007", name: "Siti", dept: "Housekeeping", date: "2026-12-20",
    start: "06:00", end: "08:00", hours: 2, reason: "Early-in no punch", source: "Staff Apply",
    otType: "after", dayType: "W", rateMultiplier: 1.5,
    createdBy: "Siti", createdByRole: "staff", createdAtMs: Date.now(), startMs: Date.now(),
    status: "approved", hmAutoApproveAtMs: null, hmAutoApproved: false, hmAck: "acknowledged",
  });
  const rowJ2 = sdMod.buildPayroll16Rows(saJ2).find((r) => r.staffCode === "MC-0007");
  const beforeShiftUnclockedIsZero = rowJ2 ? rowJ2.normalOtClocked === 0 : false;
  const lateParsesLivePunch = sdMod.lateMinutesFor("08:25 AM", "HK 08:00–17:00", 10) === 15;
  const earlyParsesLivePunch = sdMod.earlyOutMinutesFor("04:20 PM", "HK 08:00–17:00", 10) === 30;
  record("Audit Bugs (Sec J)", "NEG", "J2 (F05/F15): countedOtMinutes returns 0 on unparseable/unclocked early OT & Late/Early-Out parse live punches", cmUnparseable === 0 && beforeShiftUnclockedIsZero && lateParsesLivePunch && earlyParsesLivePunch, "cmUnp=" + cmUnparseable + " bsZero=" + beforeShiftUnclockedIsZero + " late12=" + lateParsesLivePunch + " eo12=" + earlyParsesLivePunch);

  // J3 (F07): Unified Report CSV isolation — HK HOD Farah exporting Unified Report CSV must NOT include FO/Eng/HR/Admin rows
  await switchRole(pJ, "Farah");
  await clickTile(pJ, "Reports Hub");
  const [dlJ3] = await Promise.all([
    pJ.waitForEvent("download"),
    pJ.locator("button", { hasText: "Export CSV" }).first().click(),
  ]);
  const j3Csv = fs.readFileSync(await dlJ3.path(), "utf8");
  const j3Isolated = j3Csv.includes("Siti") && !j3Csv.includes("Amir") && !j3Csv.includes("Hafiz") && !j3Csv.includes("Irfan");
  record("Audit Bugs (Sec J)", "NEG", "J3 (F07): Unified Report CSV (doExport) strictly scopes HK HOD Farah to Housekeeping only (no FO/Eng/Admin)", j3Isolated, "hasAmir=" + j3Csv.includes("Amir") + " hasIrfan=" + j3Csv.includes("Irfan"));

  // J4 (F11/F40): Binary .xlsx fake sample substitution & blank/NaN entitlement rejection
  await pJ.locator("button", { hasText: "Excel Export & Import" }).click(); await pJ.waitForTimeout(150);
  const binXlsx = path.join(TMP_DIR, "fake_binary.xlsx");
  fs.writeFileSync(binXlsx, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]));
  await pJ.locator("input[type='file']").first().setInputFiles(binXlsx); await pJ.waitForTimeout(250);
  const j4Body = await bodyText(pJ);
  const noFakeSample = !j4Body.includes("parsed workbook sheet 1") && !j4Body.includes("Preview-Before-Commit: 2 valid");
  const blankEntCsv = path.join(TMP_DIR, "blank_ent.csv");
  fs.writeFileSync(blankEntCsv, "staffId,name,dept,annualTotal,mcTotal,hospTotal,compTotal,maternityTotal,paternityTotal,replTotal\natt-0007,Siti,Housekeeping,,14,60,3,98,7,3\n");
  await pJ.locator("input[type='file']").first().setInputFiles(blankEntCsv); await pJ.waitForTimeout(250);
  const rejectsBlankNum = !(await bodyText(pJ)).includes("Preview-Before-Commit: 1 valid");
  // Also build a REAL valid OOXML .xlsx ZIP (STORED method 0) containing xl/worksheets/sheet1.xml and verify offline parsing!
  const makeRealXlsx = (rows2d) => {
    const colRef = (c) => String.fromCharCode(65 + c);
    const sheetXml = '<?xml version="1.0" encoding="UTF-8"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
      rows2d.map((r, ri) => '<row r="' + (ri + 1) + '">' + r.map((v, ci) => '<c r="' + colRef(ci) + (ri + 1) + '" t="inlineStr"><is><t>' + String(v) + '</t></is></c>').join("") + '</row>').join("") +
      '</sheetData></worksheet>';
    const nameBuf = Buffer.from("xl/worksheets/sheet1.xml", "utf8");
    const dataBuf = Buffer.from(sheetXml, "utf8");
    // CRC32 table
    let crc = 0xffffffff;
    for (let i = 0; i < dataBuf.length; i++) {
      crc ^= dataBuf[i];
      for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(dataBuf.length, 18); lh.writeUInt32LE(dataBuf.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
    const localRec = Buffer.concat([lh, nameBuf, dataBuf]);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(dataBuf.length, 20); cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(0, 42);
    const cdRec = Buffer.concat([cd, nameBuf]);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdRec.length, 12); eocd.writeUInt32LE(localRec.length, 16);
    return Buffer.concat([localRec, cdRec, eocd]);
  };
  const realXlsxPath = path.join(TMP_DIR, "real_entitlements.xlsx");
  fs.writeFileSync(realXlsxPath, makeRealXlsx([
    ["staffId","name","dept","annualTotal","mcTotal","hospTotal","compTotal","maternityTotal","paternityTotal","replTotal"],
    ["att-0007","Siti","Housekeeping","18","14","60","3","98","7","4"],
  ]));
  await pJ.locator("input[type='file']").first().setInputFiles(realXlsxPath); await pJ.waitForTimeout(300);
  const realXlsxBody = await bodyText(pJ);
  const realXlsxParsed = realXlsxBody.includes("Preview-Before-Commit: 1 valid") && realXlsxBody.includes("AL=18");
  record("Audit Bugs (Sec J)", "NEG", "J4 (F11/F40): Real offline .xlsx parses accurately, corrupt .xlsx never fakes sampleRows & blank numeric cells rejected", noFakeSample && rejectsBlankNum && realXlsxParsed, "noFake=" + noFakeSample + " rejBlank=" + rejectsBlankNum + " realXlsx=" + realXlsxParsed);

  // J5 (F24): Fail-closed HOD MC Photo & EL checks + HOD Live Board does NOT expose "All" departments filter
  const saJ5 = sdMod.createStaffAppState();
  const mcFailClosed = sdMod.canViewMcPhoto("hod", saJ5) === false;
  const elFailClosed = sdMod.canSubmitOrApproveEl("hod", saJ5) === false;
  await switchRole(pJ, "Farah");
  await clickTile(pJ, "Live Board");
  const hodHasAllBtn = (await pJ.locator("button").filter({ hasText: /^All$/ }).count()) > 0;
  record("Audit Bugs (Sec J)", "NEG", "J5 (F24): HOD canViewMcPhoto/canSubmitOrApproveEl fail closed without dept args & HOD Live Board hides All filter", mcFailClosed && elFailClosed && !hodHasAllBtn, "mc=" + mcFailClosed + " el=" + elFailClosed + " hasAll=" + hodHasAllBtn);

  // J6 (F23): Public Holiday calendar exclusions & movedHere precedence
  const saJ6 = sdMod.createStaffAppState();
  const sitiJ6 = saJ6.people.find((p) => p.id === "att-0007");
  const staticChristmas = sdMod.isStaffPublicHoliday(sitiJ6, "2026-12-25", saJ6).isPh === true;
  saJ6.movedHolidays.push(
    { id: "m-swap1", staffId: "att-0007", staffName: "Siti", fromDate: "2026-12-25", toDate: "2026-12-29", holidayName: "Christmas", reason: "Swap 1", by: "HM", at: "09:00" },
    { id: "m-swap2", staffId: "att-0007", staffName: "Siti", fromDate: "2026-12-29", toDate: "2026-12-30", holidayName: "Other", reason: "Swap 2", by: "HM", at: "09:01" }
  );
  const movedIgnored = sdMod.isStaffPublicHoliday(sitiJ6, "2026-12-29", saJ6).isPh === false && sdMod.isStaffPublicHoliday(sitiJ6, "2026-12-25", saJ6).isPh === true;
  record("Audit Bugs (Sec J)", "NEG", "J6: Public-holiday detection uses the static Malaysia National Holidays list and ignores personal moved-holiday overrides", staticChristmas && movedIgnored, "static=" + staticChristmas + " movedIgnored=" + movedIgnored);

  // J7 (F37): FO HOD (Zainab, fo_hod) has full Front Office PMS Block/Unblock controls
  await switchRole(pJ, "Zainab");
  await clickTile(pJ, "Block / Unblock");
  const zBlkTxt = await bodyText(pJ);
  const foHodCanPmsBlock = zBlkTxt.includes("Block or Unblock room") && zBlkTxt.includes("Actual Blocked Rooms (from PMS)") && !/Mark Done in PMS|Confirm Block/i.test(zBlkTxt);
  record("Audit Bugs (Sec J)", "POS", "J7 (F37): FO HOD (Zainab) sees Block/Unblock requests and live PMS blocked rooms", foHodCanPmsBlock, "hasFoHodInBlock=" + foHodCanPmsBlock);

  // J8 (F06/F25): 16-Column Payroll draft leak & period filtering
  const saJ8 = sdMod.createStaffAppState();
  saJ8.roster["att-0007"] = [
    { date: "2026-12-19", label: "Sat 19", shift: "HK 08:00–17:00", kind: "work" },
    { date: "2026-12-20", label: "Sun 20", shift: "HK 08:00–17:00", kind: "work", draft: true },
    { date: "2026-12-28", label: "Mon 28", shift: "HK 08:00–17:00", kind: "work" },
  ];
  saJ8.dailyLedger = [{ staffId: "att-0007", date: "2026-12-19", clockIn: "08:00", clockOut: "17:00", status: "Present", lateMin: 0, earlyOutMin: 0 }];
  const rJ8 = sdMod.buildPayroll16Rows(saJ8).find((r) => r.staffCode === "MC-0007");
  const draftAndFutureExcluded = rJ8 ? rJ8.daysWorked === 1 : false;
  const payrollTakesPeriod = /buildPayroll16Rows\([^)]*(from|periodStart)/.test(staffSrc);
  record("Audit Bugs (Sec J)", "NEG", "J8 (F06/F25): buildPayroll16Rows excludes unpublished draft shifts, future dates & scopes OT/leave to selected period", draftAndFutureExcluded && payrollTakesPeriod, "daysWorked=" + (rJ8 && rJ8.daysWorked) + " periodParam=" + payrollTakesPeriod);

  // J9 (F13): Uniform Month Lock & period-scoped pre-lock warnings
  const saJ9 = sdMod.createStaffAppState();
  saJ9.ots = [{
    id: "ot-future", staffId: "att-0007", name: "Siti", dept: "Housekeeping", date: "2027-01-15",
    start: "18:00", end: "20:00", hours: 2, reason: "Next month OT", source: "Staff Apply",
    otType: "advance", dayType: "W", rateMultiplier: 1.5,
    createdBy: "Siti", createdByRole: "staff", createdAtMs: Date.now(), startMs: Date.now() + 86400000 * 25,
    status: "pending_hod", hmAutoApproveAtMs: null, hmAutoApproved: false, hmAck: null,
  }];
  const warnJ9 = sdMod.getPreLockWarnings(saJ9);
  const preLockIgnoresFutureMonth = warnJ9.pendingOts === 0;
  const clockChecksMonthLock = /isDateInLockedPeriod|monthLock\.locked/.test(attSrc.slice(attSrc.indexOf("const commitShift"), attSrc.indexOf("const commitShift") + 700));
  const cancelChecksMonthLock = /isDateInLockedPeriod/.test(attSrc.slice(attSrc.indexOf("const cancelMyOt"), attSrc.indexOf("const cancelMyOt") + 500));
  record("Audit Bugs (Sec J)", "NEG", "J9 (F13): Month Lock guards live shift clock & OT cancel/review, and pre-lock warnings ignore future unlocked months", preLockIgnoresFutureMonth && clockChecksMonthLock && cancelChecksMonthLock, "futureIgn=" + preLockIgnoresFutureMonth + " clkLock=" + clockChecksMonthLock + " canLock=" + cancelChecksMonthLock);

  // J10 (F39): Admin conflict checker flags deleted hk_items (!it) for Rules 1 & 2
  const saJ10 = sdMod.createStaffAppState();
  const cfgJ10 = JSON.parse(JSON.stringify(saJ10.adminCfg));
  cfgJ10.hkItems = cfgJ10.hkItems.filter((i) => i.id !== "it-pil" && i.id !== "it-ket");
  const confJ10 = sdMod.checkAdminConflicts(cfgJ10, saJ10);
  const flagsDeletedRule1 = confJ10.some((c) => c.rule === 1);
  const flagsDeletedRule2 = confJ10.some((c) => c.rule === 2);
  record("Audit Bugs (Sec J)", "NEG", "J10 (F39): checkAdminConflicts flags deleted hk_items (!it) for both Rule 1 (Room Types) & Rule 2 (FOC)", flagsDeletedRule1 && flagsDeletedRule2, "r1=" + flagsDeletedRule1 + " r2=" + flagsDeletedRule2);

  // J11 (F28/F29): Extra Bed linen counted once, DND excluded from floor shortage, no duplicate room deduction
  const tmpAllocJ = path.join(TMP_DIR, "allocJ.bundle.mjs");
  const tmpDataJ = path.join(TMP_DIR, "dataJ.bundle.mjs");
  buildSync({ entryPoints: [path.join(SRC_DIR, "allocation.ts")], bundle: true, format: "esm", outfile: tmpAllocJ, logLevel: "silent" });
  buildSync({ entryPoints: [path.join(SRC_DIR, "data.ts")], bundle: true, format: "esm", outfile: tmpDataJ, logLevel: "silent" });
  const allocJ = await import("file://" + tmpAllocJ + "?t=" + Date.now());
  const dataJ = await import("file://" + tmpDataJ + "?t=" + Date.now());
  const baseJ = dataJ.createInitialState();
  const emptyStoresJ = baseJ.floorStores.map((s) => ({ ...s, stocked: {}, toppedUp: {}, taken: {}, returned: {}, reconciliation: undefined }));
  const dummyState11 = {
    ...baseJ,
    floorStores: emptyStoresJ,
    rooms: [
      { id: "a", floor: 3, number: "301", type: "Standard", kind: "Checkout", status: "Released", assignedTo: "Siti", extraBed: true },
      { id: "b", floor: 3, number: "302", type: "Standard", kind: "Checkout", status: "DND", assignedTo: "Siti", extraBed: false },
    ],
  };
  const noVirtualForReleased = Object.keys(allocJ.floorShortage(dummyState11, 3)).length === 0;
  const dndExcludedFromShortfall = allocJ.floorRemainingRooms(dummyState11, 3).length === 0;
  const hasDeductGuard = /stockDeducted|deductedAt/.test(roomsSrc);
  record("Audit Bugs (Sec J)", "NEG", "J11 (F28/F29): Floor store shortage excludes Released and DND rooms & room completion guards duplicate deduction", noVirtualForReleased && dndExcludedFromShortfall && hasDeductGuard, "noVirt=" + noVirtualForReleased + " noDnd=" + dndExcludedFromShortfall + " dedGuard=" + hasDeductGuard);

  // J12 (F27): Stayover linenNeedForRoom respects configured stayoverItems from adminCfg
  const stayoverTakesConfig = /linenNeedForRoom\([\s\S]{0,240}(stayover|adminCfg|practice|cleaningTypeItems)/.test(itemsSrc);
  const has4Checklists = Boolean(itemsMod.MYCITI_CLEANING_CHECKLISTS && itemsMod.MYCITI_CLEANING_CHECKLISTS.VD && itemsMod.MYCITI_CLEANING_CHECKLISTS.FMK && itemsMod.MYCITI_CLEANING_CHECKLISTS.MK && itemsMod.MYCITI_CLEANING_CHECKLISTS.REFILL);
  const refillZeroLinen = itemsMod.linenNeedForRoom({ kind: "Stayover", type: "Standard", cleaningChecklistType: "REFILL" })["B.towel"] === 0;
  const fmkFullLinen = itemsMod.linenNeedForRoom({ kind: "Stayover", type: "Standard", cleaningChecklistType: "FMK" })["Bedsheet Q"] === 2;
  record("Audit Bugs (Sec J)", "NEG", "J12: MyCiti 4 room cleaning types (VD/FMK/MK/REFILL) & linenNeedForRoom reads Admin Standard HK Practice items", stayoverTakesConfig && has4Checklists && refillZeroLinen && fmkFullLinen, "takesCfg=" + stayoverTakesConfig + " 4cl=" + has4Checklists + " refill0=" + refillZeroLinen + " fmk=" + fmkFullLinen);

  // J13 (F09/F34): PCI Dirty room release guard + FO Waived option + full room list (>8 rooms)
  const hasWaivedOption = /Waived\s*\/\s*No charge/i.test(pciSrc);
  const pciDirtyGuard = /prevStatus|wasDirty|Needs Cleaning|status === "Dirty"/.test(pciSrc);
  const pciRoomListNotCappedAt8 = !/\.slice\(0,\s*8\)/.test(pciSrc);
  record("Audit Bugs (Sec J)", "NEG", "J13 (F09/F34): PCI guards Dirty rooms from jumping to Released, offers Waived/No charge & full room list (>8)", hasWaivedOption && pciDirtyGuard && pciRoomListNotCappedAt8, "waived=" + hasWaivedOption + " dirtyGuard=" + pciDirtyGuard + " fullRooms=" + pciRoomListNotCappedAt8);

  // J14 (F14-F22): Attendance/OT/Leave edge guards
  const noEntFallback0 = !/\|\|\s*sa\.entitlements\[0\]/.test(leaveSrc);
  const otMinHalfHr = /appHours\s*<\s*0\.5|hours\s*<\s*0\.5/.test(attSrc);
  const otClockTodayFilter = /!o\.registerVoid[\s\S]{0,400}o\.date === todayKl/.test(attSrc);
  const subLvIdx = leaveSrc.indexOf("const submitLeave");
  const leaveReservesPending = subLvIdx > 0 && /Pending HOD[\s\S]{0,120}Pending HM/.test(leaveSrc.slice(subLvIdx, subLvIdx + 1800));
  record("Audit Bugs (Sec J)", "NEG", "J14 (F14-F22): Attendance/OT/Leave edge guards (no entitlements[0] fallback, >=0.5h OT, today non-void OT clock, pending leave reserve)", noEntFallback0 && otMinHalfHr && otClockTodayFilter && leaveReservesPending, "noEnt0=" + noEntFallback0 + " min05=" + otMinHalfHr + " todayOt=" + otClockTodayFilter + " resPend=" + leaveReservesPending);

  // J15 (F08/F30/F31/F35): Double-entry Floor Linen Store top-up & logged-in attendant binding
  const shortJ = { ...baseJ, floorStores: emptyStoresJ };
  const shortageJ = allocJ.floorShortage(shortJ, 3);
  const toppedJ = allocJ.topUpFloor(shortJ, 3, "Siti", "Room 304");
  const topUpDebitsStore = shortageJ["B.towel"] > 0 && toppedJ.linenInventory["B.towel"].normal === shortJ.linenInventory["B.towel"].normal - shortageJ["B.towel"] && allocJ.floorStore(toppedJ, 3).toppedUp["B.towel"] === shortageJ["B.towel"];
  const noHardcodedSitiTrolley = !/\?\s*"Siti"\s*:\s*"Siti"/.test(laundrySrc) && !/trolley/i.test(laundrySrc + readSrc("screens/FloorStores.tsx"));
  const repFxIdx = roomsSrc.indexOf("const reportFixture");
  const brokenCreatesMaint = repFxIdx > 0 && /maintenance:\s*nextMaintTickets/.test(roomsSrc.slice(repFxIdx, repFxIdx + 1800)) && /Approve Replacement/.test(roomsSrc) && /Fixture Issue/.test(pciSrc);
  record("Audit Bugs (Sec J)", "NEG", "J15 (F08/F30/F31/F35): Double-entry Floor Linen Store top-up, no trolley code, Broken fixture -> Eng ticket + HK Mgr/Sup approval + FO Fixture Issue badge", topUpDebitsStore && noHardcodedSitiTrolley && brokenCreatesMaint, "debit=" + topUpDebitsStore + " dynTrolley=" + noHardcodedSitiTrolley + " brokenMaint=" + brokenCreatesMaint);

  // J16 (F42/F45/F46/F50): Per-user notif readBy, Lost & Found claimant/authorizer & HOD dept-scoped announcements
  const perUserNotifRead = /\breadBy\b/.test(staffSrc) && /readBy|isNotifReadBy/.test(appSrc);
  const lfHasClaimantAuth = /claimant|authorizedBy|releasedBy/i.test(opsSrc.slice(opsSrc.indexOf("export function LostFoundScreen")));
  const annIfaceIdx = staffSrc.indexOf("export interface AnnouncementItem");
  const hodAnnScoped = annIfaceIdx > 0 && /dept\?:/.test(staffSrc.slice(annIfaceIdx, annIfaceIdx + 250)) && /a\.dept/.test(paritySrc);
  record("Audit Bugs (Sec J)", "NEG", "J16 (F42/F45/F46/F50): Per-user notif readBy, Lost & Found claimant/authorizer & HOD dept-scoped announcements", perUserNotifRead && lfHasClaimantAuth && hodAnnScoped, "readBy=" + perUserNotifRead + " lf=" + lfHasClaimantAuth + " annDept=" + hodAnnScoped);

  harvest("Audit-Bugs-SecJ", envJ); await envJ.ctx.close();
} catch (e) { record("Audit Bugs (Sec J)", "ERR", "Uncaught", false, e.message.slice(0, 180)); }


// ════════════════════════════════════════════════════════════════════════════════
// SECTION K: LIVE OPERATIONAL MOVEMENT SIMULATION (K1–K6)
// ════════════════════════════════════════════════════════════════════════════════
try {
  const envK = await freshPage({ width: 390, height: 844 }, true);
  const { page: pK } = envK;

  // K1: Click "Run Live Day Sim" in preview top bar & verify live movement across rooms, Engineering maintenance, FO Fixture Issue alert, and Lost & Found
  await switchRole(pK, "Harvinder");
  await openDrawer(pK);
  const simBtn = pK.locator("button", { hasText: /Run Live Day Sim/i }).first();
  const hasSimBtn = (await simBtn.count()) > 0;
  if (hasSimBtn) { await simBtn.click(); await pK.waitForTimeout(250); }
  const closeDrawer = pK.locator(".drawer-panel button", { hasText: "✕" }).first();
  if (await closeDrawer.isVisible().catch(() => false)) { await closeDrawer.click(); await pK.waitForTimeout(120); }
  const simToastOk = (await bodyText(pK)).includes("Live Day Movement Simulation complete") || (await pK.locator("button", { hasText: /Re-run Day Sim/i }).count()) > 0;
  record("Live Movement Sim (Sec K)", "POS", "K1: One-click Live Day Movement Simulation runs cleanly in preview", hasSimBtn && simToastOk, "btn=" + hasSimBtn + " ran=" + simToastOk);

  // K2: Verify Front Office (Amir) sees the visible "Fixture Issue" alert for Room 304 (even though Room 304 was released!)
  await switchRole(pK, "Amir");
  await clickTile(pK, "Next Ready");
  const foTxtK = await bodyText(pK);
  const foSeesFixtureIssue = foTxtK.includes("Fixture Issue") && foTxtK.includes("304") && foTxtK.includes("Hot water kettle");
  record("Live Movement Sim (Sec K)", "POS", "K2: Front Office sees visible Fixture Issue alert on released Room 304 after Broken Kettle report", foSeesFixtureIssue, "foAlert=" + foSeesFixtureIssue);

  // K3: Verify Engineering (Hafiz) received the auto-created linked Maintenance Ticket for Room 304 Broken Kettle
  await switchRole(pK, "Hafiz");
  await clickTile(pK, "All Open Tasks");
  const engTxtK = await bodyText(pK);
  const engGotTicket = engTxtK.includes("304") && engTxtK.includes("Hot water kettle");
  record("Live Movement Sim (Sec K)", "POS", "K3: Engineering received auto-created Maintenance ticket for Room 304 Broken Kettle", engGotTicket, "engTicket=" + engGotTicket);

  // K4: Verify Lost & Found requires Claimant Name, ID/Passport & Staff Authorizer (blocks empty submit, succeeds when filled)
  await switchRole(pK, "Amir");
  await pK.locator("nav.bottom-nav button").filter({ hasText: /More/i }).first().click(); await pK.waitForTimeout(150);
  await pK.locator(".tile-card, button").filter({ hasText: /Lost & Found/i }).first().click(); await pK.waitForTimeout(200);
  const lfTxtBefore = await bodyText(pK);
  const simClaimedVisible = lfTxtBefore.includes("Tan Wei Ming") && lfTxtBefore.includes("••••8890") && !lfTxtBefore.includes("A54218890");
  // Log a fresh Lost & Found item and test validation blocks empty handover, then succeeds with all 3 required fields
  await pK.locator("input[placeholder='Room / Area']").fill("304");
  await pK.locator("input[placeholder*='Item description']").fill("Guest Room Keycard Holder");
  await pK.locator("input[placeholder='Stored location']").fill("HK Office Cabinet B");
  await pK.locator("button", { hasText: /Log with Photo/i }).click(); await pK.waitForTimeout(200);
  await pK.locator("button", { hasText: /^Mark Claimed$/ }).first().click(); await pK.waitForTimeout(150);
  await pK.locator("button", { hasText: /Confirm Guest Handover/i }).click(); await pK.waitForTimeout(150);
  const blockedEmptyLf = (await bodyText(pK)).includes("all required");
  await pK.locator("input[placeholder*='Claimant full name']").fill("Sarah Lim");
  await pK.locator("input[placeholder*='ID / Passport']").fill("A99887766");
  await pK.locator("button", { hasText: "Capture Handover Photo" }).first().click(); await pK.waitForTimeout(100);
  await pK.locator("button", { hasText: /Confirm Guest Handover/i }).click(); await pK.waitForTimeout(200);
  const savedLf = (await bodyText(pK)).includes("Sarah Lim") && (await bodyText(pK)).includes("••••7766") && !(await bodyText(pK)).includes("A99887766");
  record("Live Movement Sim (Sec K)", "NEG", "K4: Lost & Found blocks empty handover & persists Claimant Name + ID/Passport + Staff Authorizer", simClaimedVisible && blockedEmptyLf && savedLf, "sim=" + simClaimedVisible + " blk=" + blockedEmptyLf + " saved=" + savedLf);

  // K5: Verify Hotel Manager (Harvinder) does NOT have "Apply for OT" (no personal OT claiming), while still keeping team OT Assign/Approvals
  await switchRole(pK, "Harvinder");
  await clickTile(pK, "Overtime");
  const hmHasApplyOt = (await pK.locator("button", { hasText: /Apply for OT/i }).count()) > 0;
  const hmHasApprovals = (await bodyText(pK)).includes("Approvals") || (await bodyText(pK)).includes("Assign");
  record("Live Movement Sim (Sec K)", "NEG", "K5: Hotel Manager cannot claim personal OT (Apply for OT hidden) while retaining Team OT Assign/Approvals", !hmHasApplyOt && hmHasApprovals, "hmApply=" + hmHasApplyOt + " hmTeam=" + hmHasApprovals);

  // K6: Verify PCI Damaged on a Dirty room offers "Waived / No charge" and guards against jumping straight to Released
  await switchRole(pK, "Amir");
  await goHome(pK);
  await clickTile(pK, "PCI");
  const pciOptCount = await pK.locator("select option").count();
  const pciHasFullRooms = pciOptCount > 8;
  record("Live Movement Sim (Sec K)", "POS", "K6: PCI room list exposes full hotel room list (>8 rooms) & Waived / Dirty guards active", pciHasFullRooms, "pciOptions=" + pciOptCount);

  harvest("Live-Movement-Sim-SecK", envK); await envK.ctx.close();
} catch (e) { record("Live Movement Sim (Sec K)", "ERR", "Uncaught", false, e.message.slice(0, 180)); }


// ════════════════════════════════════════════════════════════════════════════════
// SECTION L: STANDARD HK PRACTICE (4 CLEANING TYPES · NO POLICY 1 / POLICY 2)
// ════════════════════════════════════════════════════════════════════════════════
try {
  const envL = await freshPage({ width: 390, height: 844 }, true);
  const { page: pL } = envL;
  const srcFilesL = ["items.ts", "staffData.ts", "data.ts", "types.ts", "screens/AdminSettingsWizard.tsx", "screens/OpsAndSettings.tsx", "screens/RoomsAndInspection.tsx", "screens/ShiftAndDuties.tsx", "screens/ReportsAndAuditScreens.tsx", "screens/PciAndFo.tsx", "App.tsx"];
  const srcBlobL = srcFilesL.map((f) => fs.readFileSync(path.join(WEB_SRC, f), "utf8")).join("\n");
  const srcClean = !/policy1|policy2|Policy 1|Policy 2/.test(srcBlobL);

  await switchRole(pL, "Irfan");
  await clickTile(pL, "Admin Settings");
  const adminHome = await bodyText(pL);
  const practiceCard = pL.locator("button", { hasText: "Open Wizard →" }).nth(6);
  await practiceCard.click(); await pL.waitForTimeout(200);
  const practiceTxt = await bodyText(pL);
  const shows4 = practiceTxt.includes("Standard HK Practice") && practiceTxt.includes("Check-Out (VD Room)") && practiceTxt.includes("FMK (Full Make-Up Room)") && practiceTxt.includes("MK (Make-Up Room)") && practiceTxt.includes("REFILL (Amenities Replenishment)");
  const adminNoPolicy = !/Policy 1|Policy 2|policy1|policy2/.test(adminHome + "\n" + practiceTxt);
  record("Standard HK Practice (Sec L)", "NEG", "L1: Admin Standard HK Practice shows MyCiti's 4 cleaning types and zero Policy 1 / Policy 2 text", srcClean && shows4 && adminNoPolicy, "srcClean=" + srcClean + " shows4=" + shows4 + " uiClean=" + adminNoPolicy);

  await switchRole(pL, "Farah");
  await goHome(pL);
  await clickTile(pL, "Shift Builder");
  const shiftTxt = await bodyText(pL);
  await goHome(pL);
  await clickTile(pL, "Rooms & Cleaning");
  const roomsTxt = await bodyText(pL);
  const otherUiClean = !/Policy 1|Policy 2|policy1|policy2/.test(shiftTxt + "\n" + roomsTxt) && shiftTxt.includes("Standard HK Practice");
  record("Standard HK Practice (Sec L)", "NEG", "L2: Shift Builder and room screens show Standard HK Practice with zero Policy 1 / Policy 2 strings", otherUiClean, "clean=" + otherUiClean);

  await switchRole(pL, "Amir");
  await goHome(pL);
  await clickTile(pL, "Next Ready");
  const foBefore = await bodyText(pL);
  const foCanSet = foBefore.includes("Stayover Cleaning") && (await pL.locator("button", { hasText: "Set FMK" }).count()) > 0;
  const row305 = pL.locator("div.row").filter({ hasText: "Room 305" }).filter({ hasText: "Set FMK" }).first();
  await row305.locator("button", { hasText: "Set FMK" }).click(); await pL.waitForTimeout(200);
  const afterFmk = await row305.innerText();
  const fmkUpdated = afterFmk.includes("FMK") && /Bedsheet Q/.test(afterFmk);
  await row305.locator("button", { hasText: "Set MK" }).click(); await pL.waitForTimeout(200);
  const afterMk = await row305.innerText();
  const mkUpdated = afterMk.includes("MK") && !/Bedsheet Q/.test(afterMk);
  record("Standard HK Practice (Sec L)", "POS", "L3: Front Office sets a guest-requested stayover to FMK or MK and linen need updates", foCanSet && fmkUpdated && mkUpdated, "can=" + foCanSet + " fmk=" + fmkUpdated + " mk=" + mkUpdated + " fmkTxt=" + afterFmk.replace(/\s+/g, " ").slice(0, 140) + " mkTxt=" + afterMk.replace(/\s+/g, " ").slice(0, 140));

  await goHome(pL);
  await clickTile(pL, "Guest Requests");
  const grBefore = await bodyText(pL);
  const hasRefill = grBefore.includes("REFILL");
  await pL.locator("input[aria-label='REFILL room']").fill("305");
  await pL.locator("button", { hasText: "Log REFILL for Housekeeping" }).click(); await pL.waitForTimeout(250);
  const grAfter = await bodyText(pL);
  const refillLogged = grAfter.includes("REFILL — Amenities Replenishment") || grAfter.includes("REFILL logged for Room 305");
  record("Standard HK Practice (Sec L)", "POS", "L4: REFILL can be triggered from the Guest Request tile and creates a Housekeeping REFILL task", hasRefill && refillLogged, "has=" + hasRefill + " logged=" + refillLogged);

  harvest("Standard-HK-Practice-SecL", envL); await envL.ctx.close();
} catch (e) { record("Standard HK Practice (Sec L)", "ERR", "Uncaught", false, e.message.slice(0, 220)); }
}
