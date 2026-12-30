import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createUserProfile, loginWithMobile } from "../server/src/auth.ts";
import { HOTEL_LAT, HOTEL_LNG, recordClockPunch } from "../server/src/attendance-clock.ts";
import { klDateTimeToUtc } from "../server/src/db.ts";
import { openMigratedSqlite } from "../server/src/local-server.ts";
import { clockOtPunch, createOtRequest } from "../server/src/ot.ts";
import { handleRequest } from "../server/src/router.ts";
import { upsertShift } from "../server/src/rosters.ts";
import { runCronTick } from "../server/src/cron.ts";

const GEO = { lat: HOTEL_LAT, lng: HOTEL_LNG, accuracyM: 10 };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");
const bundle = path.join(root, "tests", ".clock-schedule-bundle.mjs");
await esbuild.build({
  entryPoints: [path.join(root, "web", "src", "clockSchedule.ts")],
  bundle: true,
  format: "esm",
  outfile: bundle,
  logLevel: "error",
});
const { clockInOpensAtMs, scheduledShiftForClockIn, shiftClockInGate, shiftClockInOpen } = await import(bundle + "?t=" + Date.now());
fs.rmSync(bundle, { force: true });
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

function parseKlMs(date, hhmm) {
  return Date.parse(date + "T" + hhmm + ":00+08:00");
}

function helperState(shifts, ots = []) {
  return {
    regularShifts: { uid: "dayhk", date: "2026-12-30", shifts },
    adminCfg: { publicHolidays: [] },
    roster: {},
    ots,
  };
}

const person = { id: "dayhk", defaultShift: "HK 09:30–18:30", shift: "HK 09:30–18:30", status: "Not in yet" };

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
  const su = await mk("su", "superuser", "", { mobile: "+60128885001" });
  const hm = await mk("hm", "hm", "Management", { mobile: "+60128885002" });
  const day = await mk("dayhk", "staff", "Housekeeping", { mobile: "+60128885003", name: "Day Staff" });
  const otStaff = await mk("otstaff", "staff", "Housekeeping", { mobile: "+60128885004", name: "OT Staff" });
  const eotStaff = await mk("eotstaff", "staff", "Housekeeping", { mobile: "+60128885005", name: "EOT Staff" });
  const afterStaff = await mk("afterstaff", "staff", "Housekeeping", { mobile: "+60128885006", name: "After Staff" });
  const night = await mk("night", "staff", "Front Office", { mobile: "+60128885007", name: "Night Staff" });
  await upsertShift(db, su, { code: "HK_M4", name: "HK M4", department: "Housekeeping", startTime: "09:30", endTime: "18:30", breakMinutes: 60 }, at("2026-12-29", "08:00"));
  await upsertShift(db, su, { code: "FO_N", name: "FO Night", department: "Front Office", startTime: "22:00", endTime: "07:00", breakMinutes: 60, overnight: true }, at("2026-12-29", "08:00"));
  await db.run("UPDATE users SET default_shift_code = 'HK_M4', pattern = 'WWWWWWW' WHERE uid IN ('dayhk','otstaff','eotstaff','afterstaff')");
  await db.run("UPDATE users SET default_shift_code = 'FO_N', pattern = 'WWWWWWW' WHERE uid = 'night'");
  const tokenOf = async (mobile) => (await loginWithMobile(db, mobile, "Password!123", at("2026-12-29", "08:00"))).token;
  const tokens = {
    day: await tokenOf("+60128885003"),
    ot: await tokenOf("+60128885004"),
    eot: await tokenOf("+60128885005"),
    after: await tokenOf("+60128885006"),
    night: await tokenOf("+60128885007"),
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
  return { db, su, hm, day, otStaff, eotStaff, afterStaff, night, tokens, call };
}

console.log("\nRunning clock-in window and OT/EOT shift-start handoff tests...\n");

