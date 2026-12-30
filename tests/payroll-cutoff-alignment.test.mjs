import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  cutoffPeriod,
  DEFAULT_OT_CUTOFF,
  DEFAULT_SALARY_CUTOFF,
  monthLockPeriodFromCutoff,
  payrollMonthForLeave,
} from "../web/src/payrollCutoff.ts";
import {
  cutoffPeriod as serverCutoffPeriod,
  payrollMonthForLeave as serverPayrollMonthForLeave,
} from "../server/src/payroll-cutoff.ts";
import { countLeaveDays } from "../web/src/leaveDays.ts";
import { getCycleBounds, periodKeyForDate } from "../server/src/rosters.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");
const bundle = path.join(root, "tests", ".payroll-cutoff-bundle.mjs");
await esbuild.build({
  entryPoints: [path.join(root, "web", "src", "staffData.ts")],
  bundle: true,
  format: "esm",
  outfile: bundle,
  logLevel: "error",
});
const staff = await import(bundle + "?t=" + Date.now());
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

function workingDays(from, to, holidays) {
  return countLeaveDays(from, to, false, "Annual", holidays);
}

await runTest("default 26-25 salary and 21-20 OT keep leave payroll months, working-day splits, and OT windows independent", async () => {
  const today = "2026-12-20";
  const salary = cutoffPeriod(today, DEFAULT_SALARY_CUTOFF);
  const ot = cutoffPeriod(today, DEFAULT_OT_CUTOFF);
  assert.deepEqual(salary, { start: "2026-11-26", end: "2026-12-25", label: "2026-11-26 – 2026-12-25" });
  assert.deepEqual(ot, { start: "2026-11-21", end: "2026-12-20", label: "2026-11-21 – 2026-12-20" });
  assert.deepEqual(serverCutoffPeriod(today, DEFAULT_SALARY_CUTOFF), salary);

  const dec27 = payrollMonthForLeave("2026-12-27", "2026-12-27", DEFAULT_SALARY_CUTOFF);
  assert.equal(dec27.afterCutoff, true);
  assert.equal(dec27.split, false);
  assert.deepEqual(dec27.months.map((m) => m.label), ["Jan 2027"]);
  assert.equal(serverPayrollMonthForLeave("2026-12-27", "2026-12-27", DEFAULT_SALARY_CUTOFF).months[0].label, "Jan 2027");

  const split = payrollMonthForLeave("2026-12-24", "2026-12-27", DEFAULT_SALARY_CUTOFF);
  assert.equal(split.split, true);
  assert.deepEqual(split.months.map((m) => m.label), ["Dec 2026", "Jan 2027"]);

  const holidays = new Set(["2026-12-25"]);
  assert.equal(workingDays("2026-12-24", "2026-12-25", holidays), 1);
  assert.equal(workingDays("2026-12-26", "2026-12-27", holidays), 1);
  assert.equal(staff.countOverlapDays("2026-12-24", "2026-12-27", salary.start, salary.end, "Full Day", holidays, "Annual"), 1);
  assert.equal(staff.countOverlapDays("2026-12-24", "2026-12-27", "2026-12-26", "2027-01-25", "Full Day", holidays, "Annual"), 1);
  assert.equal(staff.countOverlapDays("2026-12-24", "2026-12-24", salary.start, salary.end, "AM Half-Day", holidays, "Annual"), 0.5);
  assert.equal(staff.countOverlapDays("2026-12-27", "2026-12-27", salary.start, salary.end, "Full Day", holidays, "Annual"), 0);

  const sa = staff.createStaffAppState();
  sa.leaves = [
    { id: "al-1", staffId: "att-0007", name: "Siti", dept: "Housekeeping", type: "Annual", from: "2026-12-24", to: "2026-12-24", halfDay: "Full Day", days: 1, reason: "al", status: "Approved" },
    { id: "mc-1", staffId: "att-0007", name: "Siti", dept: "Housekeeping", type: "Medical (MC)", from: "2026-12-23", to: "2026-12-23", halfDay: "Full Day", days: 1, reason: "mc", status: "Approved" },
    { id: "ul-1", staffId: "att-0007", name: "Siti", dept: "Housekeeping", type: "Unpaid", from: "2026-12-22", to: "2026-12-22", halfDay: "Full Day", days: 1, reason: "ul", status: "Approved" },
    { id: "al-next", staffId: "att-0007", name: "Siti", dept: "Housekeeping", type: "Annual", from: "2026-12-26", to: "2026-12-26", halfDay: "Full Day", days: 1, reason: "after", status: "Approved" },
  ];
  sa.ots = [
    { id: "ot-in", staffId: "att-0007", name: "Siti", dept: "Housekeeping", date: "2026-11-22", start: "18:00", end: "20:00", hours: 2, reason: "ot-in", source: "OT Tab", createdBy: "HM", createdByRole: "hm", createdAtMs: 1, startMs: 1, status: "approved", hmAutoApproveAtMs: null, dayType: "W" },
    { id: "ot-out", staffId: "att-0007", name: "Siti", dept: "Housekeeping", date: "2026-12-22", start: "18:00", end: "21:00", hours: 3, reason: "ot-out", source: "OT Tab", createdBy: "HM", createdByRole: "hm", createdAtMs: 1, startMs: 1, status: "approved", hmAutoApproveAtMs: null, dayType: "W" },
  ];
  const rows = staff.buildPayroll16Rows(sa, "hm", "Admin & Finance", salary.start, salary.end, { start: ot.start, end: ot.end });
  const row = rows.find((r) => r.staffCode === "MC-0007");
  assert.ok(row);
  assert.equal(row.annualLeaveDays, 1);
  assert.equal(row.medicalLeaveDays, 1);
  assert.equal(row.unpaidLeaveDays, 1);
  assert.equal(row.paidLeaveDays, 2);
  assert.equal(row.normalOtApproved, 2);

  const lock = monthLockPeriodFromCutoff(today, DEFAULT_SALARY_CUTOFF, DEFAULT_OT_CUTOFF);
  assert.equal(lock.periodStart, salary.start);
  assert.equal(lock.periodEnd, salary.end);
  assert.equal(lock.cutoffDay, DEFAULT_SALARY_CUTOFF.startDay);
  assert.equal(lock.otPeriodStart, ot.start);
  assert.equal(lock.otPeriodEnd, ot.end);
  const bounds = getCycleBounds("2026-12", DEFAULT_SALARY_CUTOFF);
  assert.equal(bounds.cycleStart, "2026-11-26");
  assert.equal(bounds.cycleEnd, "2026-12-25");
  assert.equal(periodKeyForDate("2026-12-26", DEFAULT_SALARY_CUTOFF), "2027-01");
});

