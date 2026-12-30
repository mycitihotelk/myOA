import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "rooms-users-pci";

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


// ==================== SECTION AM: VD-ONLY STATUS PILLS, BY NAMES, NEXT ASSIGNED, LIVE DATA, NIGHT CHECKLIST ====================
{
  const SEC_AM = "VD Queue, By Names, Next Assigned, Live Data & Night Checklist (Sec AM)";
  const errsAM = { c: [], p: [], o: [] };
  const DIST_AM = WEB_DIST_PREFIX;
  const htmlAM = fs.readFileSync(DIST_AM + "index.html", "utf8");
  const jsAM = fs.readFileSync(DIST_AM + "app.js", "utf8");
  const hkHodAM = { uid: "u_yuva", staffCode: "0001", name: "YUVARAJAH A/L AMURUTHA LINGAM", mobile: "", email: null, role: "hod", roles: ["hk_hod"], department: "Housekeeping", extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false, canActAsHm: false };
  const nightAM = { uid: "u_night", staffCode: "0099", name: "NIGHT HK TESTER", mobile: "", email: null, role: "staff", roles: ["hk_staff"], department: "Housekeeping", extraViewDepts: [], anywhere: false, active: true, mustChangePassword: false };
  const BD = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const mk = (n, occ, clean, insp, extra = {}) => ({ room_number: n, floor: Math.floor(Number(n) / 100), room_type: "Superior", occupancy_status: occ, cleanliness_status: clean, inspection_status: insp, block_status: "none", maintenance_status: "ok", pms_stay_kind: occ, pms_synced_at: new Date().toISOString(), ...extra });
  const t0 = Date.now();
  const iso = (minAgo) => new Date(t0 - minAgo * 60000).toISOString();
  // Live-like VD dataset
  const roomsAM = [
    mk("101", "due_out", "dirty", "pending", { pms_stay_kind: "due_out" }),                                  // Checkout Pending
    mk("102", "due_out", "clean", "inspected", { pms_stay_kind: "due_out" }),                                 // Checkout Pending
    mk("103", "vacant", "dirty", "pending", { pms_stay_kind: "departed_today" }),                            // Dirty / Waiting (unassigned)
    mk("104", "due_in", "dirty", "pending", { pms_stay_kind: "arrival_expected_after_checkout", assigned_to_uid: "u_balraj", assigned_to_name: "BALRAJ SINGH" }), // Dirty / Waiting (assigned)
    mk("105", "vacant", "dirty", "pending", { pms_stay_kind: "departed_today", assigned_to_uid: "u_chahat", assigned_to_name: "CHAHAT ALI" }),                   // Dirty / Waiting (assigned)
    mk("201", "vacant", "in_progress", "pending", { pms_stay_kind: "departed_today", assigned_to_uid: "u_balraj", assigned_to_name: "BALRAJ SINGH", task_status: "in_progress", task_started_at: iso(10), task_expected_finish_at: new Date(t0 + 20 * 60000).toISOString() }),
    mk("202", "vacant", "clean", "pending", { pms_stay_kind: "departed_today", assigned_to_uid: "u_chahat", assigned_to_name: "CHAHAT ALI", task_status: "completed", task_started_at: iso(60), task_completed_at: iso(38) }),
    mk("203", "vacant", "clean", "inspected", { pms_stay_kind: "departed_today", assigned_to_uid: "u_balraj", assigned_to_name: "BALRAJ SINGH", task_status: "inspected", task_started_at: iso(120), task_completed_at: iso(95) }),
    mk("301", "stayover", "dirty", "pending"),                                                               // unrequested stayover -> never Dirty / Waiting
    mk("302", "stayover", "dirty", "pending"),                                                               // unrequested stayover
    mk("303", "stayover", "dirty", "pending", { pms_dirty_reason: "Make room dirty from Night Audit" }),      // stayover -> never Dirty / Waiting
    mk("304", "stayover", "clean", "inspected"),
    { ...mk("401", "vacant", "dirty", "pending"), block_status: "ooo", is_blocked: 1, pms_stay_kind: "blocked_ooo" },
  ];
  const staleSnap = { businessDate: new Date(Date.parse(BD + "T00:00:00Z") - 86400000).toISOString().slice(0, 10), rooms: [
    { roomNo: "103", stayKind: "stayover", occupancy: "stayover", guest: { guestName: "STALE GUEST 103", folioNo: "FN161528", checkIn: "2026-12-26", checkOut: "2026-12-28" } },
    { roomNo: "301", stayKind: "stayover", occupancy: "stayover", guest: { guestName: "STALE GUEST 301", folioNo: "FN161451" } },
  ] };
  const staffAM = [
    { uid: "u_balraj", name: "BALRAJ SINGH", role: "staff", shiftCode: "HK_M3", shiftStart: "09:00", shiftEnd: "19:00", dayType: "W", onShift: true },
    { uid: "u_chahat", name: "CHAHAT ALI", role: "staff", shiftCode: "HK_M3", shiftStart: "09:00", shiftEnd: "19:00", dayType: "W", onShift: true },
    { uid: "u_yuva", name: "YUVARAJAH A/L AMURUTHA LINGAM", role: "hod", shiftCode: "HK_M5", shiftStart: "09:00", shiftEnd: "18:00", dayType: "W", onShift: true },
    { uid: "u_hm", name: "HOTEL MANAGER TEST", role: "hm", shiftCode: "HK_M5", shiftStart: "09:00", shiftEnd: "18:00", dayType: "W", onShift: true },
    { uid: "u_admin", name: "ADMIN TEST", role: "admin", shiftCode: "HK_M5", shiftStart: "09:00", shiftEnd: "18:00", dayType: "W", onShift: true },
    { uid: "u_su", name: "SUPERUSER TEST", role: "superuser", shiftCode: "HK_M5", shiftStart: "09:00", shiftEnd: "18:00", dayType: "W", onShift: true },
  ];
  const NIGHT = [
    ["n1", "Cleans lobby restrooms and hand wash area", "Daily"], ["n2", "Clean the front of the hotel free from trash", "Daily"], ["n3", "Clean the glass panels at lobby", "Daily"],
    ["n4", "Vacuums and polishes elevators (Lift 1 & 2)", "Daily"], ["n5", "Cleans Back Office", "Daily"], ["n6", "Sweep staircase A & B", "Daily"],
    ["n7", "Mop staircase (A level 1 & lobby)", "Daily"], ["n8", "Wash the front of the hotel (outside area)", "Daily"], ["n9", "Cleans lobby: vacuum carpet, sweep and mop", "Daily"],
    ["n10", "Assist FO for the room requirement if there is any needed", "Daily"], ["n11", "Cleans cafe", "Daily"], ["n12", "Prepare breakfast buffet", "Daily"], ["nw1", "Mop staircase (alternate)", "Weekly"],
  ].map(([id, title, schedule]) => ({ id, title, schedule, status: "not_done", done: false }));

  async function amEnv(vp, opts = {}) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: vp.width < 800 });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [], overflows = [];
    const nightState = NIGHT.map((x) => ({ ...x }));
    const dutyState = (opts.duties || []).map((x) => ({ ...x }));
    const posts = [];
    page.on("console", (m) => { if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(m.location()?.url || ""))) consoleErrs.push(m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    page.on("request", (r) => { if (!/^(https:\/\/myoa-test\.local\/|data:|blob:)/.test(r.url())) allNetErrors.push("AM: " + r.url()); });
    page.on("dialog", (d) => { consoleErrs.push("unexpected native dialog: " + d.message()); d.dismiss().catch(() => {}); });
    const user = opts.user || hkHodAM;
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const req = route.request();
      const p = new URL(req.url()).pathname;
      const J = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
      if (p === "/" || p === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlAM });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAM });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(DIST_AM + "sw.js", "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(DIST_AM + "manifest.webmanifest", "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(DIST_AM + p) });
      if (p === "/api/auth/me") return J({ user, impersonating: { active: false } });
      if (p === "/api/users") return J({ users: [user] });
      if (p === "/api/attendance/today") return J({ ledger: { id: "l1", work_date: BD, clock_in_time: "08:00", clock_out_time: null } });
      if (p === "/api/rooms") return J({ rooms: opts.empty ? [] : (opts.rooms || roomsAM) });
      if (p === "/api/settings") return J({ settings: opts.empty ? {} : { ezee_guest_snapshot: staleSnap } });
      const wf = { date: BD, serviceDate: BD, extraBeds: {}, queue: [], stores: [], staff: opts.empty ? [] : [...staffAM.filter((s) => s.role === "staff").map((s) => ({ uid: s.uid, name: s.name, clockedIn: true, status: "Available", night: false })), { uid: "u_night", name: "NIGHT HK TESTER", clockedIn: true, status: "Night Shift", night: true }], duties: dutyState.map((x) => ({ ...x })), nightChecklist: nightState.map((x) => ({ ...x })) };
      if (p === "/api/housekeeping/shift-staff") return J({ date: BD, rosterPublished: true, staff: opts.empty ? [] : staffAM, workflow: wf });
      if (p === "/api/housekeeping/workflow" && req.method() === "POST") {
        let body = {}; try { body = JSON.parse(req.postData() || "{}"); } catch {}
        posts.push(body);
        if (body.action === "night_checklist") {
          const t = nightState.find((x) => x.id === body.taskId);
          if (t) { t.status = body.status; t.done = body.status === "done"; if (body.status !== "not_done") { t.startedBy = user.name; t.startedAt = new Date().toISOString(); } if (body.status === "done") { t.doneBy = user.name; t.doneAt = new Date().toISOString(); } else { t.doneBy = undefined; t.doneAt = undefined; } if (body.status === "not_done") { t.startedBy = undefined; t.startedAt = undefined; } }
        }
        if (body.action === "duty_save" && body.duty && body.duty.id) {
          const i = dutyState.findIndex((x) => x.id === body.duty.id);
          if (i < 0) dutyState.push({ ...body.duty }); else dutyState[i] = { ...body.duty };
        }
        return J({ result: {}, workflow: { ...wf, duties: dutyState.map((x) => ({ ...x })), nightChecklist: nightState.map((x) => ({ ...x })) } });
      }
      if (p === "/api/housekeeping/workflow") return J({ workflow: wf });
      if (p === "/api/holidays") return J({ holidays: [] });
      return J({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], ledger: null, settings: {}, staff: [], shifts: [], al: { entitlement: 8, used: 0 } });
    });
    await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1100);
    const ov = async (label) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })); if (o.sw > o.iw + 1) overflows.push(vp.width + "px: " + label + " (" + o.sw + ">" + o.iw + ")"); };
    return { ctx, page, consoleErrs, pageErrs, overflows, ov, posts };
  }
  const harvestAM = (e) => { errsAM.c.push(...e.consoleErrs); errsAM.p.push(...e.pageErrs); errsAM.o.push(...e.overflows); };
  async function openTileAM(page, tileRe) {
    const back = page.locator("[data-testid='nav-back-btn']");
    for (let i = 0; i < 4 && (await back.count()) > 0; i++) { await back.first().click().catch(() => {}); await page.waitForTimeout(200); }
    const hk = page.locator(".bottom-nav button").filter({ hasText: "Housekeeping" }).first();
    if ((await hk.count()) > 0) { await hk.click(); await page.waitForTimeout(250); }
    let tile = page.locator("main.app-main .tile-card").filter({ hasText: tileRe }).first();
    if ((await tile.count()) === 0) {
      const home = page.locator(".bottom-nav button").filter({ hasText: "Home" }).first();
      if ((await home.count()) > 0) { await home.click(); await page.waitForTimeout(250); }
      tile = page.locator("main.app-main .tile-card").filter({ hasText: tileRe }).first();
    }
    if ((await tile.count()) === 0) {
      const more = page.locator(".bottom-nav button").filter({ hasText: "More" }).first();
      if ((await more.count()) > 0) { await more.click(); await page.waitForTimeout(250); }
      tile = page.locator("main.app-main .tile-card").filter({ hasText: tileRe }).first();
    }
    if ((await tile.count()) === 0) return false;
    await tile.click(); await page.waitForTimeout(450);
    return true;
  }
  const cardsAM = async (page) => (await page.locator("[data-testid='dispatch-view-floor'] [data-testid^='dispatch-room-card-']").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid").replace("dispatch-room-card-", "")))).sort();
  const pillCount = async (page, tid) => { const t = await page.locator("[data-testid='" + tid + "']").innerText(); const m = /\((\d+)\)/.exec(t); return m ? Number(m[1]) : -1; };
  const sameSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

  // AM1: five pills filter strictly (VD rule) and counts match the filtered lists
  for (const [vpName, vp] of [["360x780", { width: 360, height: 780 }], ["390x844", { width: 390, height: 844 }], ["1280x800", { width: 1280, height: 800 }]]) {
    const e = await amEnv(vp);
    const pg = e.page;
    try {
      const opened = await openTileAM(pg, /Rooms & Cleaning|Room Dispatch/);
      await pg.locator("[data-testid='dispatch-tab-floor']").click(); await pg.waitForTimeout(200);
      const expect = {
        "checkout-pending": ["101", "102"],
        "dirty-waiting": ["103", "104", "105"],
        "cleaning-in-progress": ["201"],
        "ready-for-inspection": ["202"],
        "completed": ["203"],
      };
      const details = [];
      let ok = opened;
      for (const [tid, want] of Object.entries(expect)) {
        const pill = pg.locator("[data-testid='dispatch-status-filter-" + tid + "']");
        const cnt = await pillCount(pg, "dispatch-status-filter-" + tid);
        await pill.click(); await pg.waitForTimeout(250);
        const shown = await cardsAM(pg);
        await e.ov("pill " + tid);
        const good = sameSet(shown, want) && cnt === shown.length;
        if (!good) ok = false;
        details.push(tid + ": count=" + cnt + " shown=" + JSON.stringify(shown) + " want=" + JSON.stringify(want));
        await pill.click(); await pg.waitForTimeout(150);
      }
      const dirtyShown = details.join(" | ");
      record(SEC_AM, "POS", "AM1 (" + vpName + "): Checkout Pending = only due-out not checked out (101/102); Dirty / Waiting = only checked-out VD rooms not started (103/104/105), never stayovers 301/302/303 or OOO 401; Cleaning / Ready / Completed strict; each pill count equals its filtered list",
        ok && !/dirty-waiting: count=\d+ shown=\[[^\]]*"30[12]"/.test(dirtyShown), details.join(" | "));
    } catch (err) { record(SEC_AM, "ERR", "Uncaught AM1 " + vpName, false, err.message.slice(0, 260)); }
    harvestAM(e); await e.ctx.close();
  }

  // AM2: Cleaning In Progress cards show attendant, start time and expected finish
  {
    const e = await amEnv({ width: 390, height: 844 });
    const pg = e.page;
    try {
      await openTileAM(pg, /Rooms & Cleaning|Room Dispatch/);
      await pg.locator("[data-testid='dispatch-status-filter-cleaning-in-progress']").click(); await pg.waitForTimeout(250);
      const card = pg.locator("[data-testid='dispatch-room-card-201']");
      const txt = (await card.count()) ? await card.innerText() : "";
      const timer = (await pg.locator("[data-testid='cleaning-timer-201']").count()) ? await pg.locator("[data-testid='cleaning-timer-201']").innerText() : "";
      record(SEC_AM, "POS", "AM2: Cleaning In Progress card shows the assigned attendant, Started time and Est. finish time",
        /Attendant:\s*BALRAJ SINGH/.test(txt) && /Started\s+\d/.test(timer) && /Est\. finish\s+\d/.test(timer),
        "card=" + JSON.stringify(txt.replace(/\s+/g, " ")) + " timer=" + JSON.stringify(timer.replace(/\s+/g, " ")));
    } catch (err) { record(SEC_AM, "ERR", "Uncaught AM2", false, err.message.slice(0, 260)); }
    harvestAM(e); await e.ctx.close();
  }

  // AM3: By Names shows Cleaning (In Progress) with times, Pending (Assigned), Completed with minutes taken
  {
    const e = await amEnv({ width: 390, height: 844 });
    const pg = e.page;
    try {
      await openTileAM(pg, /Rooms & Cleaning|Room Dispatch/);
      await pg.locator("[data-testid='dispatch-tab-names']").click(); await pg.waitForTimeout(250);
      const bal = pg.locator("[data-testid='dispatch-staff-card-u_balraj']");
      const cha = pg.locator("[data-testid='dispatch-staff-card-u_chahat']");
      const balClean = await bal.locator("[data-testid='names-cleaning-u_balraj']").innerText();
      const balPend = await bal.locator("[data-testid='names-pending-u_balraj']").innerText();
      const balDone = await bal.locator("[data-testid='names-completed-u_balraj']").innerText();
      const chaPend = await cha.locator("[data-testid='names-pending-u_chahat']").innerText();
      const chaDone = await cha.locator("[data-testid='names-completed-u_chahat']").innerText();
      await e.ov("by names");
      const ok = /Cleaning \(In Progress\)/.test(balClean) && /Rm 201/.test(balClean) && /Started\s+\d/.test(balClean) && /Est\. finish\s+\d/.test(balClean)
        && /Pending \(Assigned\)/.test(balPend) && /Rm 104/.test(balPend) && !/Rm 103/.test(balPend)
        && /Rm 203 \(25 min\)/.test(balDone.replace(/\s+/g, " "))
        && /Rm 105/.test(chaPend) && /Rm 202 \(22 min\)/.test(chaDone.replace(/\s+/g, " "));
      const namesAll = await pg.locator("[data-testid='dispatch-view-names']").innerText();
      const staffCards = await pg.locator("[data-testid^='dispatch-staff-card-']").count();
      record(SEC_AM, "NEG", "AM3a: By Names lists only the 2 HK cleaning attendants and never the HK Manager, HM, Admin or Superuser",
        staffCards === 2 && !/YUVARAJAH|HOTEL MANAGER TEST|ADMIN TEST|SUPERUSER TEST/.test(namesAll), "cards=" + staffCards);
      record(SEC_AM, "POS", "AM3: By Names cards show Cleaning (In Progress) with start & expected finish, Pending (Assigned) not-started rooms, and Completed rooms with time taken (Rm 203 (25 min), Rm 202 (22 min))",
        ok, "balClean=" + JSON.stringify(balClean.replace(/\s+/g, " ")) + " balPend=" + JSON.stringify(balPend.replace(/\s+/g, " ")) + " balDone=" + JSON.stringify(balDone.replace(/\s+/g, " ")) + " chaPend=" + JSON.stringify(chaPend.replace(/\s+/g, " ")) + " chaDone=" + JSON.stringify(chaDone.replace(/\s+/g, " ")));
    } catch (err) { record(SEC_AM, "ERR", "Uncaught AM3", false, err.message.slice(0, 260)); }
    harvestAM(e); await e.ctx.close();
  }

  // AM4: Next Assigned Rooms shows ONLY assigned pending checkout rooms with their attendant
  {
    const e = await amEnv({ width: 390, height: 844 });
    const pg = e.page;
    try {
      await openTileAM(pg, /Rooms & Cleaning|Room Dispatch/);
      await pg.locator("[data-testid='dispatch-tab-next']").click(); await pg.waitForTimeout(250);
      const view = pg.locator("[data-testid='dispatch-view-next']");
      const ids = (await view.locator("[data-testid^='next-assigned-room-']").evaluateAll((els) => els.map((x) => x.getAttribute("data-testid").replace("next-assigned-room-", "")))).sort();
      const t104 = (await pg.locator("[data-testid='next-assigned-to-104']").count()) ? await pg.locator("[data-testid='next-assigned-to-104']").innerText() : "";
      const t105 = (await pg.locator("[data-testid='next-assigned-to-105']").count()) ? await pg.locator("[data-testid='next-assigned-to-105']").innerText() : "";
      const txt = await view.innerText();
      await e.ov("next assigned");
      await pg.locator("[data-testid='next-room-reassign-104']").click(); await pg.waitForTimeout(250);
      const reassignOpts = (await pg.locator("[data-testid='reassign-select'] option").allInnerTexts()).join(" | ");
      record(SEC_AM, "NEG", "AM4a: Room reassignment dropdown offers only HK cleaning attendants, never managers",
        /CHAHAT ALI/.test(reassignOpts) && !/YUVARAJAH|HOTEL MANAGER TEST|ADMIN TEST|SUPERUSER TEST/.test(reassignOpts), reassignOpts);
      record(SEC_AM, "POS", "AM4: Next Assigned Rooms lists only assigned pending checkout rooms (104 -> BALRAJ SINGH, 105 -> CHAHAT ALI); unassigned 103, stayovers, cleaning/inspection rooms are not shown",
        sameSet(ids, ["104", "105"]) && /BALRAJ SINGH/.test(t104) && /CHAHAT ALI/.test(t105) && !/Rm 103\b/.test(txt) && !/Rm 30\d/.test(txt),
        "ids=" + JSON.stringify(ids) + " t104=" + JSON.stringify(t104) + " t105=" + JSON.stringify(t105));
    } catch (err) { record(SEC_AM, "ERR", "Uncaught AM4", false, err.message.slice(0, 260)); }
    harvestAM(e); await e.ctx.close();
  }

  // AM5: stale (previous-day) eZee snapshot is never shown in live mode; empty live rooms show no demo data
  {
    const e = await amEnv({ width: 390, height: 844 });
    const pg = e.page;
    try {
      await openTileAM(pg, /Rooms & Cleaning|Room Dispatch/);
      const allTab = pg.locator("button", { hasText: "All Today's Rooms" }).first();
      if (await allTab.count()) { await allTab.click(); await pg.waitForTimeout(200); }
      const txt = await pg.locator("main.app-main").innerText();
      record(SEC_AM, "NEG", "AM5: Live mode ignores a stale eZee guest snapshot from a previous business day (no STALE GUEST / FN161528)",
        !/STALE GUEST/.test(txt) && !/FN1615(28|51)/.test(txt), "stale=" + /STALE GUEST/.test(txt));
    } catch (err) { record(SEC_AM, "ERR", "Uncaught AM5", false, err.message.slice(0, 260)); }
    harvestAM(e); await e.ctx.close();
  }
  {
    const e = await amEnv({ width: 390, height: 844 }, { empty: true });
    const pg = e.page;
    try {
      await openTileAM(pg, /Rooms & Cleaning|Room Dispatch/);
      const txt = await pg.locator("main.app-main").innerText();
      const cards = await pg.locator("[data-testid^='dispatch-room-card-']").count();
      const demo = /\b(Siti|Mina|Rani|Lina|Nurul|Farah)\b/.test(txt) || /Rm 30[4-9]\b/.test(txt) || /ALEKSANDR|Lely Dwi/.test(txt);
      record(SEC_AM, "NEG", "AM5b: Live mode with empty rooms/staff shows 0 room cards and 0 demo rooms, guests or staff names",
        cards === 0 && !demo, "cards=" + cards + " demo=" + demo + " txt=" + JSON.stringify(txt.slice(0, 200)));
    } catch (err) { record(SEC_AM, "ERR", "Uncaught AM5b", false, err.message.slice(0, 260)); }
    harvestAM(e); await e.ctx.close();
  }

  // AM6: Night Shift Duties Checklist shows all 13 tasks in live mode and moves Not Done -> Started -> Done
  {
    const e = await amEnv({ width: 390, height: 844 }, { user: nightAM });
    const pg = e.page;
    try {
      const opened = await openTileAM(pg, /Night Preparations/);
      const list = pg.locator("[data-testid='night-checklist']");
      const rows = await pg.locator("[data-testid='night-checklist'] [data-testid^='night-task-n']").evaluateAll((els) => els.filter((e) => /^night-task-(n\d+|nw\d+)$/.test(e.getAttribute("data-testid") || "")).length);
      const count0 = (await pg.locator("[data-testid='night-checklist-count']").count()) ? (await pg.locator("[data-testid='night-checklist-count']").innerText()).trim() : "";
      const st0 = (await pg.locator("[data-testid='night-task-status-n5']").count()) ? (await pg.locator("[data-testid='night-task-status-n5']").innerText()).trim() : "";
      await e.ov("night checklist");
      await pg.locator("[data-testid='night-task-start-n5']").click(); await pg.waitForTimeout(400);
      const st1 = (await pg.locator("[data-testid='night-task-status-n5']").innerText()).trim();
      await pg.locator("[data-testid='night-task-done-n5']").click(); await pg.waitForTimeout(400);
      const st2 = (await pg.locator("[data-testid='night-task-status-n5']").innerText()).trim();
      const count1 = (await pg.locator("[data-testid='night-checklist-count']").innerText()).trim();
      await pg.locator("[data-testid='night-task-done-nw1']").click(); await pg.waitForTimeout(400);
      const stW = (await pg.locator("[data-testid='night-task-status-nw1']").innerText()).trim();
      const count2 = (await pg.locator("[data-testid='night-checklist-count']").innerText()).trim();
      const posted = e.posts.filter((b) => b.action === "night_checklist").map((b) => b.taskId + ":" + b.status);
      await e.ov("night checklist after");
      record(SEC_AM, "POS", "AM6: Live Night Shift Duties Checklist renders all 13 tasks (12 Daily + 1 Weekly), pill shows 0 / 13 done, and a task moves Not Done -> Started -> Done (persisted via night_checklist action), pill updates to 2 / 13",
        opened && (await list.count()) === 1 && rows === 13 && /^0 \/ 13 done$/.test(count0) && st0 === "Not Done" && st1 === "Started" && st2 === "Done" && /^1 \/ 13 done$/.test(count1) && stW === "Done" && /^2 \/ 13 done$/.test(count2) && posted.includes("n5:started") && posted.includes("n5:done"),
        "opened=" + opened + " rows=" + rows + " count0=" + count0 + " st=" + [st0, st1, st2, stW].join(">") + " counts=" + count1 + "," + count2 + " posted=" + JSON.stringify(posted));
    } catch (err) { record(SEC_AM, "ERR", "Uncaught AM6", false, err.message.slice(0, 260)); }
    harvestAM(e); await e.ctx.close();
  }


  // AM8 (t350u): Other / Public Area Duties always lists the full MyCiti duty list in live mode
  {
    const DUTIES = [
      ["d1", "Corridor Carpet Vacuum Cleaning"], ["d2", "Lobby Cleaning"], ["d3", "Stairs Cleaning"], ["d4", "Clear Garbage"], ["d5", "Basement Cleaning"],
      ["d6", "Outside Hotel Cleaning"], ["d7", "Hostel Cleaning"], ["d8", "Kitchen Cleaning"], ["d9", "Linen Counting"], ["d10", "Back-of-House Store Sweep"],
    ];
    const dutyRows = async (pg) => pg.locator("[data-testid='public-duties-list'] [data-testid^='public-duty-d']").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")).filter((t) => /^public-duty-d\d+$/.test(t)));
    const txt = async (pg, tid) => ((await pg.locator("[data-testid='" + tid + "']").count()) ? (await pg.locator("[data-testid='" + tid + "']").innerText()).trim() : "");
    for (const [who, user] of [["Manager/HOD", hkHodAM], ["HK attendant", nightAM]]) {
      const e = await amEnv({ width: 360, height: 780 }, { user, duties: [{ id: "d3", name: "Stairs Cleaning", area: "Staircase A & B", assignedTo: "BALRAJ SINGH", assignedBy: "YUVARAJAH", schedule: "Daily", roleGroup: "Shift", steps: ["Sweep"], afterLabel: "After photo", started: true, startedAt: "9:00 AM", beforePhoto: false, doneSteps: [], afterPhoto: false, ended: false }] });
      const pg = e.page;
      try {
        const opened = await openTileAM(pg, /Other \/ Public Duties/);
        const body = await pg.locator("body").innerText();
        const rows = await dutyRows(pg);
        const names = [];
        for (const [id, name] of DUTIES) names.push((await pg.locator("[data-testid='public-duty-" + id + "']").count()) === 1 && (await pg.locator("[data-testid='public-duty-" + id + "']").innerText()).includes(name));
        const assignee = await txt(pg, "public-duty-assignee-d2");
        const assigned3 = await txt(pg, "public-duty-assignee-d3");
        const st3 = await txt(pg, "public-duty-status-d3");
        const st0 = await txt(pg, "public-duty-status-d2");
        const count0 = await txt(pg, "public-duties-count");
        await e.ov("public duties " + who);
        let st1 = "", st2 = "", count1 = "";
        if (rows.length) {
          await pg.locator("[data-testid='public-duty-start-d2']").click(); await pg.waitForTimeout(500);
          st1 = await txt(pg, "public-duty-status-d2");
          await pg.locator("[data-testid='public-duty-done-d2']").click(); await pg.waitForTimeout(500);
          st2 = await txt(pg, "public-duty-status-d2");
          count1 = await txt(pg, "public-duties-count");
        }
        const posted = e.posts.filter((b) => b.action === "duty_save").map((b) => b.duty && (b.duty.id + ":" + (b.duty.ended ? "done" : b.duty.started ? "started" : "not_done")));
        await e.ov("public duties after " + who);
        record(SEC_AM, "POS", "AM8 (" + who + "): Live Other / Public Area Duties lists all " + DUTIES.length + " MyCiti duties with assignee (or Unassigned) and Not Done / Started / Done; Start -> Done works and is saved via duty_save; no 'No public area duties are assigned to you today.'",
          opened && !body.includes("No public area duties are assigned to you today") && rows.length === DUTIES.length && names.every(Boolean) && assignee === "Unassigned" && assigned3 === "BALRAJ SINGH" && st3 === "Started" && st0 === "Not Done" && /^0 \/ 10 done$/.test(count0) && st1 === "Started" && st2 === "Done" && /^1 \/ 10 done$/.test(count1) && posted.includes("d2:started") && posted.includes("d2:done"),
          "opened=" + opened + " rows=" + rows.length + " names=" + names.filter(Boolean).length + " assignee=" + assignee + "/" + assigned3 + " st3=" + st3 + " st=" + [st0, st1, st2].join(">") + " counts=" + count0 + "," + count1 + " posted=" + JSON.stringify(posted));
      } catch (err) { record(SEC_AM, "ERR", "Uncaught AM8 " + who, false, err.message.slice(0, 260)); }
      harvestAM(e); await e.ctx.close();
    }
  }

  for (const [who, user] of [
    ["HR", { ...hkHodAM, uid: "u_hr", staffCode: "HR-01", name: "HR MANAGER", role: "hr", roles: ["hr"], department: "HR" }],
    ["Admin", { ...hkHodAM, uid: "u_admin", staffCode: "HRAdmin", name: "HR Admin", role: "admin", roles: [], department: "HR" }],
    ["FO Manager", { ...hkHodAM, uid: "u_foh", staffCode: "0013", name: "DINESHAN KARTHIRGAMAN", role: "hod", roles: ["fo_hod"], department: "Front Office" }],
  ]) {
    const e = await amEnv({ width: 390, height: 844 }, { user });
    const pg = e.page;
    try {
      const opened = await openTileAM(pg, /Other \/ Public Duties/);
      const rows = await pg.locator("[data-testid='public-duties-list'] [data-testid^='public-duty-d']").evaluateAll((els) => els.filter((x) => /^public-duty-d\d+$/.test(x.getAttribute("data-testid") || "")).length);
      await e.ov("public duties " + who);
      record(SEC_AM, "POS", "AM8b (" + who + "): All 10 public area duties are visible", opened && rows === 10, "opened=" + opened + " rows=" + rows);
    } catch (err) { record(SEC_AM, "ERR", "Uncaught AM8b " + who, false, err.message.slice(0, 260)); }
    harvestAM(e); await e.ctx.close();
  }

  record(SEC_AM, "POS", "AM7: Section AM flows have 0 console errors, 0 page errors, 0 horizontal overflows",
    errsAM.c.length === 0 && errsAM.p.length === 0 && errsAM.o.length === 0,
    "console=" + JSON.stringify(errsAM.c.slice(0, 4)) + " page=" + JSON.stringify(errsAM.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAM.o));
  allConsoleErrors.push(...errsAM.c.map((s) => "AM: " + s));
  allPageErrors.push(...errsAM.p.map((s) => "AM: " + s));
  allOverflows.push(...errsAM.o.map((s) => "AM: " + s));
}

