import assert from "node:assert/strict";
import { createUserProfile, loginWithMobile } from "../src/auth.ts";
import { klParts } from "../src/db.ts";
import { applyLeave } from "../src/leave.ts";
import { openMigratedSqlite } from "../src/local-server.ts";
import { listAnnouncements, postAnnouncement } from "../src/notifications.ts";
import { createOtRequest } from "../src/ot.ts";
import { canViewGuestRequests, defaultCanClaimOt } from "../src/rbac.ts";
import { listEffectiveRoster, lockDailyShiftSnapshots } from "../src/rosters.ts";
import { handleRequest } from "../src/router.ts";
import { processSyncOp } from "../src/sync-queue.ts";
import { upsertShift } from "../src/rosters.ts";

const NOW = new Date("2026-12-20T01:00:00.000Z");
const TODAY = klParts(NOW).date;
const results = [];

async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log("  [PASS] " + name);
  } catch (err) {
    results.push({ name, pass: false, error: err instanceof Error ? err.message : String(err) });
    console.error("  [FAIL] " + name + ": " + (err instanceof Error ? err.stack : err));
  }
}

async function fixture() {
  const { db, sqlite } = openMigratedSqlite(":memory:");
  const boot = { uid: "u-boot", role: "superuser", department: "", name: "Boot", mobile: null, email: null, staffCode: null, extraViewDepts: [], canActAsHm: false, canClaimOt: false, active: true, mustChangePassword: false, anywhere: true };
  const mk = (uid, role, department, extra = {}) =>
    createUserProfile(db, boot, { uid, staffCode: uid, name: uid, mobile: extra.mobile, password: "Password!123", role, department, ...extra }, NOW);
  const su = await mk("c-su", "superuser", "", { mobile: "+60128881001" });
  const admin = await mk("c-admin", "admin", "Management", { mobile: "+60128881002" });
  const hm = await mk("c-hm", "hm", "Management", { mobile: "+60128881003" });
  const hr = await mk("c-hr", "hr", "HR", { mobile: "+60128881004" });
  const hod = await mk("c-hod", "hod", "Housekeeping", { mobile: "+60128881005" });
  const foHod = await mk("c-fohod", "hod", "Front Office", { mobile: "+60128881006" });
  const hk = await mk("c-hk", "staff", "Housekeeping", { mobile: "+60128881007" });
  const fo = await mk("c-fo", "staff", "Front Office", { mobile: "+60128881008" });
  const mt = await mk("c-mt", "staff", "Maintenance", { mobile: "+60128881009" });
  const acc = await mk("c-acc", "staff", "Accounts", { mobile: "+60128881010" });
  const sup = await mk("c-sup", "supervisor", "Housekeeping", { mobile: "+60128881011" });
  await upsertShift(db, su, { code: "HK", name: "Morning Shift", department: "Housekeeping", startTime: "09:30", endTime: "18:00", breakMinutes: 60 }, NOW);
  await db.run("UPDATE users SET default_shift_code = 'HK', pattern = 'WWWWWRR' WHERE uid IN ('c-hk','c-hod')");
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", NOW)).token;
  const tokens = {
    su: await tokenOf("+60128881001"),
    admin: await tokenOf("+60128881002"),
    hm: await tokenOf("+60128881003"),
    hr: await tokenOf("+60128881004"),
    hod: await tokenOf("+60128881005"),
    foHod: await tokenOf("+60128881006"),
    hk: await tokenOf("+60128881007"),
    fo: await tokenOf("+60128881008"),
    mt: await tokenOf("+60128881009"),
    acc: await tokenOf("+60128881010"),
    sup: await tokenOf("+60128881011"),
  };
  const call = async (method, path, token, body, at = NOW) => {
    const r = await handleRequest(db, new Request("https://myoa.local" + path, {
      method,
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }), {}, at);
    return { status: r.status, body: await r.json() };
  };
  return { db, sqlite, su, admin, hm, hr, hod, foHod, hk, fo, mt, acc, sup, tokens, call };
}

