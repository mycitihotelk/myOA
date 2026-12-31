import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "nav-header-rooms";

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
// SECTION M: SHIFT & ROSTER 2-TAB TILE + ISOLATED OT / PERFORMANCE
// ════════════════════════════════════════════════════════════════════════════════
try {
  const envM = await freshPage({ width: 390, height: 844 }, true);
  const { page: pM } = envM;
  await switchRole(pM, "Siti");

  const tabLabels = async () => (await pM.locator(".seg.att-tabs button").allTextContents()).map((x) => x.trim());
  const titleOf = async () => (await pM.locator(".subscreen-title").innerText()).trim();

  await goHome(pM);
  const homeTxt = await bodyText(pM);
  const oneCombined = homeTxt.includes("Shift & Roster") && (await pM.locator(".tile-card").filter({ hasText: /^My Roster$/ }).count()) === 0;
  await clickTile(pM, "Shift & Roster");
  const srTitle = await titleOf();
  const srTabs = await tabLabels();
  const twoTabs = srTabs.length === 0 && !srTabs.includes("Shift & OT Clock") && !srTabs.includes("My Roster");
  const rosterBody = await bodyText(pM);
  const rosterOk = rosterBody.includes("SHIFT DETAILS") && rosterBody.includes("December 2026") && !rosterBody.includes("kind: leave");
  const rosterTabs = await tabLabels();
  record("Tile Isolation (Sec M)", "POS", "M1: Shift & Roster is one Home tile with shift details and a duty calendar, and no Shift & OT Clock / My Roster tabs", oneCombined && srTitle === "Shift & Roster" && twoTabs && rosterOk && rosterTabs.length === 0, "combined=" + oneCombined + " title=" + srTitle + " tabs=" + srTabs.join("|") + " roster=" + rosterOk);

  const clockTabs = await tabLabels();
  const clockBody = await bodyText(pM);
  const clockOk = clockTabs.length === 0 && !clockTabs.includes("My OT") && !clockTabs.includes("My Performance") && !/clock in|clock out/i.test(clockBody);
  record("Tile Isolation (Sec M)", "NEG", "M2: Shift & Roster does not add My OT or My Performance tabs and has no clock-in or clock-out", clockOk, "tabs=" + clockTabs.join("|"));

  await goHome(pM);
  await clickTile(pM, "Overtime");
  const otTitle = await titleOf();
  const otTabs = await tabLabels();
  const otBody = await bodyText(pM);
  const otOnly = otTabs.length === 0 && !otBody.includes("My Roster ·") && otTitle !== "Shift & Roster";
  record("Tile Isolation (Sec M)", "NEG", "M3: My OT tile shows only OT, with no Shift & OT Clock / My Roster / My Performance tabs", otOnly, "title=" + otTitle + " tabs=" + otTabs.join("|"));

  await goHome(pM);
  await clickTile(pM, "My Performance");
  const perfTitle = await titleOf();
  const perfTabs = await tabLabels();
  const perfBody = await bodyText(pM);
  const perfOnly = perfTitle === "My Performance" && perfTabs.length === 0 && perfBody.includes("My Performance") && !perfBody.includes("My Roster ·");
  record("Tile Isolation (Sec M)", "NEG", "M4: My Performance tile shows only performance, with no Shift & OT Clock / My Roster / My OT tabs", perfOnly, "title=" + perfTitle + " tabs=" + perfTabs.join("|"));

  const kindAnywhere = /kind: leave/.test(rosterBody + otBody + perfBody);
  record("Tile Isolation (Sec M)", "NEG", "M5: Rendered UI does not show the technical snippet (kind: leave)", !kindAnywhere, "kind=" + kindAnywhere);

  harvest("Tile-Isolation-SecM", envM); await envM.ctx.close();
} catch (e) { record("Tile Isolation (Sec M)", "ERR", "Uncaught", false, e.message.slice(0, 220)); }