await runTest("helper disables Clock In more than 2h before shift start and enables it inside the window", () => {
  const sa = helperState([{ date: "2026-12-30", start: "09:30", end: "18:30" }]);
  const startMs = parseKlMs("2026-12-30", "09:30");
  const opens = clockInOpensAtMs(startMs);
  assert.equal(shiftClockInOpen(opens - 60_000, startMs), false);
  assert.equal(shiftClockInOpen(opens, startMs), true);
  const early = shiftClockInGate(sa, person, "2026-12-30", parseKlMs("2026-12-30", "07:29"));
  assert.equal(early.windowOpen, false);
  assert.equal(early.opensAtHhmm, "07:30");
  const open = shiftClockInGate(sa, person, "2026-12-30", parseKlMs("2026-12-30", "07:30"));
  assert.equal(open.windowOpen, true);
  const overnightSa = helperState([{ date: "2026-12-29", start: "22:00", end: "07:00" }]);
  const overnightPerson = { id: "dayhk", defaultShift: "Night 22:00–07:00", shift: "Night 22:00–07:00", status: "Not in yet" };
  const overnight = scheduledShiftForClockIn(overnightSa, overnightPerson, "2026-12-30", parseKlMs("2026-12-30", "01:00"));
  assert.equal(overnight?.start, "22:00");
  assert.equal(overnight?.date, "2026-12-29");
});

await runTest("helper hides Clock In while OT or EOT is active", () => {
  const saOt = helperState([{ date: "2026-12-30", start: "09:30", end: "18:30" }], [
    { id: "ot1", staffId: "dayhk", otClockIn: "18:40", status: "approved", otType: "after" },
  ]);
  const otGate = shiftClockInGate(saOt, person, "2026-12-30", parseKlMs("2026-12-30", "19:00"));
  assert.equal(otGate.otActive, true);
  assert.equal(otGate.eotActive, false);
  const saEot = helperState([{ date: "2026-12-30", start: "09:30", end: "18:30" }], [
    { id: "eot1", staffId: "dayhk", otClockIn: "19:00", status: "approved", otType: "emergency" },
  ]);
  const eotGate = shiftClockInGate(saEot, person, "2026-12-30", parseKlMs("2026-12-30", "19:10"));
  assert.equal(eotGate.otActive, true);
  assert.equal(eotGate.eotActive, true);
  const gateSrc = fs.readFileSync(path.join(root, "web/src/screens/ClockInGate.tsx"), "utf8");
  const clockSrc = fs.readFileSync(path.join(root, "web/src/screens/AttendanceScreens.tsx"), "utf8");
  assert.match(gateSrc, /ot-active-clock-in-hidden/);
  assert.match(gateSrc, /gate\.otActive \? null/);
  assert.match(clockSrc, /!clockInGate\.otActive/);
  assert.match(clockSrc, /clock-in-opens-at/);
});

await runTest("POST /api/attendance/clock rejects clock-in more than 2h before shift start and allows it inside the window", async () => {
  const f = await fixture();
  const early = await f.call("POST", "/api/attendance/clock", f.tokens.day, { action: "in", geo: GEO }, at("2026-12-30", "07:29"));
  assert.equal(early.status, 409);
  assert.equal(early.body.error, "CLOCK_IN_NOT_OPEN");
  assert.match(String(early.body.message || ""), /Clock-in opens at 07:30 \(2 hours before shift start\)/);
  const open = await f.call("POST", "/api/attendance/clock", f.tokens.day, { action: "in", geo: GEO }, at("2026-12-30", "07:30"));
  assert.equal(open.status, 200);
  assert.equal(open.body.ledger.clock_in_time, "07:30");
});

await runTest("overnight Clock In stays available after midnight until the overnight shift ends", async () => {
  const f = await fixture();
  const tooEarly = await f.call("POST", "/api/attendance/clock", f.tokens.night, { action: "in", geo: GEO }, at("2026-12-29", "19:59"));
  assert.equal(tooEarly.status, 409);
  assert.equal(tooEarly.body.error, "CLOCK_IN_NOT_OPEN");
  const opened = await f.call("POST", "/api/attendance/clock", f.tokens.night, { action: "in", geo: GEO }, at("2026-12-29", "20:00"));
  assert.equal(opened.status, 200);
  const f2 = await fixture();
  const afterMidnight = await f2.call("POST", "/api/attendance/clock", f2.tokens.night, { action: "in", geo: GEO }, at("2026-12-30", "01:00"));
  assert.equal(afterMidnight.status, 200);
});

