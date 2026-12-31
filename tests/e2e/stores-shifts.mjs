import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "stores-shifts";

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


// ==================== SECTION AH: FLOOR LINEN STORES, DYNAMIC DISPATCH, END SHIFT & LIVE ROOM LABELS ====================
{
  const SEC_AH = "Floor Linen Stores & Dynamic Dispatch (Sec AH)";
  const envAH = await freshPage({ width: 390, height: 844 }, true);
  const { page: pAH } = envAH;
  try {
    const { buildSync: buildAH } = await import(ESBUILD_MAIN_URL);
    const loadAH = async (rel, name) => {
      const out = path.join(TMP_DIR, "ah_" + name + ".mjs");
      buildAH({ entryPoints: [path.join(WEB_SRC, rel)], bundle: true, format: "esm", outfile: out, logLevel: "silent" });
      return import("file://" + out + "?t=" + Date.now());
    };
    const core = await loadAH("hkWorkflowCore.ts", "core");
    const alloc = await loadAH("allocation.ts", "alloc");
    const data = await loadAH("data.ts", "data");
    const adapter = await loadAH("liveAdapter.ts", "adapter");

    // AH1: dispatch ordering
    const cand = (name, o = {}) => ({ uid: name, name, available: true, activeRooms: 0, roomsToday: 0, freeAtMs: 0, currentFloor: 1, ...o });
    const freeFirst = core.pickAttendant([cand("A", { activeRooms: 1, roomsToday: 0 }), cand("B", { roomsToday: 3 })], 3).name === "B";
    const balanced = core.pickAttendant([cand("A", { roomsToday: 4, currentFloor: 3 }), cand("B", { roomsToday: 2, currentFloor: 8 })], 3).name === "B";
    const sameFloor = core.pickAttendant([cand("A", { currentFloor: 6 }), cand("B", { currentFloor: 3 }), cand("C", { currentFloor: 4 })], 3).name === "B";
    const nearFloor = core.pickAttendant([cand("A", { currentFloor: 8 }), cand("B", { currentFloor: 4 })], 3).name === "B";
    const nextFinish = core.pickAttendant([cand("A", { activeRooms: 1, freeAtMs: 500 }), cand("B", { activeRooms: 1, freeAtMs: 200 })], 3).name === "B";
    const offShift = core.pickAttendant([cand("A", { available: false })], 3) === null;
    record(SEC_AH, "POS", "AH1: Dispatch prefers free attendants, lowest workload, same/nearest floor, then next to finish, and skips off-shift staff", freeFirst && balanced && sameFloor && nearFloor && nextFinish && offShift, JSON.stringify({ freeFirst, balanced, sameFloor, nearFloor, nextFinish, offShift }));

    // AH2: night prep exact need, no buffer, extra bed included
    const st0 = data.createInitialState();
    const plan0 = alloc.prepPlanFor(st0, "2026-12-21", false);
    const f3 = plan0.find((p) => p.floor === 3);
    let exact = {};
    for (const n of f3.rooms) exact = core.addStock(exact, alloc.roomNeed({ ...st0.rooms.find((r) => r.number === n), kind: "Checkout", cleaningChecklistType: "VD" }, st0.settings));
    const noBuffer = plan0.length === 8 && f3.rooms.length > 0 && JSON.stringify(exact) === JSON.stringify(f3.need);
    const bedRoom = st0.rooms.find((r) => r.floor === 3 && r.kind === "Checkout" && !r.extraBed && r.status !== "Blocked");
    const withBed = alloc.prepPlanFor({ ...st0, rooms: st0.rooms.map((r) => (r.id === bedRoom.id ? { ...r, extraBed: true } : r)) }, "2026-12-21", false).find((p) => p.floor === 3);
    const bedIncluded = (withBed.need["Bedsheet T"] || 0) === (f3.need["Bedsheet T"] || 0) + 1;
    const prepped = alloc.prepareFloor(st0, f3, "Yuva", "2026-12-21");
    const s3 = alloc.floorStore(prepped, 3);
    const moved = s3.prepared && s3.preparedBy === "Yuva" && !!s3.preparedAt && prepped.linenInventory["B.towel"].normal === st0.linenInventory["B.towel"].normal - f3.need["B.towel"];
    record(SEC_AH, "POS", "AH2: Night prep groups checkouts by Floor 1–8 with exact need, no buffer, extra-bed linen, and moves stock from Main HK Store", noBuffer && bedIncluded && moved, JSON.stringify({ noBuffer, bedIncluded, moved }));

    // AH3: room log + end shift reconciliation conservation
    let st3 = { ...st0, floorStores: core.emptyFloorStores("2026-12-20") };
    st3 = alloc.prepareFloor(st3, { floor: 3, rooms: ["301"], need: { "B.towel": 6 } }, "Yuva", "2026-12-20");
    const mainBefore = st3.linenInventory["B.towel"].normal;
    st3 = alloc.recordRoomStock(st3, 3, { id: "l1", room: "301", by: "Siti", at: "t", taken: { "B.towel": 3 }, returned: { "B.towel": 1 }, dirty: { "B.towel": 1 }, stained: { "B.towel": 1 } });
    st3 = alloc.recordRoomStock(st3, 3, { id: "l1", room: "301", by: "Siti", at: "t", taken: { "B.towel": 3 }, returned: {}, dirty: {}, stained: {} });
    const exp3 = core.expectedClean(alloc.floorStore(st3, 3))["B.towel"];
    const siti = st3.hkAttendants[0], mina = st3.hkAttendants[1];
    st3 = alloc.assignEndShift(st3, siti);
    st3 = alloc.assignEndShift(st3, mina);
    const sitiFloor = st3.floorStores.find((s) => s.endShiftUid === siti.uid)?.floor;
    const minaFloor = st3.floorStores.find((s) => s.endShiftUid === mina.uid)?.floor;
    const soiled0 = st3.soiledHolding.dirty["B.towel"] || 0;
    const done3 = alloc.submitEndShift(st3, siti, { clean: { "B.towel": 3 }, dirty: { "B.towel": 1 }, stained: { "B.towel": 1 } }, "one missing");
    const rec3 = alloc.floorStore(done3, 3).reconciliation;
    const ah3 = exp3 === 4 && sitiFloor === 3 && minaFloor && minaFloor !== 3 && rec3.variance.clean["B.towel"] === -1 && done3.linenInventory["B.towel"].normal === mainBefore + 3 && done3.soiledHolding.dirty["B.towel"] === soiled0 + 1 && done3.soiledHolding.stained["B.towel"] >= 1 && done3.hkAttendants[0].status === "Shift Ended";
    record(SEC_AH, "POS", "AH3: Room logs deduct from the floor store once; End Shift assigns one store each, records variance and returns stock to Main HK Store and Soiled Holding", ah3, JSON.stringify({ exp3, sitiFloor, minaFloor, v: rec3?.variance }));

    // AH4: Mid-Shift EL
    const el = alloc.applyEmergencyLeave(st0, st0.hkAttendants[0]);
    const elSiti = el.state.hkAttendants[0];
    const corridor = el.state.otherDuties.find((d) => d.id === "d1");
    const hostel = el.state.otherDuties.find((d) => d.id === "d7");
    const ah4 = el.room === "301" && !!el.reassignedTo && el.reassignedTo !== "Siti" && elSiti.status === "Emergency Leave" && corridor.assignedTo !== "Siti" && !!corridor.assignedTo && hostel.assignedTo === "Siti" && !alloc.dispatchCandidates(el.state)[0].available;
    record(SEC_AH, "POS", "AH4: Mid-Shift EL reassigns the current room and floor duties and removes the attendant from dispatch", ah4, JSON.stringify({ room: el.room, to: el.reassignedTo, corridor: corridor.assignedTo, hostel: hostel.assignedTo }));

    // AH5: live room label mapping
    const lr = (n, occ, clean = "dirty", insp = "pending", blk = "none", type = "Superior", extra = {}) => ({ room_number: n, floor: Math.floor(Number(n) / 100), room_type: type, occupancy_status: occ, cleanliness_status: clean, inspection_status: insp, block_status: blk, pms_synced_at: "2026-12-28T07:00:00Z", ...extra });
    const liveRooms = [lr("202", "due_in"), lr("203", "stayover", "dirty", "pending", "none", "Deluxe"), lr("204", "occupied"), lr("205", "vacant", "clean", "inspected"), lr("206", "due_out"), lr("207", "checkout"), lr("208", "vacant", "dirty", "pending", "ooo"), lr("209", "vacant", "clean", "pending")];
    const mapped = adapter.mapLiveRooms(liveRooms);
    const byN = Object.fromEntries(mapped.map((r) => [r.number, r]));
    const lbl = (n) => alloc.occupancyLabel(byN[n]) + "/" + alloc.checklistBadge(byN[n]) + "/" + byN[n].status;
    const want = { 202: "Due-In/Arrival/Dirty", 203: "Stayover/In-House/Dirty", 204: "Occupied/In-House/Dirty", 205: "Vacant/VC/Released", 206: "Due-Out/Due-Out/Dirty", 207: "Checkout/VD/Dirty", 208: "Out of Order/OOO/Blocked", 209: "Vacant/Vacant/Ready for Inspection" };
    const bad = Object.entries(want).filter(([n, w]) => lbl(n) !== w).map(([n]) => n + "=" + lbl(n));
    record(SEC_AH, "POS", "AH5: Live room mapping keeps Superior/Deluxe types and labels due-in, stayover, occupied, vacant, due-out, checkout, OOO, clean, dirty and inspected correctly", bad.length === 0 && byN["202"].type === "Superior" && byN["203"].type === "Deluxe", bad.join(" ") || "all ok");

    // AH6: Night prep UI
    await switchRole(pAH, "Yuva");
    await clickTile(pAH, "Night Preparations");
    const floorsShown = await pAH.locator("[data-testid^='night-prep-floor-']").count();
    await pAH.locator("[data-testid='prepare-floor-1']").click(); await pAH.waitForTimeout(150);
    const prep1 = await pAH.locator("[data-testid='night-prep-floor-1']").innerText();
    await checkOverflow(pAH, "AH night prep", allOverflows);
    record(SEC_AH, "POS", "AH6: Night Shift sees all 8 Floor Linen Stores and marks a floor prepared", floorsShown === 8 && /Prepared by/.test(prep1), "floors=" + floorsShown);

    // AH7: room completion logs into the floor store
    await switchRole(pAH, "Siti");
    await clickTile(pAH, "Rooms & Cleaning");
    await pAH.getByRole("button", { name: "Open Room", exact: true }).first().click(); await pAH.waitForTimeout(200);
    await pAH.locator("button", { hasText: "Take all 8 (Quick Demo)" }).first().click(); await pAH.waitForTimeout(150);
    await pAH.locator(".btn.green.full").first().click(); await pAH.waitForTimeout(150);
    const storeNote = await pAH.locator("[data-testid='room-floor-store']").innerText();
    await checkOverflow(pAH, "AH room stock", allOverflows);
    await pAH.locator(".stockfoot button").first().click(); await pAH.waitForTimeout(150);
    await pAH.locator(".stockfoot button").first().click(); await pAH.waitForTimeout(150);
    await pAH.locator("button", { hasText: "Proceed cleaning" }).first().click(); await pAH.waitForTimeout(150);
    await pAH.locator("button", { hasText: "Cleaning finished" }).first().click(); await pAH.waitForTimeout(150);
    await pAH.locator("button", { hasText: "Take all 8 (Quick Demo)" }).first().click(); await pAH.waitForTimeout(150);
    await pAH.locator("button", { hasText: "Job completed" }).first().click(); await pAH.waitForTimeout(250);
    await goHome(pAH);
    await clickTile(pAH, "Laundry & Amenities");
    await pAH.locator("select[aria-label='Floor Linen Store']").selectOption("3"); await pAH.waitForTimeout(100);
    const card3 = await pAH.locator("[data-testid='floor-store-3']").innerText();
    await checkOverflow(pAH, "AH floor stores", allOverflows);
    record(SEC_AH, "POS", "AH7: Completing a room logs its linen and amenities against that floor's Linen Store", storeNote.includes("Floor 3 Linen Store") && Number((card3.match(/Room logs \((\d+)\)/) || [])[1]) === alloc.floorStore(st0, 3).roomLogs.length + 1, card3.replace(/\s+/g, " ").slice(0, 200));

    // AH8: End Shift UI variance
    await pAH.locator("button").filter({ hasText: "End of Shift" }).click(); await pAH.waitForTimeout(200);
    const endFloor = await pAH.locator("[data-testid='end-shift-floor']").innerText();
    const firstIn = pAH.locator("[data-testid='end-shift-clean'] input").first();
    const cur = Number(await firstIn.inputValue());
    await firstIn.fill(String(cur + 1)); await pAH.waitForTimeout(100);
    const varTxt = await pAH.locator("[data-testid='end-shift-variance']").innerText();
    const blocked = await pAH.locator("[data-testid='end-shift-submit']").isDisabled();
    await checkOverflow(pAH, "AH end shift", allOverflows);
    await pAH.locator("[data-testid='end-shift-check'] textarea").fill("One extra found");
    const ticks = pAH.locator("[data-testid='end-shift-check'] input[type='checkbox']");
    const tickCount = await ticks.count();
    for (let i = 0; i < tickCount; i++) await ticks.nth(i).check();
    await pAH.locator("[data-testid='end-shift-submit']").click(); await pAH.waitForTimeout(200);
    const doneTxt = await pAH.locator("[data-testid='end-shift-done']").innerText();
    record(SEC_AH, "POS", "AH8: End Shift inventory check computes variance, requires a reason and returns stock", endFloor.includes("Floor 3 Linen Store") && varTxt.includes("Variance found") && blocked && doneTxt.includes("returned to Main HK Store") && doneTxt.includes("Soiled Holding"), endFloor + " | " + doneTxt.slice(0, 120));

    // AH9: supervisor approves variance
    await switchRole(pAH, "Nurul");
    await clickTile(pAH, "Laundry & Amenities");
    const mgr3 = pAH.locator("[data-testid='floor-store-3']");
    await mgr3.locator("input").fill("Checked");
    await mgr3.locator("button", { hasText: "Approve with Note" }).click(); await pAH.waitForTimeout(150);
    const mgrTxt = await mgr3.innerText();
    await checkOverflow(pAH, "AH manager stores", allOverflows);
    record(SEC_AH, "POS", "AH9: Supervisor sees all 8 Floor Linen Stores and approves the variance", (await pAH.locator("[data-testid^='floor-store-']").count()) === 8 && mgrTxt.includes("Approved by"), mgrTxt.replace(/\s+/g, " ").slice(-120));

    // AH10: HOD confirms Mid-Shift EL
    await switchRole(pAH, "Farah");
    await clickTile(pAH, "Leave Application and Status");
    await pAH.locator("button").filter({ hasText: "Emergency Leave (EL)" }).click(); await pAH.waitForTimeout(150);
    await pAH.locator("main.app-main select").first().selectOption("att-0008");
    await pAH.locator("button", { hasText: "Mid-Shift EL" }).click(); await pAH.waitForTimeout(150);
    const elRoomTxt = await pAH.locator("[data-testid='el-current-room']").innerText();
    await checkOverflow(pAH, "AH EL", allOverflows);
    await pAH.locator("button", { hasText: "Confirm Mid-Shift EL" }).click(); await pAH.waitForTimeout(200);
    await goHome(pAH);
    await clickTile(pAH, "Rooms & Cleaning");
    const card203 = await pAH.locator("[data-testid='dispatch-room-card-203']").innerText();
    record(SEC_AH, "POS", "AH10: Confirming Mid-Shift EL releases the attendant's current room to another attendant or back to the dispatch pool", elRoomTxt.includes("Room 203") && !card203.includes("Mina") && /Rani|Lina|Unassigned/.test(card203), elRoomTxt + " | " + card203.replace(/\s+/g, " "));

    // AH11: no trolley wording left in source
    const srcFiles = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) srcFiles.push(p); } };
    walk(WEB_SRC);
    const leftovers = srcFiles.filter((f) => /trolleys|AttendantTrolley|trolleyChecks|floorPantryLinen|sliceWorkloads|StarterMix|Trolley/.test(fs.readFileSync(f, "utf8")));
    record(SEC_AH, "NEG", "AH11: Trolley and slice-and-dice code is removed from the app source", leftovers.length === 0, leftovers.join(", "));

    // AH12: live UI labels and workflow wiring
    const liveCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const lp = await liveCtx.newPage(); lp.setDefaultTimeout(8000);
    const lErr = [];
    lp.on("pageerror", (e) => lErr.push(e.message));
    const html = fs.readFileSync(path.join(WEB_DIST, "index.html"), "utf8");
    const js = fs.readFileSync(path.join(WEB_DIST, "app.js"), "utf8");
    const posts = [];
    const stores = core.emptyFloorStores("2026-12-28");
    stores[1] = core.stockFloorStore(stores[1], { "B.towel": 2 }, ["207"], "NIGHT STAFF", "2026-12-28T00:00:00Z", "2026-12-28");
    const wf = { date: "2026-12-28", serviceDate: "2026-12-29", extraBeds: {}, queue: [{ taskId: "t207", room: "207", floor: 2, kind: "checkout", code: "VD", priority: "", queuedAt: "2026-12-28T06:00:00Z", need: { "B.towel": 4 } }], stores, staff: [{ uid: "u_hk1", name: "BALRAJ SINGH", clockedIn: true, status: "Busy", currentFloor: 2 }], shortages: { 2: { "B.towel": 2 } }, soiled: { dirty: {}, stained: {} }, dutyHandovers: [], prep: { "2026-12-29": core.FLOORS.map((f) => ({ floor: f, rooms: f === 2 ? ["203"] : [], need: {} })) } };
    await lp.route("https://myoa-test.local/**", async (route) => {
      const u = new URL(route.request().url());
      const j = (b) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
      if (u.pathname === "/" || u.pathname === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: html });
      if (u.pathname === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: js });
      if (u.pathname === "/sw.js" || u.pathname === "/manifest.webmanifest" || u.pathname.startsWith("/icons/")) return route.fulfill({ status: 404, body: "" });
      if (u.pathname === "/api/auth/me") return j({ user: { uid: "u_hod", staffCode: "HK01", name: "YUVARAJAH A/L AMURUTHA LINGAM", mobile: "+60120000001", email: null, role: "hod", roles: ["hk_hod"], department: "Housekeeping", anywhere: false, active: true, mustChangePassword: false, canActAsHm: false }, impersonating: { active: false } });
      if (u.pathname === "/api/housekeeping/shift-staff") return j({ date: "2026-12-28", rosterPublished: true, staff: [{ uid: "u_hk1", name: "BALRAJ SINGH", role: "staff", shiftCode: "HK_8_5", dayType: "W", onShift: true }], workflow: wf });
      if (u.pathname === "/api/housekeeping/workflow") { posts.push(JSON.parse(route.request().postData() || "{}")); return j({ result: {}, workflow: wf }); }
      if (u.pathname === "/api/rooms") return j({ rooms: liveRooms.map((r) => (r.room_number === "207" ? { ...r, assigned_to_uid: "u_hk1", assigned_to_name: "BALRAJ SINGH", task_id: "t207", task_type: "checkout" } : r)) });
      if (u.pathname === "/api/settings") return j({ settings: {} });
      if (u.pathname === "/api/notifications") return j({ notifications: [] });
      return j({ users: [], items: [], otRequests: [], leaves: [], rosters: [], announcements: [], ledger: null, al: { entitlement: 8, used: 0 } });
    });
    await lp.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await lp.waitForTimeout(700);
    await clickTile(lp, "Rooms & Cleaning");
    await lp.locator("button", { hasText: "All Today's Rooms" }).first().click(); await lp.waitForTimeout(150);
    const r202 = await lp.locator(".grid-2 > .box").filter({ has: lp.locator("strong", { hasText: /^Room 202$/ }) }).first().innerText();
    const labelsOk = r202.includes("Superior") && r202.includes("Due-In") && r202.includes("Arrival") && !/\bVD\b|Standard|Checkout/.test(r202.split("\n").slice(0, 4).join(" "));
    await checkOverflow(lp, "AH live rooms", allOverflows);
    await goHome(lp);
    await clickTile(lp, "Laundry & Amenities");
    const topUpHidden = await lp.locator("[data-testid='floor-topup-btn-2']").count() === 0;
    await goHome(lp);
    await clickTile(lp, "Night Preparations");
    const prep2 = await lp.locator("[data-testid='night-prep-floor-2']").innerText();
    await lp.locator("[data-testid='prepare-floor-2']").click(); await lp.waitForTimeout(300);
    await checkOverflow(lp, "AH live prep", allOverflows);
    const wired = topUpHidden && posts.some((p) => p.action === "prepare_floor" && p.floor === 2 && p.serviceDate === "2026-12-29");
    record(SEC_AH, "POS", "AH12: Live UI shows Due-In/Arrival and Superior, hides top-up from non-owners, and Night Prep saves to the server", labelsOk && wired && prep2.includes("Rooms 203") && lErr.length === 0, JSON.stringify({ r202: r202.slice(0, 120), posts: posts.map((p) => p.action), lErr, topUpHidden }));
    await liveCtx.close();
    harvest("Floor-Stores-SecAH", envAH);
  } catch (e) { record(SEC_AH, "ERR", "Uncaught", false, e.message.slice(0, 300)); }
  await envAH.ctx.close();
}