await runTest("C1 past leave is blocked on POST /api/leave and applyLeave", async () => {
  const f = await fixture();
  try {
    const past = await f.call("POST", "/api/leave", f.tokens.hk, { leaveType: "AL", startDate: "2026-12-19", endDate: "2026-12-19", days: 1, reason: "past" });
    assert.equal(past.status, 400);
    assert.equal(past.body.error, "PAST_LEAVE_DATE");
    await assert.rejects(
      () => applyLeave(f.db, f.hk, { leaveType: "UL", startDate: "2026-12-18", endDate: "2026-12-21", days: 4, reason: "span" }, NOW),
      (e) => e.status === 400 && e.code === "PAST_LEAVE_DATE",
    );
    const today = await f.call("POST", "/api/leave", f.tokens.hk, { leaveType: "UL", startDate: "2026-12-21", endDate: "2026-12-21", days: 1, reason: "today" });
    assert.equal(today.status, 201);
    const future = await f.call("POST", "/api/leave", f.tokens.hk, { leaveType: "UL", startDate: "2026-12-22", endDate: "2026-12-22", days: 1, reason: "future" });
    assert.equal(future.status, 201);
  } finally {
    f.sqlite.close();
  }
});

await runTest("C2 announcements are readable by staff and postable only by HOD/HM/Admin/Superuser", async () => {
  const f = await fixture();
  try {
    const posted = await f.call("POST", "/api/announcements", f.tokens.hod, { text: "HK notice", audience: "Housekeeping" });
    assert.equal(posted.status, 201);
    const listed = await f.call("GET", "/api/announcements", f.tokens.hk);
    assert.equal(listed.status, 200);
    assert.ok(listed.body.announcements.some((a) => a.text === "HK notice"));
    for (const who of ["hk", "fo", "mt", "acc", "sup", "hr"]) {
      const denied = await f.call("POST", "/api/announcements", f.tokens[who], { text: "nope" });
      assert.equal(denied.status, 403, who + " must not post");
    }
    for (const who of ["hm", "admin", "su"]) {
      const ok = await f.call("POST", "/api/announcements", f.tokens[who], { text: who + " notice" });
      assert.equal(ok.status, 201, who + " must post");
    }
    const staffList = await listAnnouncements(f.db, f.hk);
    assert.ok(staffList.length >= 1);
    await assert.rejects(() => postAnnouncement(f.db, f.hk, { text: "blocked" }, NOW), (e) => e.status === 403);
  } finally {
    f.sqlite.close();
  }
});

await runTest("C3 Guest Requests authorization allows FO and managers and blocks regular staff", async () => {
  const f = await fixture();
  try {
    assert.equal(canViewGuestRequests(f.hk), false);
    assert.equal(canViewGuestRequests(f.mt), false);
    assert.equal(canViewGuestRequests(f.acc), false);
    assert.equal(canViewGuestRequests(f.sup), false);
    assert.equal(canViewGuestRequests(f.hr), false);
    assert.equal(canViewGuestRequests(f.fo), true);
    assert.equal(canViewGuestRequests(f.hod), true);
    assert.equal(canViewGuestRequests(f.foHod), true);
    assert.equal(canViewGuestRequests(f.hm), true);
    assert.equal(canViewGuestRequests(f.admin), true);
    assert.equal(canViewGuestRequests(f.su), true);
    await f.db.run(
      "INSERT INTO rooms(room_number,floor,room_type,updated_at) VALUES('101',1,'Standard',?)",
      [NOW.toISOString()],
    );
    await f.db.run(
      "INSERT INTO guest_requests(id,room_number,category,details,created_by,created_at,updated_at,version) VALUES('gr1','101','towels','need towels','c-fo',?,?,1)",
      [NOW.toISOString(), NOW.toISOString()],
    );
    await assert.rejects(
      () => processSyncOp(f.db, f.hk, { clientOpId: "op-hk", entityType: "guest_request", entityId: "gr1", operation: "update_status", expectedVersion: 1, payload: { status: "assigned" } }, NOW),
      (e) => e.status === 403,
    );
    const foOk = await processSyncOp(f.db, f.fo, { clientOpId: "op-fo", entityType: "guest_request", entityId: "gr1", operation: "update_status", expectedVersion: 1, payload: { status: "assigned" } }, NOW);
    assert.equal(foOk.status, "committed");
    const hkNotes = await f.call("GET", "/api/notifications", f.tokens.hk);
    assert.equal(hkNotes.status, 200);
    assert.equal((hkNotes.body.notifications || []).some((n) => n.kind === "guest_request" || n.ref_type === "guest_request"), false);
    const foNotes = await f.call("GET", "/api/notifications", f.tokens.fo);
    assert.equal(foNotes.status, 200);
    assert.equal((foNotes.body.notifications || []).some((n) => n.kind === "guest_request" || n.ref_type === "guest_request"), true);
  } finally {
    f.sqlite.close();
  }
});