// SECTION N: SIX FUNCTIONAL BOTTOM NAV + FLOOR LINEN STORE NAME
try {
  const envN = await freshPage({ width: 360, height: 800 }, true);
  const { page: pN } = envN;
  await switchRole(pN, "Siti");
  const labels = (await pN.locator(".bottom-nav button").allTextContents()).map((x) => x.replace(/\d+/g, "").trim());
  const expected = ["Personal", "Housekeeping", "Maintenance", "Front Office", "Alerts"];
  const fiveAtt = expected.every((l) => labels.some((x) => x === l || x.startsWith(l))) && labels.length === 5 && !labels.some((x) => /More|Maintanance|Home|Attendance|Rooms/.test(x));
  record("Functional Nav (Sec N)", "POS", "N1: Attendant bottom nav shows 5 tabs (More hidden for attendants)", fiveAtt, "labels=" + labels.join("|"));

  const personalTxt = await bodyText(pN);
  const personalTiles = personalTxt.includes("Shift & Roster") && personalTxt.includes("Overtime") && personalTxt.includes("My Performance") && personalTxt.includes("Leave Application and Status") && personalTxt.includes("Announcements") && !personalTxt.includes("Rooms & Cleaning") && !personalTxt.includes("Live Board & Register");
  record("Functional Nav (Sec N)", "POS", "N2: Personal landing shows Shift & Roster, OT, Performance, Leave and Announcements only", personalTiles, "personal=" + personalTiles);

  await pN.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).click(); await pN.waitForTimeout(150);
  const hkTxt = await bodyText(pN);
  const hkOk = hkTxt.includes("Rooms & Cleaning") && hkTxt.includes("Laundry & Amenities") && hkTxt.includes("Extra Beds") && !hkTxt.includes("Guest Requests");
  record("Functional Nav (Sec N)", "POS", "N3: Housekeeping tab opens the housekeeping hub", hkOk, "hk=" + hkOk);

  await pN.locator(".bottom-nav button").filter({ hasText: "Maintenance" }).click(); await pN.waitForTimeout(150);
  const mtTxt = await bodyText(pN);
  const mtOk = mtTxt.includes("My Open Tasks") && mtTxt.includes("All Open Tasks") && mtTxt.includes("Completed Log") && mtTxt.includes("Unassigned Tasks") && !mtTxt.includes("Inventory List") && !mtTxt.includes("Request for Items") && !mtTxt.includes("Preventive Maintenance") && !mtTxt.includes("Engineering") && !mtTxt.includes("Maintanance");
  record("Functional Nav (Sec N)", "POS", "N4: Maintenance tab is spelled Maintenance and opens maintenance tickets", mtOk, "mt=" + mtOk);

  await pN.locator(".bottom-nav button").filter({ hasText: "Front Office" }).click(); await pN.waitForTimeout(150);
  const foTxt = await bodyText(pN);
  const foOk = foTxt.includes("Lost & Found") && (foTxt.includes("Room Fixtures & PCI") || foTxt.includes("Guest Requests"));
  record("Functional Nav (Sec N)", "POS", "N5: Front Office tab opens FO hub with Lost & Found", foOk, "fo=" + foOk);

  await pN.locator("button[aria-label='MyCiti Hotel KL Home']").click(); await pN.waitForTimeout(150);
  const backPersonal = (await pN.locator(".bottom-nav button.active").innerText()).includes("Personal") && (await bodyText(pN)).includes("Shift & Roster");
  record("Functional Nav (Sec N)", "POS", "N6: MyCiti Hotel KL returns to the Personal landing hub", backPersonal, "back=" + backPersonal);

  await switchRole(pN, "Aina");
  await pN.locator(".bottom-nav button").filter({ hasText: "More" }).click(); await pN.waitForTimeout(150);
  const moreTxt = await bodyText(pN);
  record("Functional Nav (Sec N)", "POS", "N7: More holds Live Board & Register and Reports Hub for HR", moreTxt.includes("Live Board & Register") && moreTxt.includes("Reports Hub"), "moreLive=" + moreTxt.includes("Live Board & Register"));

  for (const [name, vp] of [["360", { width: 360, height: 800 }], ["390", { width: 390, height: 844 }], ["1280", { width: 1280, height: 800 }]]) {
    await pN.setViewportSize(vp);
    await pN.locator("button[aria-label='MyCiti Hotel KL Home']").click(); await pN.waitForTimeout(120);
    const ov = await pN.evaluate(() => {
      const nav = document.querySelector(".bottom-nav");
      const labels = [...document.querySelectorAll(".bottom-nav button span:not(.bn-badge)")].map((el) => {
        const r = el.getBoundingClientRect();
        return { t: el.textContent.trim(), clipped: el.scrollWidth > el.clientWidth + 1, right: Math.round(r.right) };
      });
      const hdr = [...document.querySelectorAll(".app-header button, .app-header .staff-chip, .btn")].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.right > window.innerWidth + 1.5;
      }).map((el) => (el.textContent || "").trim().slice(0, 30));
      return { sw: document.documentElement.scrollWidth, iw: window.innerWidth, labels, hdr, navRight: nav ? Math.round(nav.getBoundingClientRect().right) : -1 };
    });
    const labelClip = ov.labels.filter((x) => x.clipped);
    const ok = ov.sw <= ov.iw + 1 && labelClip.length === 0 && ov.hdr.length === 0;
    record("Functional Nav (Sec N)", "NEG", "N8: Six bottom-nav labels and top bar fit with zero overflow at " + name, ok, "sw=" + ov.sw + "/" + ov.iw + " labelClip=" + JSON.stringify(labelClip) + " hdr=" + JSON.stringify(ov.hdr));
    if (ov.sw > ov.iw + 1) allOverflows.push("nav-" + name);
  }

  await switchRole(pN, "Siti");
  await clickTile(pN, "Laundry & Amenities");
  const liveTab = pN.locator("button", { hasText: "2. Floor Linen Stores" }).first();
  if (await liveTab.count()) { await liveTab.click(); await pN.waitForTimeout(120); }
  const storeTxtN = await bodyText(pN);
  const storeOkN = storeTxtN.includes("Floor Linen Stores · Siti") && storeTxtN.includes("Floor 3 Linen Store") && !/trolley/i.test(storeTxtN);
  record("Functional Nav (Sec N)", "POS", "N9: Floor Linen Stores view shows the logged-in user name and their current floor's store", storeOkN, "heading=" + (storeTxtN.match(/Floor Linen Stores[^\n]*/i) || [""])[0]);

  harvest("Functional-Nav-SecN", envN); await envN.ctx.close();
} catch (e) { record("Functional Nav (Sec N)", "ERR", "Uncaught", false, e.message.slice(0, 220)); }


