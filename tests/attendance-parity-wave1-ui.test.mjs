import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");
const tmpDir = path.join(root, "tests", ".attendance-parity-wave1-ui");
fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });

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

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

console.log("\nAttendance parity wave 1 UI\n");

await runTest("xlsx generator writes a real Office Open XML workbook", async () => {
  const outfile = path.join(tmpDir, "xlsxExport.mjs");
  await esbuild.build({
    entryPoints: [path.join(root, "web", "src", "lib", "xlsxExport.ts")],
    bundle: true,
    format: "esm",
    outfile,
    logLevel: "error",
  });
  const mod = await import(outfile + "?t=" + Date.now());
  const bytes = mod.buildXlsxWorkbook([{ name: "Hours", rows: [["Staff", "Hours"], ["Aina", 8]] }]);
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  assert.equal(bytes[2], 0x03);
  assert.equal(bytes[3], 0x04);
  const asText = Buffer.from(bytes).toString("utf8");
  assert.ok(asText.includes("xl/worksheets/sheet1.xml"));
  assert.ok(asText.includes("<worksheet"));
  assert.ok(asText.includes("Aina"));
});

await runTest("manager report filters and leaderboards are present", async () => {
  const src = read("web/src/screens/ReportsAndAuditScreens.tsx");
  assert.ok(src.includes('data-testid="manager-report-filters"'));
  assert.ok(src.includes('data-testid="manager-leaderboards"'));
  assert.ok(src.includes("By department"));
  assert.ok(src.includes("Most absent"));
  assert.ok(src.includes("Most late"));
  assert.ok(src.includes("Top performer"));
  assert.ok(src.includes("Most OT"));
  assert.ok(!/Attendance & Punctuality Report[\s\S]{0,1200}slice\(0, 8\)/.test(src));
});

await runTest("Enter OT End UI is wired on the shift clock", async () => {
  const src = read("web/src/screens/AttendanceScreens.tsx");
  assert.ok(src.includes('data-testid="enter-ot-end"'));
  assert.ok(src.includes("apiSubmitEmergencyOtEnd"));
  assert.ok(src.includes("Enter OT End"));
});

await runTest("HOD away toggle is present in Admin Settings", async () => {
  const src = read("web/src/screens/AdminSettingsWizard.tsx");
  assert.ok(src.includes('data-testid="hod-away-panel"'));
  assert.ok(src.includes("hod_away_uids"));
  assert.ok(src.includes("HOD is away"));
});

await runTest("department HOD and Maintenance Manager can open Admin Staff Shift Manager", async () => {
  const staffData = read("web/src/staffData.ts");
  const app = read("web/src/App.tsx");
  const admin = read("web/src/screens/AdminSettingsWizard.tsx");
  assert.ok(staffData.includes("isDeptHod(role)"));
  assert.ok(app.includes("isHod"));
  assert.ok(admin.includes('id: "staff_shift_manager"'));
  assert.ok(admin.includes('data-testid="admin-staff-shift-manager"'));
  assert.ok(admin.includes("hodOnlySetup"));
  assert.ok(admin.includes("staff_shift_manager") && admin.includes("maint_inventory"));
});

await runTest("report exports use xlsx and print PDF", async () => {
  const src = read("web/src/screens/ReportsAndAuditScreens.tsx");
  assert.ok(src.includes("downloadXlsx"));
  assert.ok(src.includes("printHtmlDocument"));
  assert.ok(src.includes('data-testid="payroll-export"'));
  assert.ok(src.includes('data-testid="hours-xlsx"'));
  assert.ok(src.includes('data-testid="ot-report-xlsx"'));
  assert.ok(src.includes('data-testid="ot-reason-breakdown"'));
  assert.ok(src.includes('data-testid="audit-xlsx"'));
  assert.ok(src.includes('data-testid="performance-xlsx"'));
  assert.ok(src.includes("Export PDF"));
});

fs.rmSync(tmpDir, { recursive: true, force: true });
const failed = results.filter((r) => !r.pass);
console.log("\nWave1 UI " + (results.length - failed.length) + "/" + results.length + " passed");
if (failed.length) process.exit(1);