// ==================== SECTION AN: USERS LIST, MAINTENANCE SUB-SCREENS, ROOM BLOCK REQUESTS, PCI, WINDOWS SYNC ====================
{
  const SEC_AN = "Users, Maintenance, Room Block Requests, PCI & PMS Sync (Sec AN)";
  const DIST_AN = WEB_DIST_PREFIX;
  const htmlAN = fs.readFileSync(DIST_AN + "index.html", "utf8");
  const jsAN = fs.readFileSync(DIST_AN + "app.js", "utf8");
  const errsAN = { c: [], p: [], o: [] };
  const VPS = [["360px", { width: 360, height: 780 }], ["390px", { width: 390, height: 844 }], ["1280px", { width: 1280, height: 800 }]];
  const mkU = (uid, staffCode, name, role, roles, department, active = true) => ({ uid, staffCode, name, mobile: "", email: null, role, roles, department, extraViewDepts: [], anywhere: false, active, mustChangePassword: false, canActAsHm: false });
  const SU1 = mkU("u_351de78a5f264a6a", null, "HARVINDER SINGH", "superuser", [], "");
  const SU2 = mkU("u_a0603b5741ef3918ac0aa58659f58175", null, "IAIN SUPER", "superuser", [], "");
  const ADMIN = mkU("u_hradmin", "HRAdmin", "HR Admin", "admin", [], "HR");
  const HM = mkU("u_hm", "HM-01", "CHOONG CHEE KEONG", "hm", ["hm"], "Management");
  const MAINT = mkU("u_badrul", "0007", "BADRUL HISYAM", "staff", ["maint_staff"], "Maintenance");
  const MAINT_NR = mkU("u_azmil", "0008", "NOR AZMIL", "staff", [], "Maintenance");
  const MAINT_HOD = mkU("u_nizam", "0002", "MOHAMAD NIZAMUDDIN", "hod", ["maint_hod"], "Maintenance");
  const FO = mkU("u_diana", "0006", "NURUL DIANA", "staff", ["fo_staff"], "Front Office");
  const HK = mkU("u_balraj", "0014", "BALRAJ SINGH", "staff", ["hk_staff"], "Housekeeping");
  const HK_HOD = mkU("u_yuva", "0001", "YUVARAJAH LINGAM", "hod", ["hk_hod"], "Housekeeping");
  const ACC = mkU("u_acc", "0040", "ACCOUNTS CLERK", "staff", ["accounts_staff"], "Accounts");
  const OLD = mkU("u_test01", "TEST01", "TEST HOUSEKEEPING STAFF", "staff", [], "Housekeeping", false);
  const BD = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const now = Date.now();
  const ago = (min) => new Date(now - min * 60000).toISOString();
  const room = (n, extra = {}) => ({ room_number: n, floor: Math.floor(Number(n) / 100), room_type: "Superior", occupancy_status: "vacant", cleanliness_status: "clean", inspection_status: "inspected", block_status: "none", maintenance_status: "ok", pms_stay_kind: "vacant", pms_synced_at: ago(1), is_blocked: 0, ...extra });
  const roomsAN = [
    room("101"), room("102"), room("201"), room("202"),
    room("408", { block_status: "ooo", is_blocked: 1, pms_stay_kind: "blocked_ooo", pms_blocked_by: "PMS OPERATOR", pms_blocked_at: ago(2 * 1440 + 3 * 60 + 5), pms_block_reason: "Aircond leaking" }),
    room("409", { block_status: "ooo", is_blocked: 1, pms_stay_kind: "blocked_ooo", pms_blocked_by: "FRONT DESK LEAD", pms_blocked_at: ago(4 * 60 + 10), pms_block_reason: "Door lock" }),
  ];
  const PNG = fs.readFileSync(DIST_AN + "favicon.png");
  const PNG_URL = "data:image/png;base64," + PNG.toString("base64");

  async function anEnv(vp, user, opts = {}) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: vp.width < 800 });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const consoleErrs = [], pageErrs = [], overflows = [], calls = [];
    const users = (opts.users || [OLD, SU1, ADMIN, HM, SU2, MAINT, FO, HK, HK_HOD, user]).filter((u, i, a) => a.findIndex((x) => x.uid === u.uid) === i).map((u) => ({ ...u }));
    const blocks = [
      { id: "b1", room: "101", action: "Block", reason: "Leaking pipe", requestedByUid: HK.uid, requestedBy: HK.name, department: "Housekeeping", photo: PNG_URL, status: "Requested", createdAt: ago(30) },
      { id: "b2", room: "408", action: "Unblock", reason: "Repair finished", requestedByUid: MAINT_HOD.uid, requestedBy: MAINT_HOD.name, department: "Maintenance", photo: PNG_URL, status: "Requested", createdAt: ago(20) },
    ];
    const pcis = [
      { id: "p1", room: "201", status: "waiting", requestedBy: FO.name, createdAt: ago(5), inspector: null, startedAt: null, completedAt: null, outcome: null, details: {} },
      { id: "p2", room: "202", status: "in_progress", requestedBy: FO.name, createdAt: ago(15), inspector: HK_HOD.name, startedAt: ago(10), completedAt: null, outcome: null, details: {} },
      { id: "p3", room: "102", status: "completed", requestedBy: FO.name, createdAt: ago(60), inspector: HK_HOD.name, startedAt: ago(55), completedAt: ago(50), outcome: "all_ok", details: {} },
    ];
    const seeAll = ["superuser", "admin", "hm", "hod"].includes(user.role) || user.department === "Front Office";
    page.on("console", (m) => { if (m.type() === "error" && !(/401/.test(m.text()) && /\/api\/auth\/me/.test(m.location()?.url || ""))) consoleErrs.push(m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => pageErrs.push(e.message));
    page.on("request", (r) => { if (!/^(https:\/\/myoa-test\.local\/|data:|blob:)/.test(r.url())) allNetErrors.push("AN: " + r.url()); });
    page.on("dialog", (d) => { consoleErrs.push("unexpected native dialog: " + d.message()); d.dismiss().catch(() => {}); });
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const req = route.request();
      const p = new URL(req.url()).pathname;
      const method = req.method();
      const J = (o, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(o) });
      const body = () => { try { return JSON.parse(req.postData() || "{}"); } catch { return {}; } };
      if (p === "/" || p === "/index.html") return route.fulfill({ status: 200, contentType: "text/html", body: htmlAN });
      if (p === "/app.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: jsAN });
      if (p === "/sw.js") return route.fulfill({ status: 200, contentType: "application/javascript", body: fs.readFileSync(DIST_AN + "sw.js", "utf8") });
      if (p === "/manifest.webmanifest") return route.fulfill({ status: 200, contentType: "application/manifest+json", body: fs.readFileSync(DIST_AN + "manifest.webmanifest", "utf8") });
      if (/^\/(favicon\.png|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$/.test(p)) return route.fulfill({ status: 200, contentType: "image/png", body: fs.readFileSync(DIST_AN + p) });
      if (p.startsWith("/api/") && method !== "GET") calls.push({ method, p, body: body() });
      if (p === "/api/auth/me") return J({ user, impersonating: { active: false } });
      const um = /^\/api\/users\/([^/]+)$/.exec(p);
      if (um && method === "PATCH") { const u = users.find((x) => x.uid === decodeURIComponent(um[1])); const b = body(); if (u && typeof b.active === "boolean") u.active = b.active; return J({ user: u }); }
      if (um && method === "DELETE") { const i = users.findIndex((x) => x.uid === decodeURIComponent(um[1])); const [r] = users.splice(i, 1); return J({ ok: true, deleted: { uid: r.uid, staffCode: r.staffCode, name: r.name } }); }
      if (p === "/api/users") return J({ users });
      if (p === "/api/attendance/today") return J({ ledger: { id: "l1", work_date: BD, clock_in_time: "08:00", clock_out_time: null } });
      if (p === "/api/rooms") return J({ rooms: roomsAN });
      if (p === "/api/settings") return J({ settings: {} });
      if (p === "/api/holidays") return J({ holidays: [] });
      if (p === "/api/room-blocks" && method === "POST") {
        const b = body();
        const r = { id: "b" + (blocks.length + 1), room: b.room, action: b.action, reason: b.reason, requestedByUid: user.uid, requestedBy: user.name, department: user.department, photo: b.photo || null, status: "Requested", createdAt: new Date().toISOString() };
        blocks.unshift(r);
        return J({ request: r }, 201);
      }
      if (p === "/api/room-blocks") return J({ scope: seeAll ? "all" : "own", requests: seeAll ? blocks : blocks.filter((b) => b.requestedByUid === user.uid), blockedRooms: [] });
      if (p === "/api/pci" && method === "POST") {
        const r = { id: "p" + (pcis.length + 1), room: body().room, status: "waiting", requestedBy: user.name, createdAt: new Date().toISOString(), inspector: null, startedAt: null, completedAt: null, outcome: null, details: {} };
        pcis.push(r); return J({ pci: r }, 201);
      }
      if (p === "/api/pci") return J({ active: pcis.filter((x) => x.status !== "completed"), followUps: pcis.filter((x) => x.status === "completed") });
      const pm = /^\/api\/pci\/([^/]+)$/.exec(p);
      if (pm && method === "PATCH") {
        const x = pcis.find((y) => y.id === pm[1]); const b = body();
        if (b.action === "start") Object.assign(x, { status: "in_progress", inspector: user.name, startedAt: new Date().toISOString() });
        if (b.action === "complete") Object.assign(x, { status: "completed", outcome: b.outcome, inspector: user.name, completedAt: new Date().toISOString(), details: b.outcome === "damaged" ? { category: b.category, comment: b.comment } : {} });
        return J({ pci: x });
      }
      const wf = { date: BD, serviceDate: BD, extraBeds: {}, queue: [], stores: [], staff: [{ uid: HK.uid, name: HK.name, clockedIn: true, status: "Available", night: false }] };
      if (p === "/api/housekeeping/shift-staff") return J({ date: BD, rosterPublished: true, staff: [{ uid: HK.uid, name: HK.name, role: "staff", shiftCode: "HK_M3", dayType: "W", onShift: true }, { uid: HK_HOD.uid, name: HK_HOD.name, role: "hod", shiftCode: "HK_M5", dayType: "W", onShift: true }], workflow: wf });
      if (p === "/api/housekeeping/workflow") return J({ result: {}, workflow: wf });
      return J({ users: [], items: [], rooms: [], otRequests: [], leaves: [], rosters: [], announcements: [], notifications: [], ledger: null, settings: {}, staff: [], shifts: [], al: { entitlement: 8, used: 0 } });
    });
    await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1000);
    const ov = async (label) => { const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })); if (o.sw > o.iw + 1) overflows.push(vp.width + "px: " + label + " (" + o.sw + ">" + o.iw + ")"); };
    return { ctx, page, consoleErrs, pageErrs, overflows, ov, calls, users };
  }
  async function flow(name, vp, user, fn, opts) {
    const e = await anEnv(vp, user, opts);
    try { await fn(e.page, e); } catch (err) { record(SEC_AN, "ERR", "Uncaught " + name, false, err.message.slice(0, 300)); }
    errsAN.c.push(...e.consoleErrs); errsAN.p.push(...e.pageErrs); errsAN.o.push(...e.overflows);
    await e.ctx.close();
  }
  const T = (pg, id) => pg.locator("[data-testid='" + id + "']");
  const txt = async (pg, id) => ((await T(pg, id).count()) ? (await T(pg, id).innerText()).trim() : "");
  const hub = async (pg, name) => { await pg.locator(".bottom-nav button").filter({ hasText: name }).first().click(); await pg.waitForTimeout(250); };
  const tiles = async (pg) => (await pg.locator("main.app-main .tile-card, main.app-main .quick-tile").allInnerTexts()).join(" | ");
  const toast = async (pg) => ((await pg.locator(".toast").count()) ? await pg.locator(".toast").innerText() : "");
  async function openUsers(pg) {
    await hub(pg, "More");
    await pg.locator("main.app-main .tile-card").filter({ hasText: "Admin Settings" }).first().click(); await pg.waitForTimeout(300);
    await pg.locator(".box").filter({ hasText: "2. Roles, Permissions & Staff Directory" }).first().locator("button", { hasText: "Open Wizard" }).click(); await pg.waitForTimeout(300);
  }
  const userRows = (pg) => pg.locator("[data-testid='users-table'] [data-testid^='user-row-']").evaluateAll((els) => els.map((el) => {
    const id = el.getAttribute("data-testid").replace("user-row-", "");
    const q = (k) => el.querySelector("[data-testid='" + k + id + "']");
    return { id, code: q("user-code-")?.innerText.trim(), status: q("user-status-")?.innerText.trim(), toggle: q("user-toggle-active-")?.innerText.trim(), del: q("user-delete-")?.innerText.trim() };
  }));

  // AN1-AN3: Users list
  for (const [tag, vp] of VPS) {
    await flow("AN1 " + tag, vp, SU1, async (pg, e) => {
      await openUsers(pg);
      const rows = await userRows(pg);
      await e.ov("users");
      const firstInactive = rows.findIndex((r) => r.status === "Inactive");
      record(SEC_AN, "POS", "AN1 (" + tag + "): Inactive users are sorted to the bottom of the Users list",
        rows.length === 9 && firstInactive === rows.length - 1 && rows[firstInactive].id === OLD.uid, JSON.stringify(rows.map((r) => r.status)));
      const su = rows.filter((r) => r.id === SU1.uid || r.id === SU2.uid);
      record(SEC_AN, "POS", "AN2 (" + tag + "): Superuser rows show 'Superuser' as the code, and every row has Deactivate/Reactivate and Delete",
        su.length === 2 && su.every((r) => r.code === "Superuser") && !rows.some((r) => /^u_/.test(r.code || "")) && rows.every((r) => r.toggle === (r.status === "Active" ? "Deactivate" : "Reactivate") && r.del === "Delete"),
        JSON.stringify(rows));
      if (tag !== "390px") return;
      await T(pg, "user-toggle-active-" + SU1.uid).click(); await pg.waitForTimeout(200);
      const selfMsg = await toast(pg);
      await T(pg, "user-toggle-active-" + ADMIN.uid).click(); await pg.waitForTimeout(400);
      const after = await userRows(pg);
      const adminRow = after.find((r) => r.id === ADMIN.uid);
      const tail = after.slice(-2).map((r) => r.status);
      await T(pg, "user-delete-" + OLD.uid).click(); await pg.waitForTimeout(250);
      await T(pg, "confirm-delete-user-btn").click(); await pg.waitForTimeout(400);
      const gone = (await T(pg, "user-row-" + OLD.uid).count()) === 0;
      record(SEC_AN, "POS", "AN3: Superuser can deactivate an Admin (who moves to the bottom) and permanently delete TEST01; deactivating yourself is refused",
        /own account/.test(selfMsg) && adminRow?.status === "Inactive" && tail.every((s) => s === "Inactive") && gone && e.calls.some((c) => c.method === "DELETE" && c.p === "/api/users/" + OLD.uid),
        "self=" + selfMsg + " admin=" + adminRow?.status + " tail=" + tail + " gone=" + gone);
      await T(pg, "user-toggle-active-" + SU2.uid).click(); await pg.waitForTimeout(400);
      await T(pg, "user-delete-" + SU1.uid).click(); await pg.waitForTimeout(200);
      const lastMsg = await toast(pg);
      record(SEC_AN, "NEG", "AN3b: The last active Superuser cannot be deleted", /last active Superuser cannot be deleted/.test(lastMsg) && (await T(pg, "delete-user-confirm").count()) === 0, lastMsg);
    });
  }
  await flow("AN3c", { width: 390, height: 844 }, ADMIN, async (pg, e) => {
    await openUsers(pg);
    const rows = await userRows(pg);
    await T(pg, "user-toggle-active-" + SU1.uid).click(); await pg.waitForTimeout(200);
    const m1 = await toast(pg);
    await T(pg, "user-delete-" + SU2.uid).click(); await pg.waitForTimeout(200);
    const m2 = await toast(pg);
    record(SEC_AN, "NEG", "AN3c: An Admin sees the buttons on every row but cannot deactivate or delete a Superuser",
      rows.length > 0 && rows.every((r) => r.toggle && r.del === "Delete") && /Only a Superuser can deactivate a Superuser/.test(m1) && /Only a Superuser can delete a Superuser/.test(m2) && !e.calls.some((c) => c.p.startsWith("/api/users/")),
      m1 + " / " + m2);
  });

  // AN4: Maintenance tiles open unique sub-screens
  const MAINT_VIEWS = [
    ["my_open", "My Open Tasks", "Open tasks assigned to you"],
    ["all_open", "All Open Tasks", "All open tasks with assignees & dates"],
    ["completed", "Completed Log", "Cleared tasks, timers, photos & Approve/Redo"],
    ["unassigned", "Unassigned Tasks", "Tasks waiting to be claimed or assigned"],
    ["inventory", "Inventory List", "Maintenance spare parts & tools stock"],
    ["request_items", "Request for Items", "Submit parts purchase request to Manager"],
    ["pm", "Preventive Maintenance (PM)", "Scheduled preventive maintenance tasks"],
  ];
  for (const [tag, vp] of VPS) {
    await flow("AN4 " + tag, vp, MAINT_HOD, async (pg, e) => {
      const bad = [];
      for (const [id, title, sub] of MAINT_VIEWS) {
        await hub(pg, "Maintenance");
        await pg.locator("main.app-main .tile-card").filter({ hasText: title }).first().click(); await pg.waitForTimeout(300);
        const head = (await pg.locator(".subscreen-title").innerText()).trim();
        const headSub = (await pg.locator(".subscreen-sub").innerText()).trim();
        const view = T(pg, "maint-view-" + id);
        const hasView = (await view.count()) === 1;
        const btns = hasView ? (await view.locator("button").allInnerTexts()).map((s) => s.replace(/\s*\(\d+\)\s*$/, "").trim()) : [];
        const strip = btns.filter((b) => MAINT_VIEWS.some((v) => v[1] === b));
        const body = hasView ? await view.innerText() : "";
        const logForm = /Log New Issue/.test(body);
        const inv = (await T(pg, "maint-inventory-readonly").count()) === 1;
        const reqForm = /Submit Purchase Request to Manager/.test(body);
        const unique = logForm === (id === "all_open") && inv === (id === "inventory") && reqForm === (id === "request_items");
        await e.ov("maint " + id);
        const back = T(pg, "nav-back-btn");
        const hasBack = (await back.count()) === 1;
        if (!(hasView && hasBack && head === title && headSub === sub && strip.length === 0 && unique)) bad.push(id + ":" + JSON.stringify({ hasView, hasBack, head, headSub, strip, unique }));
        if (hasBack) { await back.click(); await pg.waitForTimeout(200); }
        if (!(await tiles(pg)).includes("My Open Tasks")) bad.push(id + ":back");
      }
      record(SEC_AN, "POS", "AN4 (" + tag + "): Each of the 7 Maintenance tiles opens its own screen with Back, its title and subtitle, only its own content and no 1-7 tab strip", bad.length === 0, bad.join(" ; "));
    });
  }

  // AN5: Guest Requests hidden for Maintenance Staff
  for (const [who, u, visible] of [["Maintenance Staff", MAINT, false], ["Maintenance Staff (no roles list)", MAINT_NR, false], ["Maintenance Manager", MAINT_HOD, true], ["FO Staff", FO, true]]) {
    await flow("AN5 " + who, { width: 360, height: 780 }, u, async (pg, e) => {
      await hub(pg, "Personal");
      const personal = await tiles(pg);
      await hub(pg, "Front Office");
      const fo = await tiles(pg);
      await e.ov("fo hub " + who);
      record(SEC_AN, visible ? "POS" : "NEG", "AN5 (" + who + "): Guest Requests tile is " + (visible ? "shown" : "hidden") + " and Room Block / Unblock is available",
        fo.includes("Guest Requests") === visible && (visible || !personal.includes("Guest Requests")) && fo.includes("Room Block / Unblock"), fo.slice(0, 300));
    });
  }

  // AN6: Room Block / Unblock requests
  for (const [tag, vp] of VPS) {
    await flow("AN6 " + tag, vp, FO, async (pg, e) => {
      await hub(pg, "Front Office");
      await pg.locator("main.app-main .tile-card").filter({ hasText: "Room Block / Unblock" }).first().click(); await pg.waitForTimeout(400);
      const screen = await txt(pg, "block-unblock-screen");
      const b1 = await txt(pg, "requested-block-rooms");
      const u1 = await txt(pg, "requested-unblock-rooms");
      const p408 = await txt(pg, "pms-blocked-408");
      const p409 = await txt(pg, "pms-blocked-409");
      await e.ov("block screen");
      record(SEC_AN, "POS", "AN6 (" + tag + "): 'Block or Unblock room' shows Requested Block Rooms, Requested Unblock Rooms and Actual Blocked Rooms (from PMS) with who, when and duration",
        screen.includes("Block or Unblock room") && !/Create \/ Confirm|Confirm Block|Mark Done in PMS/.test(screen)
          && /Requested Block Rooms/.test(b1) && /Room 101/.test(b1) && /Leaking pipe/.test(b1) && b1.includes(HK.name) && /\d{4}/.test(b1)
          && /Requested Unblock Rooms/.test(u1) && /Room 408/.test(u1) && /Repair finished/.test(u1) && u1.includes(MAINT_HOD.name)
          && /Actual Blocked Rooms \(from PMS\)/.test(screen) && /PMS OPERATOR/.test(p408) && /2 days 3 hrs/.test(p408) && /\d{4}/.test(p408) && /FRONT DESK LEAD/.test(p409) && /4 hrs \d+ min/.test(p409),
        JSON.stringify({ b1, u1, p408, p409 }).slice(0, 500));
      const modalOk = [];
      for (const [id, reason] of [["b1", "Leaking pipe"], ["b2", "Repair finished"]]) {
        await T(pg, "block-request-" + id).click(); await pg.waitForTimeout(250);
        const m = await txt(pg, "block-request-modal");
        const photo = T(pg, "block-request-photo");
        const w = (await photo.count()) ? (await photo.boundingBox()).width : 0;
        await e.ov("block modal " + id);
        modalOk.push(m.includes(reason) && /Requested by/.test(m) && /Date \/ time/.test(m) && w > 200);
        await T(pg, "block-request-modal").locator("button[aria-label='Close']").click(); await pg.waitForTimeout(150);
      }
      record(SEC_AN, "POS", "AN6b (" + tag + "): Clicking a Block or Unblock request opens a details modal with the full-size photo", modalOk.every(Boolean), JSON.stringify(modalOk));
      if (tag !== "390px") return;
      await pg.locator("[aria-label='Room number']").fill("102");
      await pg.locator("[aria-label='Request type']").selectOption("Block");
      await pg.locator("[aria-label='Reason']").fill("Broken window");
      await T(pg, "block-photo-input").setInputFiles({ name: "room.png", mimeType: "image/png", buffer: PNG });
      await T(pg, "block-photo-preview").waitFor();
      await T(pg, "block-submit").click(); await pg.waitForTimeout(400);
      const post = e.calls.find((c) => c.p === "/api/room-blocks");
      const listed = await txt(pg, "requested-block-rooms");
      const pms = await txt(pg, "pms-blocked-rooms");
      record(SEC_AN, "POS", "AN6c: Submitting creates only a request with the photo; the room is not blocked in the app",
        post?.body.room === "102" && post.body.action === "Block" && post.body.reason === "Broken window" && /^data:image\/jpeg;base64,/.test(post.body.photo || "")
          && /Room 102/.test(listed) && !/Room 102/.test(pms) && !e.calls.some((c) => c.p.startsWith("/api/rooms/")),
        JSON.stringify(e.calls.map((c) => c.method + " " + c.p)));
    });
  }
  for (const [who, u, all] of [["HK Staff", HK, false], ["Accounts Staff", ACC, false], ["Maintenance Manager", MAINT_HOD, true], ["HK Manager", HK_HOD, true]]) {
    await flow("AN6d " + who, { width: 390, height: 844 }, u, async (pg, e) => {
      await clickTile(pg, "Room Block / Unblock"); await pg.waitForTimeout(300);
      await pg.locator("[aria-label='Room number']").fill("409");
      await pg.locator("[aria-label='Request type']").selectOption("Unblock");
      await pg.locator("[aria-label='Reason']").fill("Ready for sale");
      await T(pg, "block-submit").click(); await pg.waitForTimeout(400);
      const post = e.calls.find((c) => c.p === "/api/room-blocks");
      const ub = await txt(pg, "requested-unblock-rooms");
      const screen = await txt(pg, "block-unblock-screen");
      await e.ov("block " + who);
      record(SEC_AN, "POS", "AN6d (" + who + "): Can submit an Unblock request and sees " + (all ? "all requests" : "their own requests"),
        post?.body.action === "Unblock" && /Ready for sale/.test(ub) && (all ? /Repair finished/.test(ub) : !/Repair finished/.test(ub) && /Showing your own requests/.test(screen)),
        ub.slice(0, 200));
    });
  }

  // AN7: PCI active-only
  for (const [tag, vp] of VPS) {
    await flow("AN7 " + tag, vp, HM, async (pg, e) => {
      await clickTile(pg, "Pre-Checkout Inspection (PCI)"); await pg.waitForTimeout(300);
      const ids = () => pg.locator("[data-testid='pci-active-list'] [data-testid^='pci-active-']").evaluateAll((els) => els.map((x) => x.getAttribute("data-testid").replace("pci-active-", "")).sort());
      const start = await ids();
      const s1 = await txt(pg, "pci-status-201"), s2 = await txt(pg, "pci-status-202");
      await e.ov("pci");
      await pg.locator("[aria-label='PCI room']").selectOption("101");
      await T(pg, "pci-request-btn").click(); await pg.waitForTimeout(300);
      const added = await ids();
      await T(pg, "pci-start-201").click(); await pg.waitForTimeout(300);
      const s1b = await txt(pg, "pci-status-201");
      await T(pg, "pci-ok-201").click(); await pg.waitForTimeout(300);
      await T(pg, "pci-damage-202").click(); await pg.waitForTimeout(200);
      await e.ov("pci damage");
      await T(pg, "pci-send-damage-202").click(); await pg.waitForTimeout(300);
      const end = await ids();
      const listTxt = await txt(pg, "pci-active-list");
      await pg.reload({ waitUntil: "domcontentloaded" }); await pg.waitForTimeout(900);
      await clickTile(pg, "Pre-Checkout Inspection (PCI)"); await pg.waitForTimeout(300);
      const reloaded = await ids();
      record(SEC_AN, "POS", "AN7 (" + tag + "): PCI lists only waiting and in-progress rooms; a completed PCI leaves the list immediately and stays gone after reload",
        JSON.stringify(start) === '["201","202"]' && /^Waiting/.test(s1) && s2 === "In Progress" && added.includes("101") && s1b === "In Progress"
          && JSON.stringify(end) === '["101"]' && !/Room 20[12]|Room 102/.test(listTxt) && JSON.stringify(reloaded) === '["101"]'
          && e.calls.filter((c) => c.body.action === "complete").length === 2,
        JSON.stringify({ start, s1, s2, added, s1b, end, reloaded }));
    });
  }

  // AN8: End-shift floor returns and handover exclude managers; no simulation controls in live mode
  await flow("AN8", { width: 390, height: 844 }, HK_HOD, async (pg, e) => {
    await clickTile(pg, "Laundry & Amenities"); await pg.waitForTimeout(300);
    const opts = (await pg.locator("select[aria-label^='Assign End Shift check'] option").allInnerTexts()).join(" | ");
    await e.ov("laundry");
    record(SEC_AN, "NEG", "AN8: End-Shift floor return assignment offers only HK cleaning staff", opts.includes(HK.name) && !opts.includes(HK_HOD.name), opts.slice(0, 200));
    await clickTile(pg, "Night Preparations"); await pg.waitForTimeout(300);
    const night = await pg.locator("main.app-main").innerText();
    record(SEC_AN, "NEG", "AN8b: Live Night Preparations has no roster simulation controls and shows 13 checklist tasks for the manager",
      !/Simulat/i.test(night) && (await txt(pg, "night-checklist-count")) === "0 / 13 done", (await txt(pg, "night-checklist-count")));
  });

  // AN9: Windows eZee sync script and installer contract
  {
    const dir = WINDOWS_DEPLOY_PREFIX;
    const raw = (f) => fs.readFileSync(dir + f);
    const sync = raw("MyCiti-Integrated-PMS-Sync.ps1"), inst = raw("Install-MyOA-EzeeSync.ps1"), upd = raw("Update-MyOA-EzeeSync.ps1");
    const fmt = (b) => b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf && !/(^|[^\r])\n/.test(b.toString("utf8")) && b.includes("# SIG # Begin signature block");
    const s = sync.toString("utf8");
    const sql = (/\$readOnlyQuery = @'([\s\S]*?)'@/.exec(s) || [])[1] || "";
    const readOnly = sql.length > 0 && !/\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|CREATE|EXEC|TRUNCATE)\b/i.test(sql);
    const fields = ["isBlocked", "blockedBy", "blockedAt", "blockReason", "blockedRooms", "cleanliness", "stayKind"].every((f) => new RegExp("\\b" + f + "\\s*=").test(s));
    const states = ["due_out", "due_in", "stayover", "vacant", "blocked_ooo"].every((k) => sql.includes("'" + k + "'"));
    record(SEC_AN, "POS", "AN9: Signed Windows sync script reads PMS_NextGen read-only and sends room status plus blocked-room details",
      fmt(sync) && readOnly && fields && states && /PMS_NextGen/.test(s) && /cfdeskuser_master/.test(sql) && /chkin_remark/.test(sql), JSON.stringify({ readOnly, fields, states }));
    for (const [name, b] of [["Install", inst], ["Update", upd]]) {
      const t = b.toString("utf8");
      const code = t.split("# SIG # Begin signature block")[0];
      const m = /\$bundledSyncBase64 = @'\r\n([\s\S]*?)\r\n'@/.exec(code);
      const bundled = !!m && Buffer.from(m[1].replace(/\s/g, ""), "base64").equals(sync);
      const body = code.replace(/\$bundledSyncBase64 = @'[\s\S]*?'@/, "");
      const cmds = body.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join("\n");
      const ok = fmt(b) && bundled && /DisableDomainCreds' -Value 0/.test(cmds) && /secedit\.exe/.test(cmds) && /SeBatchLogonRight/.test(cmds)
        && /-Password \$plainTaskPassword/.test(cmds) && /New-TimeSpan -Minutes 5/.test(cmds) && !/schtasks.*\/it|\bconhost.exe/i.test(cmds.replace(/.*forbidden \/it or conhost.*/g, ""));
      record(SEC_AN, "POS", "AN9b: " + name + " script bundles the signed sync script, sets DisableDomainCreds=0, grants SeBatchLogonRight and uses a 5-minute Password task", ok, "bundled=" + bundled);
    }
  }

  record(SEC_AN, "POS", "AN10: Section AN flows have 0 console errors, 0 page errors, 0 horizontal overflows at 360px, 390px and 1280px",
    errsAN.c.length === 0 && errsAN.p.length === 0 && errsAN.o.length === 0,
    "console=" + JSON.stringify(errsAN.c.slice(0, 4)) + " page=" + JSON.stringify(errsAN.p.slice(0, 3)) + " overflow=" + JSON.stringify(errsAN.o));
  allConsoleErrors.push(...errsAN.c.map((s) => "AN: " + s));
  allPageErrors.push(...errsAN.p.map((s) => "AN: " + s));
  allOverflows.push(...errsAN.o.map((s) => "AN: " + s));
}
}