// ==================== SECTION AI: ADMIN SETTINGS LIVE SHIFTS MANAGEMENT (VIEW ALL IMPORTED SHIFTS, ADD, EDIT, DEACTIVATE) ====================
{
  const SEC_AI = "Admin Shifts Management (Sec AI)";
  const DIST = WEB_DIST_PREFIX;
  const htmlAI = fs.readFileSync(DIST + "index.html", "utf8");
  const jsAI = fs.readFileSync(DIST + "app.js", "utf8");
  const adminUser = { uid: "u_adm", staffCode: "ADMIN", name: "HARVINDER SINGH", mobile: "", email: null, role: "hm", roles: ["hm"], department: "Management", extraViewDepts: [], anywhere: true, active: true, mustChangePassword: false, canActAsHm: true };
  // Mirrors live myoa-db: 26 imported Attendance shifts, 20 active + 6 inactive
  const seed = [
    ["ACC", "ACC", "Management", "09:00", "18:00", 1], ["ADMIN", "ADMIN", "Management", "08:30", "17:30", 1],
    ["ENG-M1", "MNT-M1", "Maintenance", "08:00", "17:00", 1], ["ENG-M2", "MNT-M2", "Maintenance", "12:00", "21:00", 1],
    ["ENG-Nizam", "MNT-Nizam", "Maintenance", "09:00", "18:00", 1], ["ENG_M3", "MNT 8AM-1PM", "Maintenance", "08:00", "13:00", 1],
    ["FO_1/2_DINESH", "FO_1/2_DINESH", "Front Office", "08:00", "13:00", 1], ["FO_AF", "FO_AF", "Front Office", "15:00", "23:00", 1],
    ["FO_DINESH", "FO_DINESH", "Front Office", "09:00", "18:00", 1], ["FO_M", "FO_M", "Front Office", "07:00", "15:00", 1],
    ["FO_N", "FO_N", "Front Office", "23:00", "08:00", 1], ["FO_REVS", "FO_REVS", "Front Office", "09:00", "18:00", 1],
    ["FO_RF", "FO_RF", "Front Office", "08:00", "17:00", 1], ["HK_1/2", "HK_1/2", "Housekeeping", "08:00", "13:00", 1],
    ["HK_M1", "HK_M1", "Housekeeping", "08:00", "17:00", 1], ["HK_M2", "HK_M2", "Housekeeping", "09:00", "18:00", 1],
    ["HK_M3", "HK_M3", "Housekeeping", "10:00", "19:00", 1], ["HK_M4", "HK_M4", "Housekeeping", "08:00", "16:00", 1],
    ["HK_M5", "HK_M5", "Management", "08:00", "17:00", 1], ["HK_N1", "HK_N1", "Housekeeping", "22:00", "07:00", 1],
    ["AD_830", "Office 8.30-6", "Management", "08:30", "17:30", 0], ["AD_9_6", "Office 9-6", "Management", "09:00", "18:00", 0],
    ["ENG_8_5", "MNT 8-5", "Maintenance", "08:00", "17:00", 0], ["FO_8_5", "FO 8-5", "Front Office", "08:00", "17:00", 0],
    ["HK_8_5", "HK 8-5", "Housekeeping", "08:00", "17:00", 0], ["REVS", "REVS", "Front Office", "09:00", "18:00", 0],
  ];
  const errsAI = { c: [], p: [], o: [] };

  async function aiEnv(vp) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: true });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [], overflows = [];
    page.on("console", (m) => { if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(m.location()?.url || ""))) consoleErrs.push(m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    const db = seed.map(([code, name, department, start_time, end_time, active]) => ({ code, name, department, start_time, end_time, break_minutes: 60, overnight: end_time < start_time ? 1 : 0, active }));
    const calls = [];
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const u = new URL(route.request().url());
      const p = u.pathname;
      const m = route.request().method();
      if (p === "/" || p === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlAI });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAI });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(DIST + "sw.js", "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(DIST + "manifest.webmanifest", "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(DIST + p) });
      const J = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
      if (p === "/api/auth/me") return J({ user: adminUser, impersonating: { active: false } });
      if (p === "/api/users") return J({ users: [adminUser] });
      if (p === "/api/shifts" && m === "GET") {
        const inc = u.searchParams.get("includeInactive") === "1";
        calls.push({ m, p, inc });
        return J({ shifts: db.filter((s) => inc || s.active === 1) });
      }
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
      const dm = /^\/api\/shifts\/(.+)$/.exec(p);
      if (dm && m === "DELETE") {
        const code = decodeURIComponent(dm[1]);
        calls.push({ m, p, code });
        const row = db.find((s) => s.code === code);
        if (!row) return J({ error: "SHIFT_NOT_FOUND" }, 404);
        row.active = 0;
        return J({ shift: row, deactivated: true });
      }
      return J({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], holidays: [], ledger: null, settings: {}, staff: [], al: { entitlement: 8, used: 0 } });
    });
    await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(900);
    const ov = async (label) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })); if (o.sw > o.iw + 1) overflows.push(label + " (" + o.sw + ">" + o.iw + ")"); };
    return { ctx, page, consoleErrs, pageErrs, overflows, ov, db, calls };
  }
  async function openShiftsWizard(page) {
    await page.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await page.waitForTimeout(200);
    await page.locator("main.app-main .tile-card").filter({ hasText: "Admin Settings" }).first().click(); await page.waitForTimeout(300);
    const wizBtns = page.locator("main.app-main button").filter({ hasText: "Open Wizard" });
    await wizBtns.nth(2).click(); await page.waitForTimeout(500);
  }

  for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const tag = vp.width < 800 ? "phone" : "desktop";
    const e = await aiEnv(vp);
    const pg = e.page;
    try {
      await openShiftsWizard(pg);
      const panel = pg.locator("[data-testid='shifts-management']");
      const panelVisible = await panel.isVisible().catch(() => false);
      await pg.locator("[data-testid='shifts-table'] tbody tr").first().waitFor({ timeout: 5000 }).catch(() => {});
      const rowCount = await pg.locator("[data-testid^='shift-row-']").count();
      const wizTxt = await pg.locator("main.app-main").innerText();
      const step1 = await pg.locator("main.app-main button").filter({ hasText: "Step 1 · Manual Setup" }).first().getAttribute("class").catch(() => "");
      const codes = ["HK_M1", "HK_1/2", "FO_N", "ENG-M1", "HK_8_5", "AD_830"];
      const missing = [];
      for (const c of codes) if ((await pg.locator("[data-testid='shift-row-" + c + "']").count()) === 0) missing.push(c);
      const cutoffOk = wizTxt.includes("Monthly Attendance Cutoff Day (Rule #7)");
      const payroll = /payroll/i.test(wizTxt) || /payroll/i.test(await pg.locator("body").innerText());
      const editBtns = await pg.locator("[data-testid^='shift-edit-']").count();
      const deactBtns = await pg.locator("[data-testid^='shift-deactivate-']").count();
      const reactBtns = await pg.locator("[data-testid^='shift-reactivate-']").count();
      const overnightBadge = await pg.locator("[data-testid='shift-row-FO_N']").innerText().catch(() => "");
      const maintShown = /Maintenance/.test(await pg.locator("[data-testid='shift-row-ENG-M1']").innerText().catch(() => ""));
      const engineering = /Engineering/.test(wizTxt);
      const askedAll = e.calls.some((c) => c.m === "GET" && c.inc);
      await e.ov("AI shifts list " + tag);
      record(SEC_AI, "POS", "AI1 (" + tag + "): Admin Settings → 3. Shifts & Clock Rules opens directly (no Step tabs) showing Shifts Management immediately with all 26 imported shifts (20 active + 6 inactive), Edit/Deactivate/Reactivate controls, overnight badge, Maintenance naming",
        panelVisible && rowCount === 26 && missing.length === 0 && editBtns === 26 && deactBtns === 20 && reactBtns === 6 && /Overnight/.test(overnightBadge) && maintShown && !engineering && askedAll && !/Step 1 · Manual Setup|Step 2 · Import/.test(wizTxt),
        "panel=" + panelVisible + " rows=" + rowCount + " missing=" + JSON.stringify(missing) + " edit=" + editBtns + " deact=" + deactBtns + " react=" + reactBtns + " step1cls=" + step1 + " askedAll=" + askedAll);
      record(SEC_AI, "NEG", "AI2 (" + tag + "): Shifts wizard shows 'Monthly Attendance Cutoff Day (Rule #7)' and zero 'Payroll' wording",
        cutoffOk && !payroll, "cutoffOk=" + cutoffOk + " payroll=" + payroll);

      // Department filter + search
      await pg.locator("[data-testid='shift-dept-filter']").selectOption("Maintenance"); await pg.waitForTimeout(200);
      const maintRows = await pg.locator("[data-testid^='shift-row-']").count();
      await pg.locator("[data-testid='shift-dept-filter']").selectOption("all");
      await pg.locator("[data-testid='shift-search']").fill("FO_N"); await pg.waitForTimeout(200);
      const searchRows = await pg.locator("[data-testid^='shift-row-']").count();
      await pg.locator("[data-testid='shift-search']").fill(""); await pg.waitForTimeout(200);
      record(SEC_AI, "POS", "AI3 (" + tag + "): Department filter (Maintenance → 5) and search (FO_N → 1) narrow the shifts list",
        maintRows === 5 && searchRows === 1, "maintRows=" + maintRows + " searchRows=" + searchRows);

      // Add
      await pg.locator("[data-testid='shift-add-btn']").click(); await pg.waitForTimeout(200);
      const deptOpts = await pg.locator("[data-testid='shift-form-dept'] option").allInnerTexts();
      await pg.locator("[data-testid='shift-form-code']").fill("hk_test");
      await pg.locator("[data-testid='shift-form-name']").fill("HK Test Shift");
      await pg.locator("[data-testid='shift-form-dept']").selectOption("Housekeeping");
      await pg.locator("[data-testid='shift-form-start']").fill("07:30");
      await pg.locator("[data-testid='shift-form-end']").fill("16:30");
      await pg.locator("[data-testid='shift-form-break']").fill("45");
      await e.ov("AI add form " + tag);
      await pg.locator("[data-testid='shift-form-save']").click(); await pg.waitForTimeout(500);
      const addCall = e.calls.find((c) => c.m === "POST" && c.body && String(c.body.code).toUpperCase() === "HK_TEST");
      const addedRow = await pg.locator("[data-testid='shift-row-HK_TEST']").innerText().catch(() => "");
      const rowsAfterAdd = await pg.locator("[data-testid^='shift-row-']").count();
      record(SEC_AI, "POS", "AI4 (" + tag + "): Add Shift posts to /api/shifts and the new shift appears in the refreshed list (27 rows); department dropdown includes Maintenance",
        !!addCall && addCall.body.startTime === "07:30" && addCall.body.endTime === "16:30" && Number(addCall.body.breakMinutes) === 45 && addCall.body.department === "Housekeeping" && /HK Test Shift/.test(addedRow) && /07:30–16:30/.test(addedRow) && rowsAfterAdd === 27 && deptOpts.includes("Maintenance") && !deptOpts.includes("Engineering"),
        "call=" + JSON.stringify(addCall) + " row=" + JSON.stringify(addedRow) + " rows=" + rowsAfterAdd + " depts=" + JSON.stringify(deptOpts));

      // Edit
      await pg.locator("[data-testid='shift-edit-HK_TEST']").click(); await pg.waitForTimeout(200);
      const codeDisabled = await pg.locator("[data-testid='shift-form-code']").isDisabled();
      await pg.locator("[data-testid='shift-form-name']").fill("HK Test Shift Edited");
      await pg.locator("[data-testid='shift-form-end']").fill("17:00");
      await pg.locator("[data-testid='shift-form-dept']").selectOption("Maintenance");
      await pg.locator("[data-testid='shift-form-save']").click(); await pg.waitForTimeout(500);
      const editCall = e.calls.filter((c) => c.m === "POST" && c.body && String(c.body.code).toUpperCase() === "HK_TEST").pop();
      const editedRow = await pg.locator("[data-testid='shift-row-HK_TEST']").innerText().catch(() => "");
      const dbEdited = e.db.find((s) => s.code === "HK_TEST");
      record(SEC_AI, "POS", "AI5 (" + tag + "): Edit Shift saves name, end time and department via POST /api/shifts (code locked) and the table refreshes",
        codeDisabled && !!editCall && editCall.body.name === "HK Test Shift Edited" && editCall.body.endTime === "17:00" && editCall.body.department === "Maintenance" && /HK Test Shift Edited/.test(editedRow) && /Maintenance/.test(editedRow) && /07:30–17:00/.test(editedRow) && dbEdited && dbEdited.name === "HK Test Shift Edited",
        "locked=" + codeDisabled + " call=" + JSON.stringify(editCall) + " row=" + JSON.stringify(editedRow));

      // Deactivate (with confirm)
      await pg.locator("[data-testid='shift-deactivate-HK_TEST']").click(); await pg.waitForTimeout(150);
      await pg.locator("[data-testid='shift-deactivate-confirm']").click(); await pg.waitForTimeout(500);
      const delCall = e.calls.find((c) => c.m === "DELETE" && c.code === "HK_TEST");
      const deactRow = await pg.locator("[data-testid='shift-row-HK_TEST']").innerText().catch(() => "");
      const dbDeact = e.db.find((s) => s.code === "HK_TEST");
      const reactVisible = (await pg.locator("[data-testid='shift-reactivate-HK_TEST']").count()) === 1;
      await e.ov("AI after deactivate " + tag);
      record(SEC_AI, "POS", "AI6 (" + tag + "): Deactivate Shift calls DELETE /api/shifts/:code (soft-deactivate, row kept) and the shift shows Inactive with Reactivate",
        !!delCall && !!dbDeact && dbDeact.active === 0 && /Inactive/.test(deactRow) && reactVisible,
        "del=" + JSON.stringify(delCall) + " db=" + JSON.stringify(dbDeact) + " row=" + JSON.stringify(deactRow));

      // Reload: changes persist from the server
      await pg.reload({ waitUntil: "domcontentloaded" }); await pg.waitForTimeout(900);
      await openShiftsWizard(pg);
      await pg.locator("[data-testid='shifts-table'] tbody tr").first().waitFor({ timeout: 5000 }).catch(() => {});
      const reloadRow = await pg.locator("[data-testid='shift-row-HK_TEST']").innerText().catch(() => "");
      const reloadCount = await pg.locator("[data-testid^='shift-row-']").count();
      await e.ov("AI reload " + tag);
      record(SEC_AI, "POS", "AI7 (" + tag + "): After reload the edited + deactivated shift is still listed from the server (27 rows, Inactive)",
        reloadCount === 27 && /HK Test Shift Edited/.test(reloadRow) && /Inactive/.test(reloadRow), "rows=" + reloadCount + " row=" + JSON.stringify(reloadRow));

      // GR-98: Shifts & Clock Rules is a single page (no Step 2) with the CSV import and no embedded Public Holidays
      const stepTabs = await pg.locator("main.app-main button").filter({ hasText: "Step 2 · Import / Extra" }).count();
      const holEmbedded = await pg.locator("[data-admin-national-holidays='1']").count();
      const importShown = await pg.locator("[data-testid='shifts-csv-import']").count();
      const mgmtShown = await pg.locator("[data-testid='shifts-management']").count();
      const aiTxt = await pg.locator("main.app-main").innerText();
      await e.ov("AI shifts single page " + tag);
      record(SEC_AI, "POS", "AI8 (" + tag + "): 3. Shifts & Clock Rules opens as one page with Shifts Management + import, no Step 2 tab and no embedded Public Holidays",
        stepTabs === 0 && holEmbedded === 0 && importShown === 1 && mgmtShown === 1 && !/Malaysia National Holidays/.test(aiTxt) && !/payroll/i.test(aiTxt), "stepTabs=" + stepTabs + " holEmbedded=" + holEmbedded + " import=" + importShown + " mgmt=" + mgmtShown);
    } catch (err) { record(SEC_AI, "ERR", "Uncaught AI " + tag, false, err.message.slice(0, 300)); }
    errsAI.c.push(...e.consoleErrs); errsAI.p.push(...e.pageErrs); errsAI.o.push(...e.overflows);
    await e.ctx.close();
  }

  // Offline preview: Step 1 shows the shifts list and local Add / Edit / Deactivate work
  {
    const env = await freshPage({ width: 390, height: 844 }, true);
    const pg = env.page;
    try {
      await switchRole(pg, "Irfan");
      await clickTile(pg, "Admin Settings");
      const wizBtns = pg.locator("main.app-main button").filter({ hasText: "Open Wizard" });
      await wizBtns.nth(2).click(); await pg.waitForTimeout(300);
      const before = await pg.locator("[data-testid^='shift-row-']").count();
      const txt = await pg.locator("main.app-main").innerText();
      await pg.locator("[data-testid='shift-add-btn']").click(); await pg.waitForTimeout(150);
      await pg.locator("[data-testid='shift-form-code']").fill("OFF-1");
      await pg.locator("[data-testid='shift-form-name']").fill("Offline Shift");
      await pg.locator("[data-testid='shift-form-save']").click(); await pg.waitForTimeout(200);
      await pg.locator("[data-testid='shift-edit-OFF-1']").click(); await pg.waitForTimeout(150);
      await pg.locator("[data-testid='shift-form-name']").fill("Offline Shift Edited");
      await pg.locator("[data-testid='shift-form-save']").click(); await pg.waitForTimeout(200);
      const edited = await pg.locator("[data-testid='shift-row-OFF-1']").innerText().catch(() => "");
      await pg.locator("[data-testid='shift-deactivate-OFF-1']").click(); await pg.waitForTimeout(150);
      await pg.locator("[data-testid='shift-deactivate-confirm']").click(); await pg.waitForTimeout(200);
      const deact = await pg.locator("[data-testid='shift-row-OFF-1']").innerText().catch(() => "");
      await checkOverflow(pg, "AI offline shifts", allOverflows);
      record(SEC_AI, "POS", "AI9: Offline preview Step 1 lists shifts and supports local Add, Edit and Deactivate with zero Payroll wording",
        before > 0 && (await pg.locator("[data-testid='shifts-management']").count()) === 1 && /Offline Shift Edited/.test(edited) && /Inactive/.test(deact) && !/payroll/i.test(txt) && txt.includes("Monthly Attendance Cutoff Day"),
        "before=" + before + " edited=" + JSON.stringify(edited) + " deact=" + JSON.stringify(deact));
    } catch (err) { record(SEC_AI, "ERR", "Uncaught AI9", false, err.message.slice(0, 300)); }
    harvest("Shifts-SecAI-offline", env); await env.ctx.close();
  }

  record(SEC_AI, "POS", "AI10: Section AI flows have 0 console errors, 0 page errors, 0 horizontal overflows",
    errsAI.c.length === 0 && errsAI.p.length === 0 && errsAI.o.length === 0,
    "console=" + JSON.stringify(errsAI.c.slice(0, 4)) + " page=" + JSON.stringify(errsAI.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAI.o));
}


