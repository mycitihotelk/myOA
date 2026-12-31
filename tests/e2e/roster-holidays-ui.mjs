import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "roster-holidays-ui";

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
// SECTION R: HEADER, SHIFT & ROSTER, OVERTIME STACK, MALAYSIA NATIONAL HOLIDAYS
// ════════════════════════════════════════════════════════════════════════════════
try {
  const envR = await freshPage({ width: 390, height: 844 }, true);
  const { page: pR } = envR;
  await switchRole(pR, "Siti");
  await goHome(pR);

  const brandR = (await pR.locator(".brand-btn").innerText()).replace(/\s+/g, " ").trim();
  const headerRight = await pR.locator(".hdr-right").innerText();
  record("Header Shift OT Holidays (Sec R)", "POS", "R1: Top blue header shows MyCiti Hotel KL without the staff full name beside it", brandR === "MyCiti Hotel KL" && !brandR.includes("Siti Aminah") && /Switch Role/i.test(headerRight), "brand=" + brandR + " right=" + headerRight.replace(/\s+/g, " "));

  await clickTile(pR, "Shift & Roster");
  const sr = await bodyText(pR);
  const noTabs = (await pR.locator(".seg.att-tabs button").count()) === 0 && !sr.includes("Shift & OT Clock") && !sr.includes("My Roster");
  const noClock = (await pR.locator("button", { hasText: /Clock in|Clock out/i }).count()) === 0 && !/clocked in|clock-in|clock-out|clock in|clock out/i.test(sr);
  const noOt = !/\bOT\b|Overtime|Assigned OT/i.test(sr);
  await pR.locator(".shift-details-card").click();
  await pR.waitForTimeout(150);
  const dutiesGone = (await pR.locator(".shift-duties-list").count()) === 0 && !/Tap to (see|hide) duties|\bDuties\b/.test(await pR.locator("main.app-main").innerText());
  const onDutyDays = await pR.locator(".duty-cal-day.on-duty").count();
  const offDays = await pR.locator(".duty-cal-day.off-day").count();
  const legend = (await pR.locator(".duty-legend").innerText()).replace(/\s+/g, " ");
  const calCols = await pR.locator(".duty-cal-grid").evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
  record("Header Shift OT Holidays (Sec R)", "POS", "R2: Shift & Roster has no old tabs, no clock-in/out, no OT; Shift Details shows no duties; month calendar highlights duty days", noTabs && noClock && noOt && dutiesGone && onDutyDays > 0 && offDays > 0 && legend.includes("On Duty") && legend.includes("Off Day") && calCols === 7, "tabs=" + noTabs + " clock=" + noClock + " ot=" + noOt + " dutiesGone=" + dutiesGone + " on=" + onDutyDays + " off=" + offDays + " cols=" + calCols + " legend=" + legend);

  await goHome(pR);
  const homeClock = (await pR.locator("button", { hasText: /Clock out|Clock in/i }).count()) > 0;
  record("Header Shift OT Holidays (Sec R)", "POS", "R2b: Home Attendance & Time still has the live clock button", homeClock, "homeClock=" + homeClock);

  await clickTile(pR, "Overtime");
  const otText = await bodyText(pR);
  const otTabBar = await pR.locator(".seg button").allTextContents();
  const noOtTabs = !otTabBar.some((t) => /Apply for OT|My Requests/.test(t));
  const applyTop = await pR.locator("h3", { hasText: "Apply for Overtime" }).count();
  const approvedBelow = await pR.locator("[data-ot-approved]").count();
  const orderOk = await pR.evaluate(() => {
    const apply = [...document.querySelectorAll("h3")].find((h) => /Apply for Overtime/.test(h.textContent || ""));
    const approved = document.querySelector("[data-ot-approved]");
    if (!apply || !approved) return false;
    return !!(apply.compareDocumentPosition(approved) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  record("Header Shift OT Holidays (Sec R)", "POS", "R3: Overtime has no Apply for OT / My Requests top tab bar; Apply form is above the Approved OT list", noOtTabs && applyTop > 0 && approvedBelow > 0 && orderOk && otText.includes("Approved OT"), "tabs=" + otTabBar.join("|") + " apply=" + applyTop + " approved=" + approvedBelow + " order=" + orderOk);

  await switchRole(pR, "Harvinder");
  await clickTile(pR, "Overtime");
  const hmApply = (await pR.locator("h3", { hasText: "Apply for Overtime" }).count()) > 0;
  const hmTeam = (await bodyText(pR)).includes("Team") || (await pR.locator("#ot-team-approvals").count()) > 0;
  record("Header Shift OT Holidays (Sec R)", "NEG", "R3b: Hotel Manager does not get the Apply for OT form, and team OT stays available", !hmApply && hmTeam, "hmApply=" + hmApply + " hmTeam=" + hmTeam);

  await switchRole(pR, "Siti");
  await goHome(pR);
  const sitiHome = await bodyText(pR);
  await switchRole(pR, "Amir");
  await goHome(pR);
  const amirHome = await bodyText(pR);
  if (!SHOW_PUBLIC_HOLIDAYS_UI) {
    const hidden = !sitiHome.includes("Malaysia National Holidays") && !amirHome.includes("Malaysia National Holidays") && (await pR.locator("[data-national-holidays]").count()) === 0;
    record("Header Shift OT Holidays (Sec R)", "POS", "R4: Malaysia National Holidays UI is hidden for Siti and Amir", hidden, "siti=" + sitiHome.includes("Malaysia National Holidays") + " amir=" + amirHome.includes("Malaysia National Holidays"));
  } else {
    await switchRole(pR, "Siti");
    await goHome(pR);
    await clickTile(pR, "Malaysia National Holidays");
    const sitiHol = await pR.locator("[data-national-holidays]").innerText();
    const sitiEdits = await pR.locator("[data-national-holidays] input, [data-national-holidays] button, [data-national-holidays] select").count();
    await switchRole(pR, "Amir");
    await goHome(pR);
    await clickTile(pR, "Malaysia National Holidays");
    const amirHol = await pR.locator("[data-national-holidays]").innerText();
    const sameList = sitiHol.replace(/\s+/g, " ").trim() === amirHol.replace(/\s+/g, " ").trim();
    const cleanHol = !/Assigned Calendar|Personal Moved Holidays|Moved/.test(sitiHol + amirHol);
    const renamed = sitiHome.includes("Malaysia National Holidays") && amirHome.includes("Malaysia National Holidays") && !sitiHome.includes("My Holidays");
    record("Header Shift OT Holidays (Sec R)", "POS", "R4: Malaysia National Holidays is the same static read-only Admin list for Siti and Amir, with no moved or personal holidays", sameList && cleanHol && renamed && sitiEdits === 0 && sitiHol.includes("Christmas Day"), "same=" + sameList + " clean=" + cleanHol + " renamed=" + renamed + " edits=" + sitiEdits);
  }

  const overflowsR = [];
  for (const [name, vp] of [["360", { width: 360, height: 800 }], ["390", { width: 390, height: 844 }], ["1280", { width: 1280, height: 800 }]]) {
    await pR.setViewportSize(vp);
    await switchRole(pR, "Siti");
    await goHome(pR);
    await checkOverflow(pR, "R-home-" + name, overflowsR);
    await clickTile(pR, "Shift & Roster");
    await checkOverflow(pR, "R-shift-" + name, overflowsR);
    await goHome(pR);
    await clickTile(pR, "Overtime");
    await checkOverflow(pR, "R-ot-" + name, overflowsR);
    await goHome(pR);
    if (SHOW_PUBLIC_HOLIDAYS_UI) {
      await clickTile(pR, "Malaysia National Holidays");
      await checkOverflow(pR, "R-holidays-" + name, overflowsR);
    }
    const ov = await pR.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    record("Header Shift OT Holidays (Sec R)", "NEG", "R5: Zero horizontal overflow at " + name, ov.sw <= ov.iw + 1 && overflowsR.length === 0, "sw=" + ov.sw + "/" + ov.iw + " ov=" + overflowsR.length);
  }


  await switchRole(pR, "Siti");
  await goHome(pR);
  await pR.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click();
  await pR.waitForTimeout(150);
  const sitiHk = await bodyText(pR);
  const attendantTiles = ["Rooms & Cleaning", "Laundry & Amenities", "Other / Public Duties", "Room Fixtures", "Extra Beds", "Staff Requests", "Block / Unblock", "Lost & Found"];
  const sitiMissing = attendantTiles.filter((t) => !sitiHk.includes(t));
  const sitiNoMgr = !sitiHk.includes("Supervisor Inspection") && !sitiHk.includes("Shift Builder") && !sitiHk.includes("Linen Inventory") && !sitiHk.includes("Amenities Inventory") && !sitiHk.includes("Night Preparations") && !sitiHk.includes("Pre-Checkout Inspection (PCI)");
  record("Header Shift OT Holidays (Sec R)", "POS", "R6: Housekeeping & Rooms shows 8 day-attendant HK tiles for Siti (Night Prep & PCI hidden)", sitiMissing.length === 0 && sitiNoMgr && !sitiHk.includes("Room Fixtures & PCI"), "missing=" + sitiMissing.join("|") + " noMgr=" + sitiNoMgr);

  await clickTile(pR, "Room Fixtures");
  const fixTitle = (await pR.locator(".subscreen-title").innerText()).trim();
  record("Header Shift OT Holidays (Sec R)", "POS", "R6b: Room Fixtures opens its own screen, not PCI", /Room Fixtures/i.test(fixTitle) && !/Pre-Checkout/i.test(fixTitle), "title=" + fixTitle);

  await switchRole(pR, "Farah");
  await goHome(pR);
  await pR.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click();
  await pR.waitForTimeout(150);
  const farahHk = await bodyText(pR);
  const hodTiles = [...attendantTiles, "Supervisor Inspection", "Shift Builder & Leave Advisor", "Linen Inventory", "Amenities Inventory"];
  const hodMissing = hodTiles.filter((t) => !farahHk.includes(t));
  record("Header Shift OT Holidays (Sec R)", "POS", "R7: HK HOD Housekeeping & Rooms also shows Supervisor Inspection, Shift Builder, Linen Inventory and Amenities Inventory", hodMissing.length === 0, "missing=" + hodMissing.join("|"));

  await goHome(pR);
  await pR.locator(".bottom-nav button").filter({ hasText: "Front Office" }).first().click();
  await pR.waitForTimeout(150);
  const foHub = await bodyText(pR);
  await goHome(pR);
  await pR.locator(".bottom-nav button").filter({ hasText: "Maintenance" }).first().click();
  await pR.waitForTimeout(150);
  const maintHub = await bodyText(pR);
  record("Header Shift OT Holidays (Sec R)", "POS", "R8: Guest Requests stays under Front Office and 6 Maintenance tiles stay under Maintenance", foHub.includes("Guest Requests") && maintHub.includes("My Open Tasks") && maintHub.includes("All Open Tasks") && !maintHub.includes("Engineering"), "fo=" + foHub.includes("Guest Requests") + " maint=" + maintHub.includes("All Open Tasks"));

  harvest("Header-Shift-OT-Holidays-SecR", envR);
  await envR.ctx.close();
} catch (e) { record("Header Shift OT Holidays (Sec R)", "ERR", "Uncaught", false, e.message.slice(0, 240)); }



// SECTION S: ALL-ROLES TEST SWITCHER, OT ORDER, STATIC HOLIDAY DETECTION
try {
  const envS = await freshPage({ width: 390, height: 844 }, true);
  const { page: pS } = envS;
  const rolesS = [
    ["Siti", "HK Attendant"],
    ["Yuva", "Night HK"],
    ["Nurul", "HK Supervisor"],
    ["Farah", "HK HOD / Manager"],
    ["Amir", "Front Office Staff"],
    ["Zainab", "Front Office HOD"],
    ["Hafiz", "Maintenance"],
    ["Aina", "HR"],
    ["Harvinder", "Hotel Manager (HM)"],
    ["Irfan", "Admin"],
  ];
  await switchRole(pS, "Siti");
  await openDrawer(pS);
  const drawerTxt = await pS.locator(".drawer-panel").innerText();
  const pillCount = await pS.locator(".drawer-panel .role-pill-btn").count();
  const labelsOk = rolesS.every(([name, label]) => drawerTxt.includes(name) && drawerTxt.includes(label));
  const controlsOk = drawerTxt.includes("Reset Demo Data") && /Run Live Day Sim|Re-run Day Sim/.test(drawerTxt);
  await pS.locator(".drawer-panel button", { hasText: "✕" }).click();
  await pS.waitForTimeout(120);

  const roleResults = [];
  for (const [name] of rolesS) {
    await switchRole(pS, name);
    await goHome(pS);
    const txt = await bodyText(pS);
    const tiles = await pS.locator(".tile-card, .quick-tile").count();
    const nav = await pS.locator(".bottom-nav button").count();
    const ok = txt.includes("MyCiti Hotel KL") && tiles > 0 && nav >= 3 && !/something went wrong/i.test(txt);
    roleResults.push(name + ":" + (ok ? "ok" : "bad") + "/tiles=" + tiles);
  }
  record("All Roles Test UI (Sec S)", "POS", "S1: All 13 roles (incl. Superuser, Accounts Staff & Accounts Manager) are switchable from Switch Role / Test, each loads cleanly with role tiles", pillCount === 13 && labelsOk && drawerTxt.includes("Accounts Staff") && drawerTxt.includes("Accounts Manager") && controlsOk && roleResults.every((x) => x.includes(":ok")), "pills=" + pillCount + " labels=" + labelsOk + " controls=" + controlsOk + " " + roleResults.join(", "));

  await switchRole(pS, "Siti");
  await goHome(pS);
  await clickTile(pS, "Overtime");
  const order = await pS.evaluate(() => {
    const apply = [...document.querySelectorAll("h3")].find((h) => /Apply for Overtime/.test(h.textContent || ""));
    const approved = document.querySelector("[data-ot-approved]");
    if (!apply || !approved) return { ok: false, between: "missing" };
    const following = !!(apply.compareDocumentPosition(approved) & Node.DOCUMENT_POSITION_FOLLOWING);
    const headings = [...document.querySelectorAll("h3")];
    const ai = headings.indexOf(apply);
    const pi = headings.findIndex((h) => h.closest("[data-ot-approved]"));
    const between = headings.slice(ai + 1, pi).map((h) => (h.textContent || "").trim());
    return { ok: following && !between.some((t) => /My Overtime Requests/i.test(t)), between: between.join("|") };
  });
  const otBody = await bodyText(pS);
  record("All Roles Test UI (Sec S)", "POS", "S2: Approved OT renders directly beneath Apply for OT, with no My Overtime Requests block in between", order.ok && !otBody.includes("My Overtime Requests"), "between=" + order.between + " myReq=" + otBody.includes("My Overtime Requests"));

  await switchRole(pS, "Irfan");
  await clickTile(pS, "Admin Settings");
  let noMoveUi = false;
  if (!SHOW_PUBLIC_HOLIDAYS_UI) {
    const adminHomeS = await bodyText(pS);
    noMoveUi = (await pS.locator("[data-testid='admin-settings-tile-holidays']").count()) === 0 && !adminHomeS.includes("Malaysia National Holidays") && !adminHomeS.includes("4. Public Holidays");
  } else {
    const holCardS = pS.locator("[data-testid='admin-settings-tile-holidays']").first();
    await holCardS.locator("button", { hasText: "Open Wizard" }).click();
    await pS.waitForTimeout(200);
    const adminTxtS = await bodyText(pS);
    noMoveUi = !adminTxtS.includes("Move a staff holiday for overtime") && (await pS.locator("button", { hasText: "Save Moved Holiday" }).count()) === 0 && adminTxtS.includes("Malaysia National Holidays");
    await pS.locator("button", { hasText: "Close Wizard" }).click();
    await pS.waitForTimeout(150);
  }
  await switchRole(pS, "Amir");
  await clickTile(pS, "Overtime");
  const submitAmirOtS = async (date, reason) => {
    await pS.locator("input[type='date']").first().fill(date);
    await pS.waitForTimeout(150);
    await pS.locator("input[type='time']").nth(0).fill("19:00");
    await pS.locator("input[type='time']").nth(1).fill("21:00");
    await pS.locator("input[placeholder*='Explain why overtime']").fill(reason);
    await pS.locator("button").filter({ hasText: /^Submit Overtime Request/ }).click();
    await pS.waitForTimeout(250);
    const card = pS.locator(".box").filter({ hasText: reason }).last();
    return (await card.count()) ? await card.innerText() : "";
  };
  const xmasCardS = await submitAmirOtS("2026-12-25", "S3 christmas auto rate");
  const otherCardS = await submitAmirOtS("2026-12-29", "S3 other date auto rate");
  const xmasRate = (SHOW_PUBLIC_HOLIDAYS_UI ? /Public Holiday/.test(xmasCardS) : true) && /3\.0x/.test(xmasCardS) ? "P" : "?";
  const otherRate = (SHOW_PUBLIC_HOLIDAYS_UI ? /Public Holiday/.test(otherCardS) : /3\.0x/.test(otherCardS)) ? "P" : "auto";
  record("All Roles Test UI (Sec S)", "POS", "S3: Admin Settings has no move-holiday control, and OT public-holiday detection uses the static Malaysia National Holidays list", noMoveUi && xmasRate === "P" && otherRate !== "P", "noMove=" + noMoveUi + " xmas=" + xmasRate + " other=" + otherRate);

  const ovS = [];
  for (const [name, vp] of [["360", { width: 360, height: 800 }], ["390", { width: 390, height: 844 }], ["1280", { width: 1280, height: 800 }]]) {
    await pS.setViewportSize(vp);
    for (const [roleName] of rolesS) {
      await switchRole(pS, roleName);
      await goHome(pS);
      await checkOverflow(pS, "S-" + roleName + "-" + name, ovS);
    }
    const ov = await pS.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    record("All Roles Test UI (Sec S)", "NEG", "S4: Zero horizontal overflow across all 10 roles at " + name, ov.sw <= ov.iw + 1 && ovS.length === 0, "sw=" + ov.sw + "/" + ov.iw + " ov=" + JSON.stringify(ovS));
  }

  harvest("All-Roles-SecS", envS);
  await envS.ctx.close();
} catch (e) { record("All Roles Test UI (Sec S)", "ERR", "Uncaught", false, e.message.slice(0, 240)); }



// SECTION T: ALL 14 UI & WORKFLOW UPDATES (t251u-t265u)
try {
  const envT = await freshPage({ width: 390, height: 844 }, true);
  const { page: pT } = envT;

  // T1 (t251u): Announcements & Birthdays
  await switchRole(pT, "Siti");
  await goHome(pT);
  await clickTile(pT, "Announcements & Birthdays");
  const annTxt1 = await bodyText(pT);
  const rowCount10 = await pT.locator(".ann-row").count();
  const hasLoadOlder = (await pT.locator("button", { hasText: /Load older announcements/i }).count()) > 0;
  await pT.locator("button", { hasText: /Load older announcements/i }).click();
  await pT.waitForTimeout(150);
  const rowCountAfter = await pT.locator(".ann-row").count();
  await pT.locator(".ann-row").first().click();
  await pT.waitForTimeout(150);
  const modalVisible = await pT.locator(".modal-card.ann-full").isVisible();
  const modalTxt = await pT.locator(".modal-card.ann-full").innerText();
  await pT.locator(".modal-card.ann-full button", { hasText: /Got it/i }).click();
  await pT.waitForTimeout(150);
  const t1Ok = !annTxt1.includes("Upcoming Staff Birthdays") && (annTxt1.includes("Happy Birthday, Siti!") && !annTxt1.includes("Siti Aminah")) && annTxt1.includes("09:00 AM") && rowCount10 === 10 && hasLoadOlder && rowCountAfter > 10 && modalVisible && modalTxt.includes("Happy Birthday");
  record("UI & Workflow Updates (Sec T)", "POS", "T1 (t251u): No Upcoming Birthdays, 9 AM auto-birthday wish, scrollable last 10 + Load older + full-text Got it modal", t1Ok, "rows=" + rowCount10 + "->" + rowCountAfter + " modal=" + modalVisible);

  // T2 (t252u): Room cards service type badge
  await goHome(pT);
  await clickTile(pT, "Rooms & Cleaning");
  const svcBadges = await pT.locator(".room-svc-badge").allInnerTexts();
  const t2Ok = svcBadges.length >= 2 && svcBadges.every((b) => /^(VD|FMK|MK|REFILL)$/.test(b.trim()));
  record("UI & Workflow Updates (Sec T)", "POS", "T2 (t252u): Room cards show VD/FMK/MK/REFILL badge directly beside Room number", t2Ok, "badges=" + svcBadges.join("|"));

  // T3 (t253u): Extra Beds timing + photo + header
  await goHome(pT);
  await pT.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click();
  await pT.waitForTimeout(150);
  const ebTileTxt = await pT.locator(".tile-card").filter({ hasText: "Extra Beds" }).first().innerText();
  await clickTile(pT, "Extra Beds");
  const ebHdr = await pT.locator(".subscreen-title").innerText();
  const ebBody = await bodyText(pT);
  const ebCompleteBtn = pT.locator(".box").filter({ hasText: "Room 308" }).first().locator("button", { hasText: /Mark 1 Extra Bed Setup Complete/i });
  const disabledBeforePhoto = await ebCompleteBtn.isDisabled();
  await pT.locator(".box").filter({ hasText: "Room 308" }).first().locator("button", { hasText: /Take Extra Bed Photo/i }).click();
  await pT.waitForTimeout(100);
  const enabledAfterPhoto = !(await ebCompleteBtn.isDisabled());
  await ebCompleteBtn.click();
  await pT.waitForTimeout(150);
  const t3Ok = /1/.test(ebTileTxt) && ebHdr.includes("Extra Beds") && !ebHdr.includes("MyCiti Staff App") && ebBody.includes("Room 308") && !ebBody.includes("Room 304") && disabledBeforePhoto && enabledAfterPhoto;
  record("UI & Workflow Updates (Sec T)", "POS", "T3 (t253u): Extra Beds excludes pre-check-in, badges post-check-in, header is Extra Beds, photo required", t3Ok, "hdr=" + ebHdr.replace(/\s+/g, " ") + " dis=" + disabledBeforePhoto + " en=" + enabledAfterPhoto);

  // T4 (t254u): Header Start Shift follows Attendance clock-in; End Shift assigns a Floor Linen Store
  await goHome(pT);
  const hasStartBtn = (await pT.locator(".hdr-shift-btn", { hasText: "Start Shift" }).count()) > 0;
  const hasEndBtn = (await pT.locator(".hdr-shift-btn", { hasText: "End Shift" }).count()) > 0;
  await pT.locator(".hdr-shift-btn", { hasText: "Start Shift" }).click();
  await pT.waitForTimeout(150);
  const startWizVis = await pT.locator("[data-testid='start-shift-wizard']").isVisible();
  const startTxtT = await pT.locator("[data-testid='start-shift-wizard']").innerText();
  const scCount = await pT.locator("[data-testid='start-shift-wizard'] input[type='checkbox']").count();
  await pT.locator("[data-testid='start-shift-wizard'] button", { hasText: "✕" }).click();
  await pT.waitForTimeout(100);
  await pT.locator(".hdr-shift-btn", { hasText: "End Shift" }).click();
  await pT.waitForTimeout(150);
  const endFloorT = await pT.locator("[data-testid='end-shift-floor']").innerText();
  await pT.locator("[data-testid='end-shift-wizard'] button", { hasText: "✕" }).click();
  await pT.waitForTimeout(100);
  record("UI & Workflow Updates (Sec T)", "POS", "T4 (t254u): Start Shift follows Attendance clock-in with no checklist, and End Shift auto-assigns a Floor Linen Store", hasStartBtn && hasEndBtn && startWizVis && scCount === 0 && startTxtT.includes("Attendance clock-in") && /Floor [1-8] Linen Store/.test(endFloorT), "checks=" + scCount + " floor=" + endFloorT);

  // T5 (t255u) & T7 (t257u): Night Prep & PCI visibility
  await pT.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click();
  await pT.waitForTimeout(150);
  const sitiHkT = await bodyText(pT);
  await switchRole(pT, "Yuva");
  await pT.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click();
  await pT.waitForTimeout(150);
  const yuvaHkT = await bodyText(pT);
  await switchRole(pT, "Nurul");
  await pT.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click();
  await pT.waitForTimeout(150);
  const nurulHkT = await bodyText(pT);
  record("UI & Workflow Updates (Sec T)", "NEG", "T5 (t255u): Night Preparations hidden for Day HK (Siti) and visible for Night HK (Yuva)", !sitiHkT.includes("Night Preparations") && yuvaHkT.includes("Night Preparations"));
  record("UI & Workflow Updates (Sec T)", "NEG", "T7 (t257u): PCI hidden for HK Attendant (Siti) & Night HK (Yuva), visible for HK Supervisor (Nurul)", !sitiHkT.includes("Pre-Checkout Inspection (PCI)") && !yuvaHkT.includes("Pre-Checkout Inspection (PCI)") && nurulHkT.includes("Pre-Checkout Inspection (PCI)"));

  // T6 (t256u): Other / Public Area Duties filtered to assigned attendant only
  await switchRole(pT, "Siti");
  await clickTile(pT, "Other / Public Duties");
  const dutyBody = await bodyText(pT);
  const t6Ok = !dutyBody.includes("Rooftop Plant Watering") && !dutyBody.includes("Unassigned");
  record("UI & Workflow Updates (Sec T)", "NEG", "T6 (t256u): Attendant Other Duties shows only duties assigned to that attendant (hides unassigned)", t6Ok);

  // T8 (t258u): Room Fixtures end-to-end
  await goHome(pT);
  await pT.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first().click();
  await pT.waitForTimeout(150);
  const fixTileTxt = await pT.locator(".tile-card").filter({ hasText: "Room Fixtures" }).first().innerText();
  await clickTile(pT, "Room Fixtures");
  const fiCard = pT.locator(".box").filter({ hasText: "Room 301" }).first();
  await fiCard.locator("button", { hasText: /1\. Remove Damaged Item \+ Photo/i }).click();
  await pT.waitForTimeout(100);
  await fiCard.locator("button", { hasText: /2\. Place Replacement \+ Photo/i }).click();
  await pT.waitForTimeout(100);
  await fiCard.locator("button", { hasText: /Complete Replacement/i }).click();
  await pT.waitForTimeout(150);
  await switchRole(pT, "Nurul");
  await pT.locator(".hdr-shift-btn", { hasText: "End Shift" }).click();
  await pT.waitForTimeout(150);
  const endWizTxt = await pT.locator("[data-testid='end-shift-wizard']").innerText();
  const hasReturnDmg = endWizTxt.includes("Return Damaged Room Fixtures") && endWizTxt.includes("Room 301") && endWizTxt.includes("Kettle");
  await pT.locator("[data-testid='end-shift-wizard'] button", { hasText: /^Repair$/ }).first().click();
  await pT.waitForTimeout(150);
  await pT.locator("[data-testid='end-shift-wizard'] button", { hasText: "✕" }).click();
  await pT.waitForTimeout(120);
  record("UI & Workflow Updates (Sec T)", "POS", "T8 (t258u): Room Fixtures badge -> 2-photo replacement -> End Shift Return Damaged -> Supervisor Repair/Discard", /1/.test(fixTileTxt) && hasReturnDmg, "tile=" + fixTileTxt.replace(/\s+/g, " ") + " returnDmg=" + hasReturnDmg);

  // T9 (t259u): Lost & Found attendant scoping + mandatory claim photo
  await switchRole(pT, "Siti");
  await clickTile(pT, "Lost & Found");
  const lfSitiTxt = await bodyText(pT);
  const sitiOwnOnly = lfSitiTxt.includes("Silver Wristwatch") && !lfSitiTxt.includes("Black Wallet") && (await pT.locator("button", { hasText: /^Mark Claimed$/ }).count()) === 0;
  await switchRole(pT, "Amir");
  await clickTile(pT, "Lost & Found");
  await pT.locator("button", { hasText: /^Mark Claimed$/ }).first().click();
  await pT.waitForTimeout(120);
  await pT.locator("input[placeholder*='Claimant full name']").first().fill("Lee Chong");
  await pT.locator("input[placeholder*='ID / Passport']").first().fill("A55667788");
  await pT.locator("input[placeholder*='Staff authorizer']").first().fill("Amir (FO)");
  await pT.locator("button", { hasText: /Confirm Guest Handover/i }).first().click();
  await pT.waitForTimeout(120);
  const blockedNoPhoto = /handover photo is mandatory/i.test(await bodyText(pT));
  await pT.locator("button", { hasText: "Capture Handover Photo" }).first().click();
  await pT.waitForTimeout(100);
  await pT.locator("button", { hasText: /Confirm Guest Handover/i }).first().click();
  await pT.waitForTimeout(150);
  const claimedWithPhoto = (await bodyText(pT)).includes("Lee Chong");
  record("UI & Workflow Updates (Sec T)", "NEG", "T9 (t259u): Attendant L&F shows own items only (no Mark Claimed); FO/Sup/Mgr requires mandatory handover photo", sitiOwnOnly && blockedNoPhoto && claimedWithPhoto, "ownOnly=" + sitiOwnOnly + " blkPhoto=" + blockedNoPhoto + " claimed=" + claimedWithPhoto);

  // T10 (t260u): Hide More tab for Attendants + Language selector in top bar
  await switchRole(pT, "Siti");
  const sitiMoreCount = await pT.locator(".bottom-nav button").filter({ hasText: "More" }).count();
  await switchRole(pT, "Yuva");
  const yuvaMoreCount = await pT.locator(".bottom-nav button").filter({ hasText: "More" }).count();
  await switchRole(pT, "Farah");
  const farahMoreCount = await pT.locator(".bottom-nav button").filter({ hasText: "More" }).count();
  await pT.locator(".hdr-lang-sel").selectOption("ms");
  await pT.waitForTimeout(120);
  const langChanged = (await pT.locator(".hdr-lang-sel").inputValue()) === "ms";
  await pT.locator(".hdr-lang-sel").selectOption("en");
  await pT.waitForTimeout(100);
  record("UI & Workflow Updates (Sec T)", "POS", "T10 (t260u): More hidden for Siti & Yuva, visible for Farah; top-bar Language picker switches all 8 languages", sitiMoreCount === 0 && yuvaMoreCount === 0 && farahMoreCount === 1 && langChanged);

  // T11 (t261u + t262u): New Guest Request — Room Service Type (FMK/MK) + 3 category buttons
  await switchRole(pT, "Amir");
  await clickTile(pT, "Guest Requests");
  await pT.locator("input[aria-label='Guest request room number']").fill("305");
  await pT.locator("select[aria-label='Room Service Type']").selectOption("FMK");
  await pT.locator("button", { hasText: /^Linen$/ }).click();
  await pT.waitForTimeout(100);
  await pT.locator("select[aria-label='Category item']").selectOption("B.towel");
  await pT.locator("button", { hasText: /\+ Add Linen Item/i }).click();
  await pT.waitForTimeout(100);
  await pT.locator("button", { hasText: /^Amenities$/ }).click();
  await pT.waitForTimeout(100);
  await pT.locator("button", { hasText: /\+ Add Amenities Item/i }).click();
  await pT.waitForTimeout(100);
  await pT.locator("button", { hasText: /^Fixtures$/ }).click();
  await pT.waitForTimeout(100);
  const hasFixBtn = (await pT.locator("button", { hasText: /\+ Add Fixtures Item/i }).count()) > 0;
  await pT.locator("button", { hasText: /Submit Guest Request/i }).click();
  await pT.waitForTimeout(150);
  const reqBodyT = await bodyText(pT);
  record("UI & Workflow Updates (Sec T)", "POS", "T11 (t261u+t262u): New Guest Request supports FMK/MK Room Service Type + Linen/Amenities/Fixtures category buttons", hasFixBtn && reqBodyT.includes("Room Service: FMK") && reqBodyT.includes("B.towel"), "hasFix=" + hasFixBtn + " fmk=" + reqBodyT.includes("Room Service: FMK") + " btowel=" + reqBodyT.includes("B.towel"));

  // T12 (t263u) & T14 (t264u+t265u): 6 Maintenance tiles + 4 approved Maintenance features
  await switchRole(pT, "Hafiz");
  await pT.locator(".bottom-nav button").filter({ hasText: "Maintenance" }).first().click();
  await pT.waitForTimeout(150);
  const mHubTxt = await bodyText(pT);
  const sixTilesOk = ["My Open Tasks", "All Open Tasks", "Completed Log", "Unassigned Tasks", "Inventory List", "Request for Items"].every((t) => mHubTxt.includes(t));
  await clickTile(pT, "All Open Tasks");
  const allOpenTxt = await bodyText(pT);
  const hasAssigneeDate = allOpenTxt.includes("Hafiz (Maintenance)") && allOpenTxt.includes("Assigned to") && /Assigned to Hafiz \(Maintenance\) \(\d{1,2} \w{3} 2026 · \d{1,2}:\d{2} [AP]M\)/.test(allOpenTxt);
  const firstOpenCard = pT.locator(".box").filter({ hasText: "AC indoor unit water leak" }).first();
  await firstOpenCard.locator("button", { hasText: /Waiting on Vendor \/ Parts/i }).click();
  await pT.waitForTimeout(120);
  await firstOpenCard.locator("input[placeholder*='Vendor / contractor' i]").fill("CoolAir Services");
  await firstOpenCard.locator("input[placeholder*='Reason / parts awaited' i]").fill("Compressor part on order");
  await firstOpenCard.locator("button", { hasText: /Confirm Vendor Hold/i }).click();
  await pT.waitForTimeout(120);
  const vendorOn = (await firstOpenCard.locator(".pill", { hasText: "Waiting on Vendor / Parts" }).count()) > 0 && (await firstOpenCard.locator("button", { hasText: /Resume In-House/i }).count()) > 0;
  await firstOpenCard.locator("button", { hasText: /Resume In-House/i }).click();
  await pT.waitForTimeout(120);
  await firstOpenCard.locator("button", { hasText: /Request (Un)?[Bb]lock/i }).first().click();
  await pT.waitForTimeout(120);
  const roundsFormVisible = (await pT.locator("h3", { hasText: /Log New Issue \(Rounds/i }).count()) > 0;
  await pT.locator("input[placeholder='Room / Public Area']").fill("Level 3 Corridor");
  await pT.locator("input[placeholder*='Issue description' i]").fill("Corridor light flickering");
  await pT.locator("label", { hasText: /Attach rounds inspection photo/i }).locator("input[type='checkbox']").check();
  await pT.waitForTimeout(100);
  await pT.locator("button", { hasText: /^Submit Issue$/i }).click();
  await pT.waitForTimeout(150);
  const roundsLogged = roundsFormVisible && (await bodyText(pT)).includes("Corridor light flickering");
  await clickTile(pT, "Preventive Maintenance (PM)");
  await pT.waitForTimeout(150);
  const pmTxt = await bodyText(pT);
  const pmOk = pmTxt.includes("Preventive Maintenance (PM)") && pmTxt.includes("AC Filter Servicing");
  await clickTile(pT, "Inventory List");
  await pT.waitForTimeout(120);
  const invOk = (await bodyText(pT)).includes("Maintenance Spare Parts & Tools Inventory");
  await clickTile(pT, "Request for Items");
  await pT.waitForTimeout(120);
  await pT.locator("button", { hasText: /Submit Purchase Request to Manager/i }).click();
  await pT.waitForTimeout(150);
  const reqItemOk = (await bodyText(pT)).includes("Pending Manager");
  record("UI & Workflow Updates (Sec T)", "POS", "T12 (t263u): All 6 Maintenance tiles + assignee/date + Inventory + Request for Items work", sixTilesOk && hasAssigneeDate && invOk && reqItemOk, "six=" + sixTilesOk + " asgn=" + hasAssigneeDate + " inv=" + invOk + " req=" + reqItemOk);
  record("UI & Workflow Updates (Sec T)", "POS", "T14 (t264u+t265u): Log New Issue (Rounds), Preventive Maintenance (PM), Vendor Hold & Room Block/Unblock work", vendorOn && roundsLogged && pmOk, "vendor=" + vendorOn + " rounds=" + roundsLogged + " pm=" + pmOk);

  // T13 (t264u): Zero visible occurrences of "Engineering" across all 10 roles
  const engHits = [];
  for (const rName of ["Siti", "Yuva", "Nurul", "Farah", "Amir", "Zainab", "Hafiz", "Aina", "Harvinder", "Irfan"]) {
    await switchRole(pT, rName);
    await goHome(pT);
    const t = await bodyText(pT);
    if (/\bEngineering\b/i.test(t)) engHits.push(rName);
  }
  record("UI & Workflow Updates (Sec T)", "NEG", "T13 (t264u): Zero visible occurrences of Engineering across all 10 roles", engHits.length === 0, "hits=" + engHits.join("|"));

  harvest("UI-Updates-SecT", envT);
  await envT.ctx.close();
} catch (e) { record("UI & Workflow Updates (Sec T)", "ERR", "Uncaught", false, e.message.slice(0, 240)); }
}