// SECTION O: TOP HEADER STAFF NAME + QUICK TILES + ANNOUNCEMENT DETAIL
try {
  const envO = await freshPage({ width: 390, height: 844 }, true);
  const { page: pO } = envO;
  await switchRole(pO, "Siti");
  await pO.locator("button[aria-label='MyCiti Hotel KL Home']").click(); await pO.waitForTimeout(120);

  const brand = (await pO.locator(".brand-btn").innerText()).replace(/\s+/g, " ").trim();
  const nameBeside = brand === "MyCiti Hotel KL" && !brand.includes("Siti Aminah");
  await switchRole(pO, "Amir");
  const brand2 = (await pO.locator(".brand-btn").innerText()).replace(/\s+/g, " ").trim();
  const nameSwitched = brand2 === "MyCiti Hotel KL" && !/Amir|Mohamad Amir|Siti Aminah/.test(brand2);
  await switchRole(pO, "Siti");
  record("Top Header (Sec O)", "POS", "O1: Top blue header shows MyCiti Hotel KL without the logged-in staff name beside it", nameBeside && nameSwitched, "brand=" + brand + " switched=" + brand2);

  const row = pO.locator(".quick-top-row");
  const left = row.locator(".quick-tile").nth(0);
  const right = row.locator(".quick-tile").nth(1);
  const leftTxt = (await left.innerText()).replace(/\s+/g, " ");
  const rightTxt = (await right.innerText()).replace(/\s+/g, " ");
  const lb = await left.boundingBox();
  const rb = await right.boundingBox();
  const sideBySide = !!lb && !!rb && rb.x >= lb.x + lb.width - 2 && Math.abs(lb.y - rb.y) < 8;
  const orderOk = leftTxt.includes("Announcements & Birthdays") && rightTxt.includes("Guest Requests");
  const attY = await pO.locator(".group-title").filter({ hasText: /Attendance & Time/i }).first().boundingBox();
  const aboveAtt = !!lb && !!attY && lb.y < attY.y;
  const simInRow = (await row.locator("button", { hasText: /Run Live Day Sim/i }).count()) === 0;
  record("Top Header (Sec O)", "POS", "O2: Announcements & Birthdays and Guest Requests sit side by side above Attendance & Time", sideBySide && orderOk && aboveAtt && simInRow, "side=" + sideBySide + " order=" + orderOk + " above=" + aboveAtt + " simGone=" + simInRow + " L=" + leftTxt + " R=" + rightTxt);

  const badgeTxt = (await left.locator(".quick-badge, .tile-badge").innerText().catch(() => "")).trim();
  const unreadBefore = Number(badgeTxt || "0");
  record("Top Header (Sec O)", "POS", "O3: Announcements badge shows the signed-in user's unread count", unreadBefore >= 1, "badge=" + badgeTxt);

  await left.click(); await pO.waitForTimeout(180);
  const listTxt = await bodyText(pO);
  const listOk = (await pO.locator(".ann-row").count()) >= 1 && /Unread|Read/.test(listTxt) && listTxt.includes("08:00 AM") && !(await pO.locator(".ann-full").count());
  const rowHasTime = (await pO.locator(".ann-row").first().innerText()).includes("AM") || (await pO.locator(".ann-row").first().innerText()).includes("PM");
  record("Top Header (Sec O)", "POS", "O4: Announcements tile opens a brief list with date & time and Unread/Read", listOk && rowHasTime, "list=" + listOk + " time=" + rowHasTime);

  await pO.locator(".ann-row").filter({ hasText: "December Peak Season Shift & OT Guidelines" }).first().click(); await pO.waitForTimeout(150);
  const fullTxt = await bodyText(pO);
  const fullOk = fullTxt.includes("Posted by") && fullTxt.includes("Department scope") && fullTxt.includes("Date & time") && (await pO.locator("button", { hasText: "Got it" }).count()) > 0 && fullTxt.includes("clock in via Hotel GPS");
  record("Top Header (Sec O)", "POS", "O5: Clicking an announcement opens the full body, poster, date & time, scope and Got it", fullOk, "full=" + fullOk);

  await pO.locator("button", { hasText: "Got it" }).first().click(); await pO.waitForTimeout(150);
  const markedRead = (await bodyText(pO)).includes("Read");
  await pO.locator("button[aria-label='MyCiti Hotel KL Home']").click(); await pO.waitForTimeout(150);
  const badgeAfter = (await pO.locator(".quick-top-row .quick-tile").nth(0).locator(".quick-badge, .tile-badge").innerText().catch(() => "0")).trim();
  const unreadAfter = Number(badgeAfter || "0");
  record("Top Header (Sec O)", "POS", "O6: Got it marks the announcement read and decrements the unread badge", markedRead && unreadAfter === unreadBefore - 1, "before=" + unreadBefore + " after=" + unreadAfter + " read=" + markedRead);

  await pO.locator(".quick-top-row .quick-tile").nth(1).click(); await pO.waitForTimeout(180);
  const grTitle = (await pO.locator(".subscreen-title").innerText().catch(() => "")).trim();
  const grOk = /Guest Requests/i.test(grTitle) || /Guest Requests/i.test(await bodyText(pO));
  record("Top Header (Sec O)", "POS", "O7: Top-right Guest Requests tile opens Guest Requests", grOk, "title=" + grTitle);

  for (const [name, vp] of [["360", { width: 360, height: 800 }], ["390", { width: 390, height: 844 }], ["1280", { width: 1280, height: 800 }]]) {
    await pO.setViewportSize(vp);
    await pO.locator("button[aria-label='MyCiti Hotel KL Home']").click(); await pO.waitForTimeout(120);
    const ov = await pO.evaluate(() => {
      const hdrBits = [...document.querySelectorAll(".app-header button, .app-header .staff-chip, .hdr-staff-name, .quick-tile")].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && (r.right > window.innerWidth + 1.5 || r.left < -1.5);
      }).map((el) => (el.textContent || "").trim().slice(0, 40));
      return { sw: document.documentElement.scrollWidth, iw: window.innerWidth, hdrBits };
    });
    const ok = ov.sw <= ov.iw + 1 && ov.hdrBits.length === 0;
    record("Top Header (Sec O)", "NEG", "O8: Header name, status pill, Switch Role and quick tiles have zero overflow at " + name, ok, "sw=" + ov.sw + "/" + ov.iw + " clip=" + JSON.stringify(ov.hdrBits));
    if (ov.sw > ov.iw + 1) allOverflows.push("header-" + name);
  }

  harvest("Top-Header-SecO", envO); await envO.ctx.close();
} catch (e) { record("Top Header (Sec O)", "ERR", "Uncaught", false, e.message.slice(0, 240)); }