// ==================== SECTION AJ: PUBLIC HOLIDAYS BY YEAR (2026 / 2027 / 2028 SELECTOR) ====================
{
  const SEC_AJ = "Holiday Year Selector (Sec AJ)";
  if (!SHOW_PUBLIC_HOLIDAYS_UI) {
    const envHidden = await freshPage({ width: 390, height: 844 }, true);
    const pgHidden = envHidden.page;
    try {
      await switchRole(pgHidden, "Siti");
      const staffHome = await bodyText(pgHidden);
      await switchRole(pgHidden, "Irfan");
      await clickTile(pgHidden, "Admin Settings");
      const adminTxt = await bodyText(pgHidden);
      record(SEC_AJ, "POS", "AJ1: Staff and Admin holiday year selectors stay hidden while SHOW_PUBLIC_HOLIDAYS_UI is false",
        !staffHome.includes("Malaysia National Holidays") && (await pgHidden.locator("[data-national-holidays='1'], [data-admin-national-holidays='1'], [data-testid='admin-settings-tile-holidays']").count()) === 0 && !adminTxt.includes("Malaysia National Holidays") && !adminTxt.includes("4. Public Holidays"),
        "staffTile=" + staffHome.includes("Malaysia National Holidays") + " adminTile=" + adminTxt.includes("4. Public Holidays"));
    } catch (err) { record(SEC_AJ, "ERR", "Uncaught AJ hidden", false, err.message.slice(0, 300)); }
    await envHidden.ctx.close();
  } else {
  const DIST_AJ = WEB_DIST_PREFIX;
  const htmlAJ = fs.readFileSync(DIST_AJ + "index.html", "utf8");
  const jsAJ = fs.readFileSync(DIST_AJ + "app.js", "utf8");
  const errsAJ = { c: [], p: [], o: [] };
  const klYearAJ = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 4);
  // Mirrors live myoa-db national_holidays: 19 (2026) + 22 (2027) + 20 (2028) = 61
  const holAJ = [];
  const mk = (d, name, state) => holAJ.push({ date: d, name, state, source: "test" });
  ["2026-01-01|New Year's Day|KL","2026-02-01|Thaipusam|KL","2026-02-02|Federal Territory Day|KL","2026-02-17|Chinese New Year|National","2026-02-18|Chinese New Year (2nd day)|National","2026-03-07|Nuzul Al-Quran|KL","2026-03-21|Hari Raya Aidilfitri|National","2026-03-22|Hari Raya Aidilfitri (2nd day)|National","2026-03-23|Hari Raya Aidilfitri (replacement)|National","2026-05-01|Labour Day|National","2026-05-27|Hari Raya Haji|National","2026-05-31|Wesak Day|National","2026-06-01|Yang di-Pertuan Agong's Birthday|National","2026-06-17|Awal Muharram|National","2026-08-25|Prophet Muhammad's Birthday|National","2026-08-31|National Day|National","2026-09-16|Malaysia Day|National","2026-11-08|Deepavali|National","2026-12-25|Christmas Day|National"].forEach((s) => mk(...s.split("|")));
  ["2027-01-01|New Year's Day|KL","2027-01-22|Thaipusam|KL","2027-02-01|Federal Territory Day|KL","2027-02-06|Chinese New Year|National","2027-02-07|Chinese New Year (2nd day)|National","2027-02-08|Chinese New Year (replacement)|National","2027-02-24|Nuzul Al-Quran|KL","2027-03-10|Hari Raya Aidilfitri|National","2027-03-11|Hari Raya Aidilfitri (2nd day)|National","2027-05-01|Labour Day|National","2027-05-17|Hari Raya Haji|National","2027-05-20|Wesak Day|National","2027-06-01|Yang di-Pertuan Agong's Birthday|National","2027-06-06|Awal Muharram|National","2027-06-07|Yang di-Pertuan Agong's Birthday|National","2027-06-08|Replacement Awal Muuharram|National","2027-08-15|Prophet Muhammad's Birthday|National","2027-08-16|Replacement Prophet Muhammad's Birthday|National","2027-08-31|National Day|National","2027-09-16|Malaysia Day|National","2027-10-28|Deepavali|National","2027-12-25|Christmas|National"].forEach((s) => mk(...s.split("|")));
  ["2028-01-01|New Year's Day|KL","2028-01-26|Chinese New Year|National","2028-01-27|Chinese New Year (2nd day)|National","2028-02-01|Federal Territory Day|KL","2028-02-09|Thaipusam|KL","2028-02-13|Nuzul Al-Quran|KL","2028-02-14|Nuzul Al-Quran (replacement)|KL","2028-02-27|Hari Raya Aidilfitri|National","2028-02-28|Hari Raya Aidilfitri (2nd day)|National","2028-02-29|Hari Raya Aidilfitri (replacement)|National","2028-05-01|Labour Day|National","2028-05-05|Hari Raya Haji|National","2028-05-09|Wesak Day|National","2028-05-25|Awal Muharram|National","2028-06-05|Yang di-Pertuan Agong's Birthday|National","2028-08-03|Prophet Muhammad's Birthday|National","2028-08-31|National Day|National","2028-09-16|Malaysia Day|National","2028-10-17|Deepavali|National","2028-12-25|Christmas Day|National"].forEach((s) => mk(...s.split("|")));
  const usersAJ = {
    staff: { uid: "u_siti", staffCode: "0007", name: "SITI AMINAH", mobile: "", email: null, role: "hk_staff", roles: ["hk_staff"], department: "Housekeeping", extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false, canActAsHm: false },
    admin: { uid: "u_adm", staffCode: "ADMIN", name: "HARVINDER SINGH", mobile: "", email: null, role: "hm", roles: ["hm"], department: "Management", extraViewDepts: [], anywhere: true, active: true, mustChangePassword: false, canActAsHm: true },
  };
  async function ajEnv(vp, who) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: true });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [], overflows = [];
    page.on("console", (m) => { if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(m.location()?.url || ""))) consoleErrs.push(m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    const db = holAJ.map((h) => ({ ...h }));
    const calls = [];
    const actor = usersAJ[who];
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const u = new URL(route.request().url());
      const p = u.pathname;
      const m = route.request().method();
      if (p === "/" || p === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlAJ });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAJ });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(DIST_AJ + "sw.js", "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(DIST_AJ + "manifest.webmanifest", "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(DIST_AJ + p) });
      const J = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
      if (p === "/api/auth/me") return J({ user: actor, impersonating: { active: false } });
      if (p === "/api/users") return J({ users: [actor] });
      if (p === "/api/holidays") {
        if (m === "POST") { const b = JSON.parse(route.request().postData() || "{}"); calls.push({ m, p, body: b }); const i = db.findIndex((h) => h.date === b.date); const row = { date: b.date, name: b.name, state: b.state || "National", source: "manual" }; if (i >= 0) db[i] = row; else db.push(row); return J({ holiday: row }, 201); }
        return J({ holidays: [...db].sort((a, b) => a.date.localeCompare(b.date)) });
      }
      const hd = /^\/api\/holidays\/(\d{4}-\d{2}-\d{2})$/.exec(p);
      if (hd && m === "DELETE") { calls.push({ m, p }); const i = db.findIndex((h) => h.date === hd[1]); if (i >= 0) db.splice(i, 1); return J({ deleted: true, date: hd[1] }); }
      if (p === "/api/shifts") return J({ shifts: [] });
      return J({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], holidays: [], ledger: null, settings: {}, staff: [], al: { entitlement: 8, used: 0 } });
    });
    await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(900);
    const ov = async (label) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })); if (o.sw > o.iw + 1) overflows.push(label + " (" + o.sw + ">" + o.iw + ")"); };
    return { ctx, page, consoleErrs, pageErrs, overflows, ov, db, calls };
  }
  async function openTileAJ(page, text) {
    const back = page.locator("[data-testid='nav-back-btn']");
    for (let i = 0; i < 4 && (await back.count()) > 0; i++) { await back.first().click().catch(() => {}); await page.waitForTimeout(200); }
    for (const hub of ["Personal", "Home", "More"]) {
      const b = page.locator(".bottom-nav button").filter({ hasText: hub }).first();
      if ((await b.count()) > 0) { await b.click().catch(() => {}); await page.waitForTimeout(250); }
      if ((await page.locator("main.app-main .tile-card").filter({ hasText: text }).count()) > 0) break;
    }
    const tile = page.locator("main.app-main .tile-card").filter({ hasText: text }).first();
    if ((await tile.count()) === 0) return false;
    await tile.click(); await page.waitForTimeout(400);
    return true;
  }
  const tabsOf = async (scope, page) => (await page.locator("[data-holiday-year-selector='" + scope + "'] [data-holiday-year]").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  const datesOf = async (loc) => (await loc.locator(".box.soft .small").allInnerTexts()).map((t) => t.trim()).filter((t) => /^\d{4}-\d{2}-\d{2}$/.test(t));
  const sortedAsc = (arr) => arr.every((d, i) => i === 0 || arr[i - 1] <= d);
  const activeTab = async (scope, page) => page.locator("[data-holiday-year-selector='" + scope + "'] [aria-selected='true']").getAttribute("data-holiday-year").catch(() => null);

  for (const vp of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const tag = vp.width + "px";
    // Staff read-only view
    {
      const e = await ajEnv(vp, "staff");
      const pg = e.page;
      try {
        const opened = await openTileAJ(pg, "Malaysia National Holidays");
        const sel = pg.locator("[data-holiday-year-selector='staff']");
        const selBox = (await sel.count()) ? await sel.boundingBox() : null;
        const listBox = await pg.locator("[data-national-holidays='1']").boundingBox().catch(() => null);
        const above = !!selBox && !!listBox && selBox.y < listBox.y;
        const tabs0 = await tabsOf("staff", pg);
        const def = await activeTab("staff", pg);
        const box = pg.locator("[data-national-holidays='1']");
        const d0 = await datesOf(box);
        const edits = await box.locator("input, button, select").count();
        await e.ov("AJ staff default " + tag);
        const perYear = {};
        for (const y of ["2026", "2027", "2028"]) {
          await sel.locator("[data-holiday-year='" + y + "']").click(); await pg.waitForTimeout(200);
          const ds = await datesOf(box);
          perYear[y] = { active: await activeTab("staff", pg), n: ds.length, onlyYear: ds.every((d) => d.startsWith(y)), asc: sortedAsc(ds), first: ds[0], last: ds[ds.length - 1] };
          await e.ov("AJ staff " + y + " " + tag);
        }
        const txt28 = await box.innerText();
        const okYears = perYear["2026"].n === 19 && perYear["2027"].n === 22 && perYear["2028"].n === 20 && ["2026", "2027", "2028"].every((y) => perYear[y].active === y && perYear[y].onlyYear && perYear[y].asc);
        record(SEC_AJ, "POS", "AJ1 (" + tag + "): Staff Malaysia National Holidays has a 2026 / 2027 / 2028 selector above the list with counts 19 / 22 / 20, defaults to the current year " + klYearAJ + ", and each year shows only that year's holidays sorted by date",
          opened && above && JSON.stringify(tabs0) === JSON.stringify(["2026 (19)", "2027 (22)", "2028 (20)"]) && def === klYearAJ && d0.every((d) => d.startsWith(klYearAJ)) && okYears && edits === 0 && /2028-02-09/.test(txt28) && /Thaipusam/.test(txt28),
          "opened=" + opened + " above=" + above + " tabs=" + JSON.stringify(tabs0) + " default=" + def + " edits=" + edits + " perYear=" + JSON.stringify(perYear));
      } catch (err) { record(SEC_AJ, "ERR", "Uncaught AJ1 " + tag, false, err.message.slice(0, 300)); }
      errsAJ.c.push(...e.consoleErrs); errsAJ.p.push(...e.pageErrs); errsAJ.o.push(...e.overflows);
      await e.ctx.close();
    }
    // HR / Admin view
    {
      const e = await ajEnv(vp, "admin");
      const pg = e.page;
      try {
        await openTileAJ(pg, "Admin Settings");
        const wizBtns = pg.locator("main.app-main button").filter({ hasText: "Open Wizard" });
        await pg.locator("[data-testid='admin-settings-tile-holidays'] button").filter({ hasText: "Open Wizard" }).first().click(); await pg.waitForTimeout(400);
        const panel = pg.locator("[data-admin-national-holidays='1']");
        const sel = panel.locator("[data-holiday-year-selector='admin']");
        const tabs0 = await tabsOf("admin", pg);
        const def = await activeTab("admin", pg);
        const h3 = await panel.locator("h3").first().boundingBox().catch(() => null);
        const selBox = (await sel.count()) ? await sel.boundingBox() : null;
        const firstRow = await panel.locator(".box.soft").first().boundingBox().catch(() => null);
        const atTop = !!selBox && !!firstRow && selBox.y < firstRow.y && !!h3 && selBox.y > h3.y;
        const perYear = {};
        const picker = {};
        for (const y of ["2026", "2027", "2028"]) {
          await sel.locator("[data-holiday-year='" + y + "']").click(); await pg.waitForTimeout(200);
          const ds = await datesOf(panel);
          perYear[y] = { active: await activeTab("admin", pg), n: ds.length, onlyYear: ds.every((d) => d.startsWith(y)), asc: sortedAsc(ds) };
          picker[y] = await panel.locator("input[aria-label='Holiday date']").inputValue();
          await e.ov("AJ admin " + y + " " + tag);
        }
        const okYears = perYear["2026"].n === 19 && perYear["2027"].n === 22 && perYear["2028"].n === 20 && ["2026", "2027", "2028"].every((y) => perYear[y].active === y && perYear[y].onlyYear && perYear[y].asc);
        const pickerOk = picker["2026"] === "2026-01-01" && picker["2027"] === "2027-01-01" && picker["2028"] === "2028-01-01";
        record(SEC_AJ, "POS", "AJ2 (" + tag + "): HR/Admin Malaysia National Holidays panel has the 2026 / 2027 / 2028 selector at the top with counts 19 / 22 / 20, defaults to " + klYearAJ + ", filters + sorts by year, and the date picker defaults to the selected year",
          JSON.stringify(tabs0) === JSON.stringify(["2026 (19)", "2027 (22)", "2028 (20)"]) && def === klYearAJ && atTop && okYears && pickerOk,
          "tabs=" + JSON.stringify(tabs0) + " default=" + def + " atTop=" + atTop + " perYear=" + JSON.stringify(perYear) + " picker=" + JSON.stringify(picker));

        if (vp.width !== 390) {
          // Add a 2027 holiday while viewing 2028 → switches to 2027 and shows it
          await panel.locator("input[aria-label='Holiday date']").fill("2027-12-31");
          await panel.locator("input[placeholder='Holiday name...']").fill("AJ Test Holiday");
          await panel.locator("button", { hasText: "Add Holiday" }).click(); await pg.waitForTimeout(600);
          const afterActive = await activeTab("admin", pg);
          const afterTxt = await panel.innerText();
          const posted = e.calls.some((c) => c.m === "POST" && c.body && c.body.date === "2027-12-31");
          const tabsAfter = await tabsOf("admin", pg);
          await e.ov("AJ admin add " + tag);
          record(SEC_AJ, "POS", "AJ3 (" + tag + "): Adding a holiday dated 2027-12-31 while viewing 2028 saves it and switches the selector to 2027 so the new holiday is visible (2027 count 23)",
            posted && afterActive === "2027" && /AJ Test Holiday/.test(afterTxt) && /2027-12-31/.test(afterTxt) && tabsAfter.includes("2027 (23)"),
            "posted=" + posted + " active=" + afterActive + " tabs=" + JSON.stringify(tabsAfter) + " shown=" + JSON.stringify(afterTxt.slice(0, 160)));
        }
      } catch (err) { record(SEC_AJ, "ERR", "Uncaught AJ admin " + tag, false, err.message.slice(0, 300)); }
      errsAJ.c.push(...e.consoleErrs); errsAJ.p.push(...e.pageErrs); errsAJ.o.push(...e.overflows);
      await e.ctx.close();
    }
  }

  // Offline preview (file://): staff + admin selectors work on the built-in list
  {
    const env = await freshPage({ width: 390, height: 844 }, true);
    const pg = env.page;
    try {
      await switchRole(pg, "Siti");
      await clickTile(pg, "Malaysia National Holidays");
      const tabs = await tabsOf("staff", pg);
      const def = await activeTab("staff", pg);
      const box = pg.locator("[data-national-holidays='1']");
      const d26 = await box.innerText();
      await pg.locator("[data-holiday-year-selector='staff'] [data-holiday-year='2027']").click(); await pg.waitForTimeout(200);
      const d27 = await box.innerText();
      await pg.locator("[data-holiday-year-selector='staff'] [data-holiday-year='2028']").click(); await pg.waitForTimeout(200);
      const d28 = await box.innerText();
      await checkOverflow(pg, "AJ offline staff holidays", allOverflows);
      await switchRole(pg, "Irfan");
      await clickTile(pg, "Admin Settings");
      await pg.locator("[data-testid='admin-settings-tile-holidays'] button").filter({ hasText: "Open Wizard" }).first().click(); await pg.waitForTimeout(300);
      const adminTabs = await tabsOf("admin", pg);
      await pg.locator("[data-holiday-year-selector='admin'] [data-holiday-year='2027']").click(); await pg.waitForTimeout(200);
      const admin27 = await pg.locator("[data-admin-national-holidays='1']").innerText();
      await checkOverflow(pg, "AJ offline admin holidays", allOverflows);
      record(SEC_AJ, "POS", "AJ4: Offline preview staff and Admin holiday screens show the 2026 / 2027 / 2028 selector and switch years cleanly",
        tabs.length === 3 && /^2026 \(/.test(tabs[0]) && /^2027 \(/.test(tabs[1]) && /^2028 \(/.test(tabs[2]) && def === klYearAJ && /2026-12-25/.test(d26) && !/2027-/.test(d26) && /2027-01-01/.test(d27) && !/2026-/.test(d27) && /No public holidays listed for 2028/.test(d28) && adminTabs.length === 3 && /2027-02-06/.test(admin27) && !/2026-12-25/.test(admin27),
        "tabs=" + JSON.stringify(tabs) + " def=" + def + " adminTabs=" + JSON.stringify(adminTabs) + " d27=" + JSON.stringify(d27.slice(0, 120)) + " d28=" + JSON.stringify(d28.slice(0, 160)));
    } catch (err) { record(SEC_AJ, "ERR", "Uncaught AJ4", false, err.message.slice(0, 300)); }
    harvest("Holidays-SecAJ-offline", env); await env.ctx.close();
  }

  record(SEC_AJ, "POS", "AJ5: Section AJ flows have 0 console errors, 0 page errors, 0 horizontal overflows",
    errsAJ.c.length === 0 && errsAJ.p.length === 0 && errsAJ.o.length === 0,
    "console=" + JSON.stringify(errsAJ.c.slice(0, 4)) + " page=" + JSON.stringify(errsAJ.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAJ.o));
  }
}
}