await runTest("changing salary to 21-20 and OT to 16-15 updates reports, leave split, payroll tags, and month lock together", async () => {
  const today = "2026-12-20";
  const salaryCutoff = { startDay: 21, endDay: 20 };
  const otCutoff = { startDay: 16, endDay: 15 };
  const salary = cutoffPeriod(today, salaryCutoff);
  const ot = cutoffPeriod(today, otCutoff);
  assert.deepEqual(salary, { start: "2026-11-21", end: "2026-12-20", label: "2026-11-21 – 2026-12-20" });
  assert.deepEqual(ot, { start: "2026-12-16", end: "2027-01-15", label: "2026-12-16 – 2027-01-15" });

  const after = payrollMonthForLeave("2026-12-22", "2026-12-22", salaryCutoff);
  assert.equal(after.afterCutoff, true);
  assert.deepEqual(after.months.map((m) => m.label), ["Jan 2027"]);

  const split = payrollMonthForLeave("2026-12-18", "2026-12-22", salaryCutoff);
  assert.equal(split.split, true);
  assert.deepEqual(split.months.map((m) => m.label), ["Dec 2026", "Jan 2027"]);

  const holidays = new Set(["2026-12-25"]);
  assert.equal(staff.countOverlapDays("2026-12-18", "2026-12-22", salary.start, salary.end, "Full Day", holidays, "Annual"), 2);
  assert.equal(staff.countOverlapDays("2026-12-18", "2026-12-22", "2026-12-21", "2027-01-20", "Full Day", holidays, "Annual"), 2);

  const sa = staff.applyCutoffSettings(staff.createStaffAppState(), salaryCutoff, otCutoff, today);
  assert.equal(sa.monthLock.periodStart, salary.start);
  assert.equal(sa.monthLock.periodEnd, salary.end);
  assert.equal(sa.monthLock.cutoffDay, 21);
  assert.equal(sa.monthLock.lockDay, 21);
  assert.equal(sa.monthLock.otPeriodStart, ot.start);
  assert.equal(sa.monthLock.otCutoffDay, 16);
  assert.equal(sa.monthLock.locked, false);
  sa.leaves = [
    { id: "al-2", staffId: "att-0007", name: "Siti", dept: "Housekeeping", type: "Annual", from: "2026-12-18", to: "2026-12-18", halfDay: "Full Day", days: 1, reason: "al", status: "Approved" },
  ];
  sa.ots = [
    { id: "ot-otwin", staffId: "att-0007", name: "Siti", dept: "Housekeeping", date: "2026-12-16", start: "18:00", end: "20:00", hours: 2, reason: "ot", source: "OT Tab", createdBy: "HM", createdByRole: "hm", createdAtMs: 1, startMs: 1, status: "approved", hmAutoApproveAtMs: null, dayType: "W" },
    { id: "ot-salary-only", staffId: "att-0007", name: "Siti", dept: "Housekeeping", date: "2026-12-10", start: "18:00", end: "21:00", hours: 4, reason: "ot2", source: "OT Tab", createdBy: "HM", createdByRole: "hm", createdAtMs: 1, startMs: 1, status: "approved", hmAutoApproveAtMs: null, dayType: "W" },
  ];
  const row = staff.buildPayroll16Rows(sa, "hm", "Admin & Finance", salary.start, salary.end, { start: ot.start, end: ot.end }).find((r) => r.staffCode === "MC-0007");
  assert.equal(row.annualLeaveDays, 1);
  assert.equal(row.normalOtApproved, 2);

  const reports = fs.readFileSync(path.join(root, "web/src/screens/ReportsAndAuditScreens.tsx"), "utf8");
  const leaveAdmin = fs.readFileSync(path.join(root, "web/src/screens/LeaveAdminPanel.tsx"), "utf8");
  const leaveScreen = fs.readFileSync(path.join(root, "web/src/screens/LeaveModuleScreen.tsx"), "utf8");
  const attendance = fs.readFileSync(path.join(root, "web/src/screens/AttendanceScreens.tsx"), "utf8");
  const staffSrc = fs.readFileSync(path.join(root, "web/src/staffData.ts"), "utf8");
  assert.match(reports, /cutoffPeriod\(todayKl, salaryCutoff\)/);
  assert.match(reports, /salaryPeriod\.start/);
  assert.match(reports, /otPeriod\.start/);
  assert.match(leaveAdmin, /payrollMonthForLeave/);
  assert.match(leaveScreen, /payrollMonthForLeave/);
  assert.doesNotMatch(attendance, /Lock Month \(Day 27\)/);
  assert.doesNotMatch(staffSrc, /27th–26th Cycle/);
  assert.doesNotMatch(reports, /2026-12-01/);
  const bounds = getCycleBounds("2026-12", salaryCutoff);
  assert.equal(bounds.cycleStart, "2026-11-21");
  assert.equal(bounds.cycleEnd, "2026-12-20");
  assert.equal(periodKeyForDate("2026-12-21", salaryCutoff), "2027-01");
});

const failed = results.filter((r) => !r.pass);
console.log("payroll-cutoff-alignment: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
process.exit(failed.length ? 1 : 0);