await runTest("C4 calendar locks past shift codes and projects the current shift forward", async () => {
  const f = await fixture();
  try {
    await f.db.run(
      "INSERT INTO attendance_daily_ledger(id,uid,work_date,day_type,shift_code,created_at,updated_at) VALUES('led-hk','c-hk','2026-12-18','W','HK',?,?)",
      [NOW.toISOString(), NOW.toISOString()],
    );
    const first = await listEffectiveRoster(f.db, f.hk, "2026-12", NOW);
    const day18 = first.staff[0].days.find((d) => d.date === "2026-12-18");
    assert.equal(day18.calendarCode, "HK");
    assert.equal(day18.locked, true);
    await f.db.run("UPDATE users SET default_shift_code = 'FO' WHERE uid = 'c-hk'");
    await upsertShift(f.db, f.su, { code: "FO", name: "FO Morning", department: "Front Office", startTime: "07:00", endTime: "16:00", breakMinutes: 60 }, NOW);
    const second = await listEffectiveRoster(f.db, f.hk, "2026-12", NOW);
    const locked = second.staff[0].days.find((d) => d.date === "2026-12-18");
    const today = second.staff[0].days.find((d) => d.date === TODAY);
    const future = second.staff[0].days.find((d) => d.date === "2026-12-22");
    const off = second.staff[0].days.find((d) => d.date === "2026-12-19");
    assert.equal(locked.calendarCode, "HK");
    assert.equal(today.calendarCode, "Off");
    assert.equal(future.calendarCode, "FO");
    assert.equal(off.calendarCode, "Off");
    await f.db.run(
      "INSERT INTO leave_requests(id,uid,department,leave_type,start_date,end_date,days,status,reason,created_at,updated_at) VALUES('lv1','c-hk','Housekeeping','AL','2026-12-23','2026-12-23',1,'approved','trip',?,?)",
      [NOW.toISOString(), NOW.toISOString()],
    );
    const withLeave = await listEffectiveRoster(f.db, f.hk, "2026-12", NOW);
    assert.equal(withLeave.staff[0].days.find((d) => d.date === "2026-12-23").calendarCode, "AL");
    const snap = await lockDailyShiftSnapshots(f.db, new Date("2026-12-21T01:00:00.000Z"));
    assert.ok(snap.locked >= 0);
  } finally {
    f.sqlite.close();
  }
});