// SECTION P: FUNCTIONAL GROUPING + EXTRA BEDS WORKFLOW
try {
  const envP = await freshPage({ width: 390, height: 844 }, true);
  const { page: pP } = envP;
  await switchRole(pP, "Farah");
  await pP.locator("button[aria-label='MyCiti Hotel KL Home']").click(); await pP.waitForTimeout(120);
  const personal = await bodyText(pP);
  const personalOk = personal.includes("Shift & Roster") && personal.includes("Overtime") && personal.includes("Leave Application and Status") && personal.includes("My Performance") && (SHOW_PUBLIC_HOLIDAYS_UI ? personal.includes("Malaysia National Holidays") : !personal.includes("Malaysia National Holidays")) && personal.includes("Announcements & Birthdays") && !personal.includes("Rooms & Cleaning") && !personal.includes("Extra Beds");

  await pP.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).click(); await pP.waitForTimeout(150);
  const hk = await bodyText(pP);
  const hkOk = /Housekeeping & Rooms/i.test(hk) && hk.includes("Rooms & Cleaning") && hk.includes("Laundry & Amenities") && hk.includes("Night Preparations") && hk.includes("Other / Public Duties") && hk.includes("Pre-Checkout Inspection (PCI)") && hk.includes("Room Fixtures") && hk.includes("Extra Beds") && !hk.includes("Guest Requests");

  await pP.locator(".bottom-nav button").filter({ hasText: "Maintenance" }).click(); await pP.waitForTimeout(150);
  const mt = await bodyText(pP);
  const mtTiles = (await pP.locator(".tile-card").allTextContents()).map((x) => x.replace(/\s+/g, " ").trim());
  const mtOk = mtTiles.length === 4 && mt.includes("My Open Tasks") && mt.includes("All Open Tasks") && mt.includes("Completed Log") && mt.includes("Unassigned Tasks") && !mt.includes("Inventory List") && !mt.includes("Request for Items") && !mt.includes("Preventive Maintenance") && !mt.includes("Engineering");

  await switchRole(pP, "Amir");
  await pP.locator(".bottom-nav button").filter({ hasText: "Front Office" }).click(); await pP.waitForTimeout(150);
  const fo = await bodyText(pP);
  const foOk = fo.includes("Guest Requests") && fo.includes("Next Ready Rooms") && fo.includes("Lost & Found") && fo.includes("Extra Beds") && fo.includes("Block / Unblock");
  record("Extra Beds (Sec P)", "POS", "P1: Personal, Housekeeping & Rooms, Engineering / Maintenance and Front Office tiles are grouped separately", personalOk && hkOk && mtOk && foOk, "personal=" + personalOk + " hk=" + hkOk + " mt=" + mtOk + " tiles=" + mtTiles.join("|") + " fo=" + foOk);

  await switchRole(pP, "Siti");
  await pP.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).click(); await pP.waitForTimeout(120);
  await clickTile(pP, "Extra Beds");
  const attTxt = await bodyText(pP);
  const attOk = attTxt.includes("Room 308") && !attTxt.includes("Room 304") && attTxt.includes("Add Extra Bed") && attTxt.includes("Mark 1 Extra Bed Setup Complete") && !attTxt.includes("Extra Bed Inventory Summary") && !attTxt.includes("Available Now") && !attTxt.includes("Total Extra Beds");
  record("Extra Beds (Sec P)", "NEG", "P2: HK attendant Extra Beds view shows only own Add/Remove tasks", attOk, "att=" + attOk + " snippet=" + attTxt.slice(0, 180).replace(/\s+/g, " "));

  await switchRole(pP, "Nurul");
  await clickTile(pP, "Extra Beds");
  const supTxt = await bodyText(pP);
  const supOk = supTxt.includes("Extra Bed Inventory Summary") && supTxt.includes("Total Extra Beds owned") && supTxt.includes("Currently in Rooms") && supTxt.includes("Pending Delivery") && supTxt.includes("Pending Retrieval") && supTxt.includes("Available Now") && supTxt.includes("Room-by-Room Extra Bed Tracker") && supTxt.includes("Assigned attendant") && supTxt.includes("When Available Again") && (await pP.locator("select[aria-label^='Assign attendant']").count()) > 0;
  record("Extra Beds (Sec P)", "POS", "P3: Supervisor Extra Beds view shows inventory, room tracker, attendant assignment and return date", supOk, "sup=" + supOk);

  await switchRole(pP, "Amir");
  await clickTile(pP, "Extra Beds");
  const beforeAvail = Number(((await bodyText(pP)).match(/Available Now:\s*(\d+)/) || [])[1] || "0");
  await pP.locator("select[aria-label='Extra bed room']").selectOption({ label: "Room 301 · Siti" }).catch(async () => {
    const opts = await pP.locator("select[aria-label='Extra bed room'] option").allTextContents();
    const hit = opts.find((o) => o.includes("Room 301"));
    if (hit) await pP.locator("select[aria-label='Extra bed room']").selectOption({ label: hit });
  });
  await pP.locator("input[aria-label='Expected checkout or return date']").fill("2026-12-28 12:00 PM");
  await pP.locator("button", { hasText: "Assign Extra Bed" }).click(); await pP.waitForTimeout(180);
  const afterAssign = await bodyText(pP);
  const assignedOk = afterAssign.includes("Room 301") && afterAssign.includes("Pending Add") && afterAssign.includes("2026-12-28 12:00 PM");
  const afterAvail = Number((afterAssign.match(/Available Now:\s*(\d+)/) || [])[1] || "0");

  await switchRole(pP, "Siti");
  await clickTile(pP, "Extra Beds");
  const sitiAdd = await bodyText(pP);
  const sitiSees = sitiAdd.includes("Room 301") && sitiAdd.includes("Add Extra Bed") && sitiAdd.includes("Room 308");
  const card301 = pP.locator(".extra-bed-task").filter({ hasText: "Room 301" }).first();
  await card301.locator("button", { hasText: /Take Extra Bed Photo/i }).click(); await pP.waitForTimeout(100);
  await card301.locator("button", { hasText: /Mark 1 Extra Bed Setup Complete/i }).click(); await pP.waitForTimeout(150);
  const afterAdded = await bodyText(pP);
  const addedGone = !afterAdded.includes("Room 301");

  await switchRole(pP, "Amir");
  await clickTile(pP, "Extra Beds");
  const mgrRoom = pP.locator(".box.soft").filter({ hasText: "Room 301" }).first();
  const inRoom = (await mgrRoom.innerText()).includes("In Room");
  await mgrRoom.locator("button", { hasText: "Request Removal / Retrieval" }).click(); await pP.waitForTimeout(150);
  const pendingRemove = (await pP.locator(".box.soft").filter({ hasText: "Room 301" }).first().innerText()).includes("Pending Remove");

  await switchRole(pP, "Siti");
  await clickTile(pP, "Extra Beds");
  const removeTxt = await bodyText(pP);
  const seesRemove = removeTxt.includes("Room 301") && removeTxt.includes("Remove Extra Bed") && removeTxt.includes("Mark Removed & Returned");
  await pP.locator(".extra-bed-task").filter({ hasText: "Room 301" }).locator("button", { hasText: "Mark Removed & Returned" }).click(); await pP.waitForTimeout(150);

  await switchRole(pP, "Amir");
  await clickTile(pP, "Extra Beds");
  const endTxt = await bodyText(pP);
  const endAvail = Number((endTxt.match(/Available Now:\s*(\d+)/) || [])[1] || "0");
  const tracked301 = await pP.locator(".box.soft").filter({ hasText: "Room 301" }).count();
  const returned = tracked301 === 0 && endAvail === beforeAvail;
  record("Extra Beds (Sec P)", "POS", "P4: FO assign, attendant add, removal request, and attendant return conserve extra bed inventory", assignedOk && afterAvail === beforeAvail - 1 && sitiSees && addedGone && inRoom && pendingRemove && seesRemove && returned, "before=" + beforeAvail + " afterAssign=" + afterAvail + " end=" + endAvail + " assigned=" + assignedOk + " siti=" + sitiSees + " addedGone=" + addedGone + " inRoom=" + inRoom + " pendingRemove=" + pendingRemove + " seesRemove=" + seesRemove + " returned=" + returned);

  harvest("Extra-Beds-SecP", envP); await envP.ctx.close();
} catch (e) { record("Extra Beds (Sec P)", "ERR", "Uncaught", false, e.message.slice(0, 240)); }