await runTest("POST /api/attendance/clock rejects shift clock-in while OT or EOT is still open", async () => {
  const f = await fixture();
  await recordClockPunch(f.db, f.otStaff, { action: "in", geo: GEO }, at("2026-12-29", "09:30"));
  await recordClockPunch(f.db, f.otStaff, { action: "out", geo: GEO }, at("2026-12-29", "18:30"));
  const ot = await createOtRequest(
    f.db,
    f.hm,
    { targetUid: "otstaff", workDate: "2026-12-29", startTime: "18:30", endTime: "21:30", reason: "Late checkout rush" },
    at("2026-12-29", "17:00"),
  );
  await clockOtPunch(f.db, f.otStaff, ot.id, "ot_in", GEO, at("2026-12-29", "18:35"));
  const blocked = await f.call("POST", "/api/attendance/clock", f.tokens.ot, { action: "in", geo: GEO }, at("2026-12-30", "07:30"));
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error, "OT_STILL_OPEN");
});

await runTest("cron tick auto clocks out open OT and EOT at shift start, notifies once, leaves after-shift OT open", async () => {
  const f = await fixture();
  await recordClockPunch(f.db, f.otStaff, { action: "in", geo: GEO }, at("2026-12-29", "09:30"));
  await recordClockPunch(f.db, f.otStaff, { action: "out", geo: GEO }, at("2026-12-29", "18:30"));
  await f.db.run(
    `INSERT INTO ot_requests
      (id, uid, department, work_date, day_type, start_time, end_time, requested_minutes, approved_minutes,
       multiplier, source, is_emergency, status, created_by, reason, ot_clock_in_at, ot_clock_in_time, created_at, updated_at)
     VALUES ('ot-open-1', 'otstaff', 'Housekeeping', '2026-12-30', 'W', '06:00', '12:00', 360, 360,
             1.5, 'hm', 0, 'approved', 'hm', 'Early cover', ?, '06:05', ?, ?)`,
    [at("2026-12-30", "06:05").toISOString(), at("2026-12-30", "06:05").toISOString(), at("2026-12-30", "06:05").toISOString()],
  );

  await recordClockPunch(f.db, f.eotStaff, { action: "in", geo: GEO }, at("2026-12-29", "09:30"));
  await recordClockPunch(f.db, f.eotStaff, { action: "out", geo: GEO }, at("2026-12-29", "18:30"));
  const eot = await createOtRequest(
    f.db,
    f.hm,
    { targetUid: "eotstaff", workDate: "2026-12-29", startTime: "19:00", endTime: "21:00", isEmergency: true, replacesUid: "dayhk", reason: "Cover" },
    at("2026-12-29", "18:40"),
  );
  await clockOtPunch(f.db, f.eotStaff, eot.id, "ot_in", GEO, at("2026-12-29", "19:05"));

  await recordClockPunch(f.db, f.afterStaff, { action: "in", geo: GEO }, at("2026-12-30", "09:30"));
  await recordClockPunch(f.db, f.afterStaff, { action: "out", geo: GEO }, at("2026-12-30", "18:30"));
  const afterOt = await createOtRequest(
    f.db,
    f.hm,
    { targetUid: "afterstaff", workDate: "2026-12-30", startTime: "18:30", endTime: "21:30", reason: "Evening rush" },
    at("2026-12-30", "17:00"),
  );
  await clockOtPunch(f.db, f.afterStaff, afterOt.id, "ot_in", GEO, at("2026-12-30", "18:35"));

  const beforeStart = await runCronTick(f.db, at("2026-12-30", "09:29"));
  assert.equal(beforeStart.errors, undefined);
  const stillOpenOt = await f.db.first("SELECT ot_clock_out_at FROM ot_requests WHERE id = 'ot-open-1'");
  const stillOpenEot = await f.db.first("SELECT ot_clock_out_at FROM ot_requests WHERE id = ?", [eot.id]);
  assert.equal(stillOpenOt.ot_clock_out_at, null);
  assert.equal(stillOpenEot.ot_clock_out_at, null);

  const tick1 = await runCronTick(f.db, at("2026-12-30", "09:30"));
  assert.equal(tick1.errors, undefined);
  const closedOt = await f.db.first("SELECT * FROM ot_requests WHERE id = 'ot-open-1'");
  const closedEot = await f.db.first("SELECT * FROM ot_requests WHERE id = ?", [eot.id]);
  const afterRow = await f.db.first("SELECT * FROM ot_requests WHERE id = ?", [afterOt.id]);
  assert.equal(closedOt.ot_clock_out_time, "09:30");
  assert.equal(closedOt.ot_clock_out_at, at("2026-12-30", "09:30").toISOString());
  assert.match(String(closedOt.reason || ""), /scheduled shift start/);
  assert.match(String(closedOt.ot_flags_json || ""), /auto_ot_clock_out_shift_start/);
  assert.equal(closedEot.ot_clock_out_time, "09:30");
  assert.equal(closedEot.ot_clock_out_at, at("2026-12-30", "09:30").toISOString());
  assert.match(String(closedEot.reason || ""), /scheduled shift start/);
  assert.equal(afterRow.ot_clock_out_at, null);

  const otAudits = await f.db.all("SELECT * FROM audit_log WHERE action = 'auto_ot_clock_out_shift_start' AND entity_id = 'ot-open-1'");
  const eotAudits = await f.db.all("SELECT * FROM audit_log WHERE action = 'auto_ot_clock_out_shift_start' AND entity_id = ?", [eot.id]);
  assert.equal(otAudits.length, 1);
  assert.equal(eotAudits.length, 1);
  const otNotes = await f.db.all("SELECT * FROM notifications WHERE uid = 'otstaff' AND kind = 'ot_auto_clock_out_shift_start' AND ref_id = 'ot-open-1'");
  const eotNotes = await f.db.all("SELECT * FROM notifications WHERE uid = 'eotstaff' AND kind = 'ot_auto_clock_out_shift_start' AND ref_id = ?", [eot.id]);
  assert.equal(otNotes.length, 1);
  assert.equal(eotNotes.length, 1);
  assert.match(String(otNotes[0].body || ""), /clock in for your shift now/);
  assert.match(String(eotNotes[0].body || ""), /clock in for your shift now/);

  const tick2 = await runCronTick(f.db, at("2026-12-30", "09:35"));
  assert.equal(tick2.errors, undefined);
  const otAuditsAgain = await f.db.all("SELECT * FROM audit_log WHERE action = 'auto_ot_clock_out_shift_start' AND entity_id = 'ot-open-1'");
  const eotAuditsAgain = await f.db.all("SELECT * FROM audit_log WHERE action = 'auto_ot_clock_out_shift_start' AND entity_id = ?", [eot.id]);
  const otNotesAgain = await f.db.all("SELECT * FROM notifications WHERE uid = 'otstaff' AND kind = 'ot_auto_clock_out_shift_start' AND ref_id = 'ot-open-1'");
  const eotNotesAgain = await f.db.all("SELECT * FROM notifications WHERE uid = 'eotstaff' AND kind = 'ot_auto_clock_out_shift_start' AND ref_id = ?", [eot.id]);
  assert.equal(otAuditsAgain.length, 1);
  assert.equal(eotAuditsAgain.length, 1);
  assert.equal(otNotesAgain.length, 1);
  assert.equal(eotNotesAgain.length, 1);
  const afterAgain = await f.db.first("SELECT ot_clock_out_at, version FROM ot_requests WHERE id = ?", [afterOt.id]);
  assert.equal(afterAgain.ot_clock_out_at, null);
  const closedOtAgain = await f.db.first("SELECT ot_clock_out_time, version FROM ot_requests WHERE id = 'ot-open-1'");
  assert.equal(closedOtAgain.ot_clock_out_time, "09:30");
  assert.equal(closedOtAgain.version, closedOt.version);
});

const failed = results.filter((r) => !r.pass);
console.log("\nTOTAL", results.length, "PASS", results.length - failed.length, "FAIL", failed.length);
if (failed.length) process.exitCode = 1;
