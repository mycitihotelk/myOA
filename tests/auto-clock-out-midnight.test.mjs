import assert from "node:assert/strict";
import { createUserProfile, loginWithMobile } from "../server/src/auth.ts";
import { HOTEL_LAT, HOTEL_LNG, recordClockPunch } from "../server/src/attendance-clock.ts";
import { klDateTimeToUtc } from "../server/src/db.ts";
import { openMigratedSqlite } from "../server/src/local-server.ts";
import { clockOtPunch, createOtRequest } from "../server/src/ot.ts";
import { handleRequest } from "../server/src/router.ts";
import { upsertShift } from "../server/src/rosters.ts";
import { runCronTick } from "../server/src/cron.ts";

const GEO = { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 };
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

function at(date, hhmm) {
  return klDateTimeToUtc(date, hhmm);
}

async function fixture() {
  const { db } = openMigratedSqlite(":memory:");
  const boot = {
    uid: "u-boot",
    role: "superuser",
    department: "",
    name: "Boot",
    mobile: null,
    email: null,
    staffCode: null,
    extraViewDepts: [],
    canActAsHm: false,
    canClaimOt: false,
    active: true,
    mustChangePassword: false,
    anywhere: true,
  };
  const mk = (uid, role, department, extra = {}) =>
    createUserProfile(
      db,
      boot,
      {
        uid,
        staffCode: uid,
        name: extra.name || uid,
        mobile: extra.mobile,
        password: "Password!123",
        role,
        department,
        anywhere: true,
        attendanceStartsFrom: "2023-01-01",
        ...extra,
      },
      at("2026-12-29", "08:00"),
    );
  const su = await mk("su", "superuser", "", { mobile: "+60128884001" });
  const hm = await mk("hm", "hm", "Management", { mobile: "+60128884002" });
  const day = await mk("dayhk", "staff", "Housekeeping", { mobile: "+60128884003", name: "Day Staff" });
  const otStaff = await mk("otstaff", "staff", "Housekeeping", { mobile: "+60128884004", name: "OT Staff" });
  const night = await mk("night", "staff", "Front Office", { mobile: "+60128884005", name: "Night Staff" });
  const nightOt = await mk("nightot", "staff", "Housekeeping", { mobile: "+60128884006", name: "Night OT Staff" });
  await upsertShift(db, su, { code: "HK_M4", name: "HK M4", department: "Housekeeping", startTime: "09:30", endTime: "18:30", breakMinutes: 60 }, at("2026-12-29", "08:00"));
  await upsertShift(db, su, { code: "FO_N", name: "FO Night", department: "Front Office", startTime: "22:00", endTime: "07:00", breakMinutes: 60, overnight: true }, at("2026-12-29", "08:00"));
  await db.run("UPDATE users SET default_shift_code = 'HK_M4', pattern = 'WWWWWWW' WHERE uid IN ('dayhk','otstaff','nightot')");
  await db.run("UPDATE users SET default_shift_code = 'FO_N', pattern = 'WWWWWWW' WHERE uid = 'night'");
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", at("2026-12-29", "08:00"))).token;
  const tokens = {
    day: await tokenOf("+60128884003"),
    ot: await tokenOf("+60128884004"),
    night: await tokenOf("+60128884005"),
    nightOt: await tokenOf("+60128884006"),
  };
  const call = async (method, pathName, token, body, when) => {
    const r = await handleRequest(
      db,
      new Request("https://myoa.local" + pathName, {
        method,
        headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      { cronSecret: "test-cron" },
      when,
    );
    const text = await r.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }
    return { status: r.status, body: parsed };
  };
  return { db, su, hm, day, otStaff, night, nightOt, tokens, call };
}

console.log("\nRunning after-midnight auto clock-out tests...\n");

await runTest("Forgotten HK_M4 day shift is auto-clocked-out at 18:30 MYT with audit comment, and cron is idempotent", async () => {
  const f = await fixture();
  const inn = await recordClockPunch(f.db, f.day, { action: "in", geo: GEO }, at("2026-12-29", "10:25"));
  assert.equal(inn.ledger.clock_in_time, "10:25");
  assert.equal(inn.ledger.work_date, "2026-12-29");
  assert.equal(inn.ledger.clock_out_at, null);

  const tick1 = await runCronTick(f.db, at("2026-12-30", "00:05"));
  assert.equal(tick1.errors, undefined);
  const closed = await f.db.first("SELECT * FROM attendance_daily_ledger WHERE uid = 'dayhk' AND work_date = '2026-12-29'");
  assert.equal(closed.clock_out_time, "18:30");
  assert.equal(closed.clock_out_at, at("2026-12-29", "18:30").toISOString());
  assert.equal(closed.auto_closed, 1);
  assert.match(String(closed.adjusted_reason || ""), /scheduled end 18:30/);
  assert.match(String(closed.clock_out_flags || ""), /Auto clock-out after midnight/);

  const audits = await f.db.all("SELECT * FROM audit_log WHERE action = 'auto_clock_out' AND entity_id = ?", [closed.id]);
  assert.equal(audits.length, 1);
  const details = JSON.parse(audits[0].details_json);
  assert.equal(details.scheduledEnd, "18:30");
  assert.equal(details.reason, "forgotten_shift_after_midnight");
  assert.match(String(details.comment || ""), /scheduled end 18:30/);

  const tick2 = await runCronTick(f.db, at("2026-12-30", "00:10"));
  assert.equal(tick2.autoClose.closedPunches, 0);
  const auditsAgain = await f.db.all("SELECT * FROM audit_log WHERE action = 'auto_clock_out' AND entity_id = ?", [closed.id]);
  assert.equal(auditsAgain.length, 1);
  const closedAgain = await f.db.first("SELECT clock_out_at, clock_out_time, version FROM attendance_daily_ledger WHERE id = ?", [closed.id]);
  assert.equal(closedAgain.clock_out_time, "18:30");
  assert.equal(closedAgain.clock_out_at, closed.clock_out_at);
  assert.equal(closedAgain.version, closed.version);
});

await runTest("Forgotten non-overnight OT is auto-clocked-out at 21:30 MYT with audit comment", async () => {
  const f = await fixture();
  await recordClockPunch(f.db, f.otStaff, { action: "in", geo: GEO }, at("2026-12-29", "09:30"));
  await recordClockPunch(f.db, f.otStaff, { action: "out", geo: GEO }, at("2026-12-29", "18:30"));
  const ot = await createOtRequest(
    f.db,
    f.hm,
    { targetUid: "otstaff", workDate: "2026-12-29", startTime: "18:30", endTime: "21:30", reason: "Late checkout rush" },
    at("2026-12-29", "17:00"),
  );
  assert.equal(ot.status, "approved");
  await clockOtPunch(f.db, f.otStaff, ot.id, "ot_in", GEO, at("2026-12-29", "18:35"));

  const tick = await runCronTick(f.db, at("2026-12-30", "00:05"));
  assert.equal(tick.errors, undefined);
  const closed = await f.db.first("SELECT * FROM ot_requests WHERE id = ?", [ot.id]);
  assert.equal(closed.ot_clock_out_time, "21:30");
  assert.equal(closed.ot_clock_out_at, at("2026-12-29", "21:30").toISOString());
  assert.equal(closed.auto_closed, 1);
  assert.match(String(closed.reason || ""), /scheduled end 21:30/);
  assert.match(String(closed.ot_flags_json || ""), /Auto OT clock-out after midnight/);

  const audits = await f.db.all("SELECT * FROM audit_log WHERE action = 'auto_ot_clock_out' AND entity_id = ?", [ot.id]);
  assert.equal(audits.length, 1);
  const details = JSON.parse(audits[0].details_json);
  assert.equal(details.scheduledEnd, "21:30");
  assert.equal(details.reason, "forgotten_ot_after_midnight");
  assert.match(String(details.comment || ""), /scheduled end 21:30/);

  await runCronTick(f.db, at("2026-12-30", "00:10"));
  const auditsAgain = await f.db.all("SELECT * FROM audit_log WHERE action = 'auto_ot_clock_out' AND entity_id = ?", [ot.id]);
  assert.equal(auditsAgain.length, 1);
});

await runTest("Overnight shift 22:00-07:00 and overnight OT 23:00-03:00 are not auto-clocked-out at 00:05 MYT", async () => {
  const f = await fixture();
  await recordClockPunch(f.db, f.night, { action: "in", geo: GEO }, at("2026-12-29", "22:05"));
  await recordClockPunch(f.db, f.nightOt, { action: "in", geo: GEO }, at("2026-12-29", "09:30"));
  await recordClockPunch(f.db, f.nightOt, { action: "out", geo: GEO }, at("2026-12-29", "18:30"));
  const ot = await createOtRequest(
    f.db,
    f.hm,
    { targetUid: "nightot", workDate: "2026-12-29", startTime: "23:00", endTime: "03:00", overnight: true, reason: "Overnight cover" },
    at("2026-12-29", "19:00"),
  );
  assert.equal(ot.status, "approved");
  await clockOtPunch(f.db, f.nightOt, ot.id, "ot_in", GEO, at("2026-12-29", "23:05"));

  const tick = await runCronTick(f.db, at("2026-12-30", "00:05"));
  assert.equal(tick.errors, undefined);
  const nightLedger = await f.db.first("SELECT * FROM attendance_daily_ledger WHERE uid = 'night' AND work_date = '2026-12-29'");
  assert.equal(nightLedger.clock_out_at, null);
  assert.equal(nightLedger.auto_closed, 0);
  const otRow = await f.db.first("SELECT * FROM ot_requests WHERE id = ?", [ot.id]);
  assert.equal(otRow.ot_clock_out_at, null);
  assert.equal(otRow.auto_closed, 0);
  const shiftAudits = await f.db.all("SELECT * FROM audit_log WHERE action = 'auto_clock_out' AND entity_id = ?", [nightLedger.id]);
  const otAudits = await f.db.all("SELECT * FROM audit_log WHERE action = 'auto_ot_clock_out' AND entity_id = ?", [ot.id]);
  assert.equal(shiftAudits.length, 0);
  assert.equal(otAudits.length, 0);
});

await runTest("After yesterday's shift is closed, today's Clock In remains available", async () => {
  const f = await fixture();
  await recordClockPunch(f.db, f.day, { action: "in", geo: GEO }, at("2026-12-29", "10:25"));
  await runCronTick(f.db, at("2026-12-30", "00:05"));

  const today = await f.call("GET", "/api/attendance/today", f.tokens.day, undefined, at("2026-12-30", "09:35"));
  assert.equal(today.status, 200);
  assert.equal(today.body.workDate, "2026-12-30");
  assert.equal(today.body.ledger, null);

  const inn = await f.call("POST", "/api/attendance/clock", f.tokens.day, { action: "in", geo: GEO }, at("2026-12-30", "09:35"));
  assert.equal(inn.status, 200);
  assert.equal(inn.body.ledger.work_date, "2026-12-30");
  assert.equal(inn.body.ledger.clock_in_time, "09:35");
  assert.equal(inn.body.ledger.clock_out_at, null);

  const yesterday = await f.db.first("SELECT clock_out_time FROM attendance_daily_ledger WHERE uid = 'dayhk' AND work_date = '2026-12-29'");
  assert.equal(yesterday.clock_out_time, "18:30");
});

await runTest("Manual morning clock-out of yesterday's open shift still allows today's Clock In", async () => {
  const f = await fixture();
  await recordClockPunch(f.db, f.day, { action: "in", geo: GEO }, at("2026-12-29", "10:25"));
  const out = await recordClockPunch(f.db, f.day, { action: "out", geo: GEO }, at("2026-12-30", "08:10"));
  assert.equal(out.overnightClosed, true);
  assert.equal(out.workDate, "2026-12-29");

  const today = await f.call("GET", "/api/attendance/today", f.tokens.day, undefined, at("2026-12-30", "09:35"));
  assert.equal(today.status, 200);
  assert.equal(today.body.ledger, null);

  const inn = await f.call("POST", "/api/attendance/clock", f.tokens.day, { action: "in", geo: GEO }, at("2026-12-30", "09:35"));
  assert.equal(inn.status, 200);
  assert.equal(inn.body.ledger.work_date, "2026-12-30");
  assert.equal(inn.body.ledger.clock_in_time, "09:35");
});

const failed = results.filter((r) => !r.pass);
console.log("\nTOTAL", results.length, "PASS", results.length - failed.length, "FAIL", failed.length);
if (failed.length) process.exitCode = 1;
