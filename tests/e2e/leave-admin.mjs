import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const id = "leave-admin";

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
// SECTION AT: Leave header, carry-forward, labor law, leave log, past-leave deletion & year-end rollover
// =====================================================================
{
  const SEC_AT = "Leave & Admin Batch (Sec AT)";
  const SRV = pathToFileURL(path.resolve(SERVER_SRC) + path.sep).href;
  const DIST = WEB_DIST_PREFIX;
  const { openMigratedSqlite } = await import(SRV + "local-server.ts");
  const { handleRequest } = await import(SRV + "router.ts");
  const { createUserProfile } = await import(SRV + "auth.ts");
  const { HOTEL_LAT, HOTEL_LNG } = await import(SRV + "attendance-clock.ts");
  const DAY = "2026-12-29";
  const at = (hhmm, d = DAY) => new Date(d + "T" + hhmm + ":00+08:00");
  const { sqlite, db } = openMigratedSqlite(":memory:");
  const env = { ezeeSyncToken: "as-sync-key", cronSecret: "as-cron" };
  const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, active: true, mustChangePassword: false, anywhere: true };
  let now = at("06:00");
  const api = async (method, url, token, body, headers = {}) => {
    const r = await handleRequest(db, new Request("https://myoa-test.local" + url, {
      method,
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }), env, now);
    return { status: r.status, body: await r.json() };
  };
  let seq = 0;
  const mk = async (key, nick, role, department, roles) => {
    seq += 1;
    const mobile = "+6012990" + String(1000 + seq);
    const u = await createUserProfile(db, boot, { uid: "at-" + key, staffCode: "AT" + seq, name: "LEGAL " + key.toUpperCase() + " NAME", mobile, role, department, roles, password: "Password!123" });
    await db.run("UPDATE users SET nickname = ?, must_change_password = 0 WHERE uid = ?", [nick, u.uid]);
    const token = (await api("POST", "/api/auth/login", null, { mobile, password: "Password!123" })).body.token;
    return { ...u, token };
  };
  const T = (pg, id) => pg.locator("[data-testid='" + id + "']");
  const txt = async (pg, id) => ((await T(pg, id).count()) ? (await T(pg, id).first().innerText()).replace(/\s+/g, " ").trim() : "");
  const HOTEL_IP = "203.0.113.30";

  async function live(user, { ip = HOTEL_IP, geo = { latitude: HOTEL_LAT, longitude: HOTEL_LNG, accuracy: 10 }, vp = { width: 390, height: 844 } } = {}) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: vp.width < 800, hasTouch: vp.width < 800, geolocation: geo, permissions: ["geolocation"], serviceWorkers: "block" });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const bad = [];
    page.on("console", (m) => {
      const where = m.location()?.url || "";
      // Known pre-existing hydration calls outside this change: maintenance inventory for non-maintenance roles and the monthly report period parameter.
      if (/\/api\/maintenance\/inventory$/.test(where) && m.text().includes("403")) return;
      if (/\/api\/reports\/monthly\?yearMonth=/.test(where) && m.text().includes("400")) return;
      if (/\/api\/housekeeping\/shift-staff$/.test(where) && m.text().includes("403")) return;
      if (m.type() === "error") allConsoleErrors.push("AT: " + m.text() + " @ " + (m.location()?.url || "")); });
    page.on("pageerror", (e) => allPageErrors.push("AT: " + e.message));
    page.on("request", (r) => { if (!/^(https:\/\/myoa-test\.local\/|data:|blob:)/.test(r.url())) allNetErrors.push("AT: " + r.url()); });
    page.on("dialog", (d) => { allConsoleErrors.push("AT dialog: " + d.message()); d.dismiss().catch(() => {}); });
    const types = { ".html": "text/html", ".js": "application/javascript", ".png": "image/png", ".webmanifest": "application/manifest+json" };
    await ctx.route("https://myoa-test.local/**", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (!u.pathname.startsWith("/api/")) {
        const f = DIST + (u.pathname === "/" ? "index.html" : u.pathname.slice(1));
        if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: "" });
        return route.fulfill({ status: 200, contentType: types[path.extname(f)] || "application/octet-stream", body: fs.readFileSync(f) });
      }
      const headers = { ...req.headers(), authorization: "Bearer " + user.token, "cf-connecting-ip": ip };
      delete headers.origin;
      const data = req.postDataBuffer();
      const res = await handleRequest(db, new Request(req.url(), { method: req.method(), headers, body: data || undefined }), env, now);
      if (res.status >= 400) bad.push(req.method() + " " + u.pathname + " " + res.status);
      await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    });
    const open = async () => {
      await page.clock.setFixedTime(now);
      await page.goto("https://myoa-test.local/", { waitUntil: "domcontentloaded" });
      await page.locator(".bottom-nav").waitFor();
      await page.waitForTimeout(700);
    };
    await open();
    const home = async () => { await page.locator(".bottom-nav button").filter({ hasText: "Personal" }).first().click(); await page.waitForTimeout(250); };
    const tile = async (name) => { await home(); await page.locator("main.app-main .tile-card").filter({ hasText: name }).first().click(); await page.waitForTimeout(400); };
    const ov = async (label) => {
      return checkOverflow(page, "AT " + label, allOverflows);
    };
    const toast = async () => ((await page.locator(".toast").count()) ? await page.locator(".toast").first().innerText() : "");
    return { ctx, page, open, home, tile, ov, toast, bad };
  }
  const run = async (name, fn) => {
    try { await fn(); } catch (err) { record(SEC_AT, "ERR", "Uncaught " + name, false, String(err.message).slice(0, 300)); }
  };
  const LEAVE = "Leave Application and Status";
  const shot = async (pg, name) => {
    if (!process.env.GR110_SHOTS) return;
    const vp = pg.viewportSize();
    const h = await pg.evaluate(() => document.documentElement.scrollHeight);
    await pg.setViewportSize({ width: vp.width, height: h + 80 });
    await pg.waitForTimeout(200);
    await pg.screenshot({ path: path.join(process.env.GR110_SHOTS, name), fullPage: true });
    await pg.setViewportSize(vp);
    await pg.waitForTimeout(150);
  };
  const subtitle = async (pg) => (await pg.locator(".subscreen-sub").first().innerText()).trim();
  const managerLeave = async (e) => {
    await e.home();
    await e.page.getByRole("button", { name: /^Manager$/ }).first().click(); await e.page.waitForTimeout(150);
    await e.tile(LEAVE);
  };
  const stamp = now.toISOString();
  const seed = (id, u, type, from, to, days, status, reason) =>
    db.run("INSERT INTO leave_requests (id, uid, department, leave_type, start_date, end_date, days, status, reason, created_at, updated_at) VALUES (?, ?, 'Housekeeping', ?, ?, ?, ?, ?, ?, ?, ?)", [id, u.uid, type, from, to, days, status, reason, stamp, stamp]);
  const logRows = (pg) => T(pg, "leave-log-row");
  try {
    const su = await mk("su", "Owner", "superuser", "", ["superuser"]);
    const hm = await mk("hm", "Chief", "hm", "Management", ["hm"]);
    const hr = await mk("hr", "Hana", "hod", "Housekeeping", ["hk_hod", "hr"]);
    const hod = await mk("hod", "Boss", "hod", "Housekeeping", ["hk_hod"]);
    const st = await mk("st", "Ravi", "staff", "Housekeeping", ["hk_staff"]);
    const neg = await mk("neg", "Diana", "staff", "Housekeeping", ["hk_staff"]);
    const mt = await mk("mt", "Badrul", "staff", "Maintenance", ["maint_staff"]);
    await db.run("UPDATE users SET al_entitlement = 14, al_carry_forward = 5, al_carry_forward_year = 2026 WHERE uid = ?", [st.uid]);
    await db.run("UPDATE users SET al_entitlement = 14, al_carry_forward = -5, al_carry_forward_year = 2026 WHERE uid = ?", [neg.uid]);
    await seed("at-past", st, "AL", "2026-12-07", "2026-12-07", 1, "approved", "Emergency - child unwell");
    await seed("at-mc", st, "MC", "2026-03-01", "2026-03-08", 8, "approved", "Fever");
    await seed("at-mc2", st, "MC", "2026-12-30", "2026-12-31", 2, "pending_hod", "Dengue");
    await seed("at-neg", neg, "AL", "2026-05-01", "2026-05-14", 14, "approved", "Family trip");

    await run("Header and personal cleanup", async () => {
      const e = await live(st);
      const pg = e.page;
      record(SEC_AT, "POS", "AT1: Personal tile is renamed Leave Application and Status", (await pg.locator("main.app-main .tile-card", { hasText: LEAVE }).count()) === 1 && !(await bodyText(pg)).includes("Leave & MC"));
      await e.tile(LEAVE);
      const main = await pg.locator("main.app-main").innerText();
      const bal = await txt(pg, "staff-leave-balances");
      record(SEC_AT, "POS", "AT2: Header shows current-year AL and carried-forward leave", (await pg.locator(".subscreen-title").innerText()) === LEAVE && (await subtitle(pg)) === "AL for 2026 14 days · Carried Forward Leave 2025 5 days", await subtitle(pg));
      record(SEC_AT, "NEG", "AT3: No EA 1955 subtitle, name pill or Approvals strip on Personal Leave",
        !main.includes("2-Step Approvals") && !bal.includes("EA 1955") && !bal.includes("Ravi") && (await pg.locator("main.app-main .seg.att-tabs").count()) === 0 && !/Medical \(MC\)|Hospitali|Maternity/.test(bal), bal);
      record(SEC_AT, "POS", "AT4: Consolidated AL is shown and remarks appear on leave rows with past leave locked",
        (await txt(pg, "leave-balance-available")).startsWith("18 / 19d") && (await T(pg, "leave-taken").innerText()).includes("Remarks: Emergency - child unwell") &&
        (await T(pg, "leave-approval-status").innerText()).includes("Remarks: Dengue") && (await T(pg, "leave-taken").locator("button", { hasText: "Cancel Leave" }).count()) === 0, bal);
      await e.ov("header");
      await shot(pg, "leave-header-bf.png");
      await e.ctx.close();
    });

    await run("Viewing as staff", async () => {
      await api("POST", "/api/auth/impersonate", su.token, { uid: mt.uid });
      const e = await live(su);
      await e.tile(LEAVE);
      record(SEC_AT, "NEG", "AT5: Viewing as a Maintenance staff member shows no Approvals strip", (await T(e.page, "impersonation-banner").count()) === 1 && (await e.page.locator("main.app-main .seg.att-tabs").count()) === 0);
      await T(e.page, "stop-impersonate-btn").click(); await e.page.waitForTimeout(800);
      await e.ctx.close();
    });

    await run("Statutory check", async () => {
      const e = await live(hod);
      await managerLeave(e);
      const check = await T(e.page, "approval-card-at-mc2").locator("[data-testid='statutory-check']").innerText();
      record(SEC_AT, "POS", "AT6: Manager approval card shows statutory used + applied / entitled and remarks",
        check === "MC: 8d used + 2d applied / 14d entitled" && (await T(e.page, "approval-card-at-past").innerText()).includes("Remarks: Emergency - child unwell") &&
        (await T(e.page, "approval-card-at-past").locator("button", { hasText: "Cancel Approved Leave" }).count()) === 0, check);
      await T(e.page, "leave-log-tab").click(); await e.page.waitForTimeout(500);
      record(SEC_AT, "NEG", "AT7: HOD leave log has no HR administration controls", (await logRows(e.page).count()) > 0 && (await T(e.page, "carry-forward-panel").count()) === 0 && (await e.page.locator("[data-testid^='request-delete-']").count()) === 0);
      await e.ov("hod log");
      await e.ctx.close();
    });

    await run("HR leave log", async () => {
      const e = await live(hr, { vp: { width: 390, height: 844 } });
      const pg = e.page;
      await managerLeave(e);
      await T(pg, "leave-log-tab").click(); await pg.waitForTimeout(600);
      const staffOpts = await T(pg, "log-staff").locator("option").allTextContents();
      const typeOpts = await T(pg, "log-type").locator("option").allTextContents();
      const total = await logRows(pg).count();
      await T(pg, "log-month").selectOption({ label: "Mar 2026" }); await pg.waitForTimeout(400);
      const march = await logRows(pg).allInnerTexts();
      await T(pg, "log-month").selectOption(""); await T(pg, "log-staff").selectOption({ label: "Diana" }); await pg.waitForTimeout(400);
      const diana = await logRows(pg).allInnerTexts();
      await T(pg, "log-staff").selectOption(""); await T(pg, "log-type").selectOption({ label: "MC" }); await pg.waitForTimeout(400);
      const mc = await logRows(pg).allInnerTexts();
      await T(pg, "log-type").selectOption(""); await pg.waitForTimeout(400);
      record(SEC_AT, "POS", "AT8: HR Leave Log filters by month, staff nickname and leave type and shows remarks",
        total === 4 && staffOpts.includes("Ravi") && !staffOpts.some((o) => o.includes("LEGAL")) && ["All", "AL", "EL", "MC", "UL", "Hospitalisation", "Maternity", "Paternity"].every((t) => typeOpts.includes(t)) &&
        march.length === 1 && march[0].includes("Remarks: Fever") && diana.length === 1 && diana[0].includes("Family trip") && mc.length === 2, JSON.stringify({ total, march: march.length, diana: diana.length, mc: mc.length }));
      await T(pg, "request-delete-at-past").click();
      const blocked = await T(pg, "delete-submit").isDisabled();
      await T(pg, "delete-reason").fill("Recorded twice");
      await T(pg, "cf-staff").selectOption(st.uid); await T(pg, "cf-days").fill("6"); await T(pg, "cf-note").fill("Corrected 2025 balance");
      await e.ov("hr log");
      await shot(pg, "hr-leave-log-filters.png");
      await T(pg, "delete-submit").click(); await pg.waitForTimeout(600);
      const del = await db.first("SELECT * FROM leave_deletion_requests WHERE leave_id = 'at-past'");
      record(SEC_AT, "POS", "AT9: HR submits a past-leave deletion request with a mandatory reason and cannot approve it",
        blocked && del?.reason === "Recorded twice" && del.status === "pending_hm" && (await T(pg, "deletion-request-at-past").locator("button", { hasText: "Approve" }).count()) === 0);
      await T(pg, "cf-submit").click(); await pg.waitForTimeout(600);
      const cf = await db.first("SELECT * FROM leave_carry_forward_requests WHERE uid = ?", [st.uid]);
      record(SEC_AT, "POS", "AT10: HR requests carry-forward that waits for HM approval", cf?.requested_days === 6 && cf.status === "pending_hm" && (await T(pg, "cf-request-" + st.uid).innerText()).includes("Waiting on Hotel Manager"));
      const opts = await T(pg, "rollover-option-" + neg.uid).locator("option").evaluateAll((o) => o.map((x) => x.value));
      const listed = await txt(pg, "rollover-" + neg.uid);
      await T(pg, "rollover-option-" + neg.uid).selectOption("deduct_next_year");
      await T(pg, "rollover-note-" + neg.uid).fill("Agreed with staff");
      await T(pg, "rollover-save-" + neg.uid).click(); await pg.waitForTimeout(600);
      const s = await db.first("SELECT * FROM leave_year_end_settlements WHERE uid = ?", [neg.uid]);
      record(SEC_AT, "POS", "AT11: Year-end rollover lists overdrawn staff and saves HR's settlement",
        listed.includes("-5d") && ["work_extra_days", "salary_deduct", "deduct_next_year"].every((o) => opts.includes(o)) && s?.option === "deduct_next_year" && s.days_settled === 5 && (await txt(pg, "rollover-settled-" + neg.uid)).includes("Agreed with staff"), listed);
      await e.ov("hr settled");
      await e.ctx.close();
    });

    await run("HM approvals", async () => {
      const e = await live(hm, { vp: { width: 1280, height: 900 } });
      const pg = e.page;
      await managerLeave(e);
      await T(pg, "leave-log-tab").click(); await pg.waitForTimeout(600);
      await e.ov("hm log");
      const noRequest = (await T(pg, "cf-submit").count()) === 0 && (await pg.locator("[data-testid^='request-delete-']").count()) === 0;
      await T(pg, "cf-request-" + st.uid).locator("button", { hasText: "Approve" }).click(); await pg.waitForTimeout(600);
      await T(pg, "deletion-request-at-past").locator("button", { hasText: "Approve" }).click(); await pg.waitForTimeout(600);
      const u = await db.first("SELECT al_carry_forward FROM users WHERE uid = ?", [st.uid]);
      const l = await db.first("SELECT status FROM leave_requests WHERE id = 'at-past'");
      record(SEC_AT, "POS", "AT12: HM approves carry-forward and past-leave deletion", noRequest && u.al_carry_forward === 6 && l.status === "cancelled");
      await e.ctx.close();
      const s2 = await live(st);
      await s2.tile(LEAVE);
      record(SEC_AT, "POS", "AT13: Approved carry-forward and refund update the staff header and balance",
        (await subtitle(s2.page)) === "AL for 2026 14 days · Carried Forward Leave 2025 6 days" && (await txt(s2.page, "leave-balance-available")).startsWith("20 / 20d"), (await subtitle(s2.page)) + " | " + (await txt(s2.page, "leave-balance-available")));
      await s2.ctx.close();
    });

    await run("Admin entitlements", async () => {
      const e = await live(hm, { vp: { width: 1280, height: 900 } });
      const pg = e.page;
      await pg.locator(".bottom-nav button").filter({ hasText: "More" }).first().click(); await pg.waitForTimeout(250);
      await pg.locator("main.app-main .tile-card").filter({ hasText: "Admin Settings" }).first().click(); await pg.waitForTimeout(400);
      await T(pg, "admin-settings-tile-leave").locator("button", { hasText: "Open Wizard" }).first().click(); await pg.waitForTimeout(400);
      const labor = await txt(pg, "labor-law-leave");
      if (process.env.GR110_SHOTS) await T(pg, "labor-law-leave").screenshot({ path: path.join(process.env.GR110_SHOTS, "part-labor.png") });
      await T(pg, "labor-law-MC").fill("18");
      await T(pg, "labor-law-save").click(); await pg.waitForTimeout(500);
      const saved = JSON.parse((await db.first("SELECT value_json FROM settings WHERE key = 'labor_law_leave_entitlements'")).value_json);
      record(SEC_AT, "POS", "AT14: Admin Labor Law Leave Entitled is editable and persisted",
        ["Labor Law Leave Entitled", "Medical / MC", "Hospitalisation", "Maternity", "Paternity"].every((t) => labor.includes(t)) && saved.MC === 18, labor);
      await e.ov("labor law");
      await pg.locator("button", { hasText: "Close Wizard" }).click(); await pg.waitForTimeout(200);
      await T(pg, "admin-settings-tile-roles").locator("button", { hasText: "Open Wizard" }).first().click(); await pg.waitForTimeout(400);
      await T(pg, "edit-staff-" + st.uid).click(); await pg.waitForTimeout(200);
      const field = T(pg, "al-entitled-" + st.uid);
      const initial = await field.inputValue();
      if (process.env.GR110_SHOTS) await T(pg, "user-row-" + st.uid).screenshot({ path: path.join(process.env.GR110_SHOTS, "part-al.png") });
      await field.fill("16");
      await T(pg, "al-entitled-save-" + st.uid).click(); await pg.waitForTimeout(500);
      const u = await db.first("SELECT al_entitlement, al_carry_forward FROM users WHERE uid = ?", [st.uid]);
      record(SEC_AT, "POS", "AT15: Admin Users has an editable per-staff AL Entitled", initial === "14" && u.al_entitlement === 16 && u.al_carry_forward === 6 && (await T(pg, "al-entitled-" + su.uid).count()) === 0, initial + " " + JSON.stringify(u));
      await e.ov("al entitled");
      await e.ctx.close();
    });

    await run("Overdrawn preview", async () => {
      const e = await live(neg);
      await e.tile(LEAVE);
      record(SEC_AT, "POS", "AT16: Overdrawn consolidated AL stays negative and red", (await txt(e.page, "leave-balance-available")).startsWith("-5 / 9d") && (await T(e.page, "leave-balance-overdrawn").count()) === 1 && (await subtitle(e.page)).endsWith("Carried Forward Leave 2025 -5 days"));
      await e.ctx.close();
    });
  } catch (err) {
    record(SEC_AT, "ERR", "Sec AT setup", false, String(err.message).slice(0, 300));
  } finally {
    sqlite.close();
  }
}

}