// SECTION Q: DYNAMIC ROOM ALLOCATION
try {
  const envQ = await freshPage({ width: 390, height: 844 }, true);
  const { page: pQ } = envQ;
  await switchRole(pQ, "Siti");
  await clickTile(pQ, "Rooms & Cleaning");
  let txt = await bodyText(pQ);
  const waitingBlocked = txt.includes("Waiting for Checkout") && txt.includes("Room 601") && txt.includes("Cannot be claimed until the guest checks out");
  const nextTxtQ = await pQ.locator("[data-testid='attendant-next-room']").innerText();
  const noClaimWaiting = (await pQ.locator("button", { hasText: "Take Next Room" }).count()) === 0 && !nextTxtQ.includes("Room 601");
  record("Room Allocation (Sec Q)", "NEG", "Q1: Occupied rooms stay Waiting for Checkout and are not assigned until checked out", waitingBlocked && noClaimWaiting, "waiting=" + waitingBlocked + " notAssigned=" + noClaimWaiting);

  const urgentFirst = nextTxtQ.includes("Next Room: Room 307") && nextTxtQ.includes("Urgent");
  const homeFloor = nextTxtQ.includes("Floor 3");
  record("Room Allocation (Sec Q)", "POS", "Q2: Attendant's next assigned room is the highest-priority checkout", urgentFirst && homeFloor, "urgent=" + urgentFirst);

  const fromStore = nextTxtQ.includes("Take from Floor 3 Linen Store") && (await pQ.locator("[data-testid='attendant-dispatch-status']").innerText()).includes("Busy") && !/trolley/i.test(txt);
  record("Room Allocation (Sec Q)", "POS", "Q3: Assigned room tells the attendant what to take from that floor's Linen Store", fromStore, "fromStore=" + fromStore);

  await switchRole(pQ, "Nurul");
  await clickTile(pQ, "Rooms & Cleaning");
  const roomsTab = pQ.locator("button", { hasText: "All Today's Rooms" }).first();
  if (await roomsTab.count()) { await roomsTab.click(); await pQ.waitForTimeout(120); }
  // Switch to Filter 3 (Next Assigned Rooms) to verify nearest busy floor & Auto-Assign
  await pQ.locator("[data-testid='dispatch-tab-next']").click(); await pQ.waitForTimeout(150);
  const before501 = await pQ.locator("[data-testid='next-assigned-room-501']").count();
  await pQ.locator("[data-testid='auto-assign-all-btn']").click(); await pQ.waitForTimeout(200);
  const to501 = (await pQ.locator("[data-testid='next-assigned-to-501']").count()) ? await pQ.locator("[data-testid='next-assigned-to-501']").innerText() : "";
  const nearest = before501 === 0 && to501.includes("Lina");
  record("Room Allocation (Sec Q)", "POS", "Q4: Auto-Assign gives the waiting checkout 501 to the free attendant Lina and lists it under Next Assigned Rooms", nearest, "before=" + before501 + " to=" + to501);

  // Q5: Supervisor 3-filter dispatch board supports click-to-reassign from Floor by Floor
  await pQ.locator("[data-testid='dispatch-tab-floor']").click(); await pQ.waitForTimeout(150);
  const boardOk = (await pQ.locator("[data-testid='manager-dispatch-panel']").count()) === 1 && (await pQ.locator("[data-testid='dispatch-color-legend']").count()) === 1;
  await pQ.locator("[data-testid='dispatch-room-card-501']").click(); await pQ.waitForTimeout(150);
  await pQ.locator("[data-testid='reassign-select']").selectOption("Lina");
  await pQ.locator("[data-testid='confirm-reassign-btn']").click(); await pQ.waitForTimeout(150);
  const assigned = (await pQ.locator("[data-testid='dispatch-room-card-501']").innerText()).includes("Lina");
  record("Room Allocation (Sec Q)", "POS", "Q5: Supervisor 3-filter dispatch board shows floor-by-floor color states and click-to-reassign", boardOk && assigned, "board=" + boardOk + " assigned=" + assigned);

  // Q6: Marking a waiting checkout room checked out moves it to Dirty / Waiting
  const coBtn = pQ.locator("[data-testid='dispatch-room-card-601'] button", { hasText: "Mark Checked Out" }).first();
  if (await coBtn.count()) { await coBtn.click(); await pQ.waitForTimeout(150); }
  const card601Txt = await pQ.locator("[data-testid='dispatch-room-card-601']").innerText();
  const enteredQueue = card601Txt.includes("Rm 601") && !card601Txt.includes("Checkout Pending") && /Mina|Rani|Lina/.test(card601Txt);
  record("Room Allocation (Sec Q)", "POS", "Q6: Marking a waiting room checked out auto-assigns it to the next available attendant", enteredQueue, "card=" + card601Txt.replace(/\s+/g, " "));

  await switchRole(pQ, "Siti");
  await openDrawer(pQ);
  await pQ.locator("button", { hasText: "Empty Floor Linen Stores" }).click(); await pQ.waitForTimeout(150);
  const closeD = pQ.locator(".drawer-panel button", { hasText: "✕" }).first();
  if (await closeD.isVisible().catch(() => false)) await closeD.click();
  await clickTile(pQ, "Rooms & Cleaning");
  const roomsTxt = await bodyText(pQ);
  const hiddenOnRooms = (await pQ.locator("[data-testid='floor-topup-btn-3']").count()) === 0 && !roomsTxt.includes("Urgent, top up Linen Store Floor");
  await goHome(pQ);
  const topUpTile = pQ.locator("button", { hasText: "Floor Top-Up" }).first();
  if (await topUpTile.count()) { await topUpTile.click(); await pQ.waitForTimeout(180); }
  const emptyTxt = await bodyText(pQ);
  const restock = hiddenOnRooms && emptyTxt.includes("Urgent, top up Linen Store Floor") && (await pQ.locator("[data-testid='floor-topup-btn-3']").count()) > 0;
  await pQ.locator("[data-testid='floor-topup-btn-3']").first().click(); await pQ.waitForTimeout(180);
  const topped = await bodyText(pQ);
  const restored = !topped.includes("Urgent, top up Linen Store Floor");
  record("Room Allocation (Sec Q)", "POS", "Q7: Empty Floor Linen Store shows the exact shortage, and one-tap Floor Top-Up from Main HK Store clears it", restock && restored, "restock=" + restock + " restored=" + restored + " hiddenOnRooms=" + hiddenOnRooms);

  for (const [name, vp] of [["360", { width: 360, height: 800 }], ["390", { width: 390, height: 844 }], ["1280", { width: 1280, height: 800 }]]) {
    await pQ.setViewportSize(vp);
    await checkOverflow(pQ, "allocation-" + name, allOverflows);
    const ov = await pQ.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    record("Room Allocation (Sec Q)", "NEG", "Q8: Rooms queue has zero horizontal overflow at " + name, ov.sw <= ov.iw + 1, "sw=" + ov.sw + "/" + ov.iw);
  }

  harvest("Room-Allocation-SecQ", envQ); await envQ.ctx.close();
} catch (e) { record("Room Allocation (Sec Q)", "ERR", "Uncaught", false, e.message.slice(0, 240)); }
}