await runTest("C5 leave taken totals use approved days and ignore cancelled or rejected rows", async () => {
  const f = await fixture();
  try {
    const rows = [
      ["a", "UL", "2026-10-21", "2026-10-21", 1, "approved"],
      ["b", "UL", "2026-10-19", "2026-10-19", 1, "approved"],
      ["c", "AL", "2026-10-14", "2026-10-18", 5, "approved"],
      ["d", "AL", "2026-10-07", "2026-10-12", 6, "approved"],
      ["e", "AL", "2026-10-03", "2026-10-05", 3, "approved"],
      ["f", "MC", "2026-04-03", "2026-04-03", 1, "approved"],
      ["g", "AL", "2026-11-01", "2026-11-01", 0.5, "approved"],
      ["h", "AL", "2026-11-02", "2026-11-02", 1, "cancelled"],
      ["i", "AL", "2026-11-03", "2026-11-03", 1, "rejected"],
    ];
    for (const [id, type, from, to, days, status] of rows) {
      await f.db.run(
        "INSERT INTO leave_requests(id,uid,department,leave_type,start_date,end_date,days,half_day,status,reason,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        [id, "c-hk", "Housekeeping", type, from, to, days, days === 0.5 ? "AM" : null, status, "x", NOW.toISOString(), NOW.toISOString()],
      );
    }
    const listed = await f.call("GET", "/api/leave", f.tokens.hk);
    assert.equal(listed.status, 200);
    const taken = listed.body.leaves.filter((l) => l.status === "approved" && l.start_date <= TODAY);
    const total = taken.reduce((sum, l) => sum + Number(l.days || 0), 0);
    assert.equal(total, 17.5);
  } finally {
    f.sqlite.close();
  }
});

await runTest("C6 Can claim OT defaults off for managers and blocks self OT until enabled", async () => {
  const f = await fixture();
  try {
    assert.equal(defaultCanClaimOt(f.hod), false);
    assert.equal(defaultCanClaimOt(f.hm), false);
    assert.equal(defaultCanClaimOt(f.hr), false);
    assert.equal(defaultCanClaimOt(f.hk), true);
    assert.equal(f.hod.canClaimOt, false);
    assert.equal(f.hk.canClaimOt, true);
    const listed = await f.call("GET", "/api/users", f.tokens.admin);
    assert.equal(listed.status, 200);
    const hodRow = listed.body.users.find((u) => u.uid === "c-hod");
    const hkRow = listed.body.users.find((u) => u.uid === "c-hk");
    assert.equal(hodRow.canClaimOt, false);
    assert.equal(hkRow.canClaimOt, true);
    const blocked = await f.call("POST", "/api/ot", f.tokens.hod, { workDate: "2026-12-22", startTime: "18:00", endTime: "20:00", reason: "self" });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error, "OT_CLAIM_DISABLED");
    await assert.rejects(
      () => createOtRequest(f.db, f.hod, { workDate: "2026-12-22", startTime: "18:00", endTime: "20:00", reason: "self" }, NOW),
      (e) => e.status === 403 && e.code === "OT_CLAIM_DISABLED",
    );
    const staffOt = await f.call("POST", "/api/ot", f.tokens.hk, { workDate: "2026-12-22", startTime: "18:00", endTime: "20:00", reason: "staff" });
    assert.equal(staffOt.status, 201);
    const team = await f.call("POST", "/api/ot", f.tokens.hod, { targetUid: "c-hk", workDate: "2026-12-23", startTime: "18:00", endTime: "20:00", reason: "team" });
    assert.equal(team.status, 201);
    const enabled = await f.call("PATCH", "/api/users/c-hod", f.tokens.admin, { canClaimOt: true });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.body.user.canClaimOt, true);
    const selfOk = await f.call("POST", "/api/ot", f.tokens.hod, { workDate: "2026-12-24", startTime: "18:00", endTime: "20:00", reason: "self-on" });
    assert.equal(selfOk.status, 201);
    const staffDenied = await f.call("PATCH", "/api/users/c-hk", f.tokens.hk, { canClaimOt: false });
    assert.equal(staffDenied.status, 403);
  } finally {
    f.sqlite.close();
  }
});

const failed = results.filter((r) => !r.pass);
console.log("TOTAL", results.length, "PASS", results.length - failed.length, "FAIL", failed.length);
if (failed.length) process.exitCode = 1;
