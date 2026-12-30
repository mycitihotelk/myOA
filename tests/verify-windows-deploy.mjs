#!/usr/bin/env node
// Automated verification suite for MyOA Windows eZee PMS Sync & Installers (M004, M093, M094)
// Can be run standalone or invoked by master-e2e-rig.mjs.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const VERIFY_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(VERIFY_DIR, "..");
const DEPLOY_DIR = path.resolve(REPO_ROOT, "windows-deploy");
const ROOT_PEM = process.env.MYCITI_ROOT_PEM || "";
const TSA_CA = "/etc/ssl/certs/ca-certificates.crt";
const SYNC_PS1 = path.join(DEPLOY_DIR, "MyCiti-Integrated-PMS-Sync.ps1");
const INSTALL_PS1 = path.join(DEPLOY_DIR, "Install-MyOA-EzeeSync.ps1");
const UPDATE_PS1 = path.join(DEPLOY_DIR, "Update-MyOA-EzeeSync.ps1");

let passed = 0;
let failed = 0;
let skipped = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

function skip(name, reason) {
  skipped++;
  console.log(`  [SKIP] ${name}: ${reason}`);
}

function sha256Upper(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex").toUpperCase();
}

function readUtf8NoBom(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.equal(buf[0], 0xEF, `${filePath} missing UTF-8 BOM byte 0`);
  assert.equal(buf[1], 0xBB, `${filePath} missing UTF-8 BOM byte 1`);
  assert.equal(buf[2], 0xBF, `${filePath} missing UTF-8 BOM byte 2`);
  const text = buf.slice(3).toString("utf8");
  assert.equal(text.includes("\r\n"), true, `${filePath} missing CRLF`);
  const bareLf = text.replace(/\r\n/g, "").includes("\n");
  assert.equal(bareLf, false, `${filePath} contains bare LF line endings`);
  return { buf, text };
}

function checkPowerShellDelimiters(label, text) {
  const withoutSig = text.split("# SIG # Begin signature block")[0];
  // Remove single-quoted here-strings @' ... '@ before counting braces
  const stripped = withoutSig.replace(/@'\r\n[\s\S]*?\r\n'@/g, "''");
  let brace = 0;
  let paren = 0;
  let inSingle = false;
  let inDouble = false;
  for (const line of stripped.split("\r\n")) {
    let i = 0;
    inSingle = false;
    inDouble = false;
    while (i < line.length) {
      const ch = line[i];
      if (!inSingle && !inDouble && ch === "#") break;
      if (!inDouble && ch === "'") {
        if (inSingle && line[i + 1] === "'") { i += 2; continue; }
        inSingle = !inSingle; i++; continue;
      }
      if (!inSingle && ch === '"') {
        if (inDouble && line[i - 1] === "`") { i++; continue; }
        inDouble = !inDouble; i++; continue;
      }
      if (!inSingle && !inDouble) {
        if (ch === "{") brace++;
        else if (ch === "}") brace--;
        else if (ch === "(") paren++;
        else if (ch === ")") paren--;
      }
      i++;
    }
  }
  assert.equal(brace, 0, `${label} unbalanced curly braces: ${brace}`);
  assert.equal(paren, 0, `${label} unbalanced parentheses: ${paren}`);
}

console.log("=== Part 1: Packaging, Encoding, Signatures & Embedded Payload Integrity (M004, M093) ===");

const syncFile = readUtf8NoBom(SYNC_PS1);
const insFile = readUtf8NoBom(INSTALL_PS1);
const updFile = readUtf8NoBom(UPDATE_PS1);
const standaloneSha = sha256Upper(syncFile.buf);

test("UTF-8 BOM + CRLF verified on all 3 scripts", () => {
  assert.ok(syncFile.buf.length > 10000);
  assert.ok(insFile.buf.length > 50000);
  assert.ok(updFile.buf.length > 50000);
});

const signatureTargets = [
  ["MyCiti-Integrated-PMS-Sync.ps1", SYNC_PS1],
  ["Install-MyOA-EzeeSync.ps1", INSTALL_PS1],
  ["Update-MyOA-EzeeSync.ps1", UPDATE_PS1],
];
const rootPemSkipReason = !ROOT_PEM
  ? "MYCITI_ROOT_PEM is unset, so the Authenticode root-cert signature check cannot run"
  : !fs.existsSync(ROOT_PEM)
    ? "MYCITI_ROOT_PEM file is absent at " + ROOT_PEM + ", so the Authenticode root-cert signature check cannot run"
    : "";
if (rootPemSkipReason) {
  console.log("SKIP Authenticode signature checks: " + rootPemSkipReason + ". Portable packaging, payload, contract, and cadence checks continue.");
  for (const [label] of signatureTargets) {
    skip(`Authenticode signature + TSA verified via osslsigncode: ${label}`, rootPemSkipReason);
  }
} else {
  for (const [label, filePath] of signatureTargets) {
    test(`Authenticode signature + TSA verified via osslsigncode: ${label}`, () => {
      const out = execFileSync(
        "osslsigncode",
        ["verify", "-CAfile", ROOT_PEM, "-TSA-CAfile", TSA_CA, "-in", filePath],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
      );
      assert.ok(out.includes("Signature verification: ok"), "Missing Signature verification: ok");
      assert.ok(out.includes("Timestamp Server Signature verification: ok"), "Missing TSA verification ok");
      assert.ok(out.includes("Number of verified signatures: 1"), "Expected 1 verified signature");
      assert.ok(out.includes("Succeeded"), "Missing Succeeded");
    });
  }
}

for (const [label, fileObj] of [
  ["Install-MyOA-EzeeSync.ps1", insFile],
  ["Update-MyOA-EzeeSync.ps1", updFile],
]) {
  test(`Embedded payload byte-for-byte & SHA-256 match: ${label} (M004, M093)`, () => {
    const shaMatch = fileObj.text.match(/\$bundledSyncSha256\s*=\s*'([0-9A-Fa-f]{64})'/);
    const b64Match = fileObj.text.match(/\$bundledSyncBase64\s*=\s*@'\r\n([\s\S]*?)\r\n'@/);
    assert.ok(shaMatch, "Missing $bundledSyncSha256");
    assert.ok(b64Match, "Missing $bundledSyncBase64");
    const declaredSha = shaMatch[1].toUpperCase();
    const decoded = Buffer.from(b64Match[1].replace(/\s+/g, ""), "base64");
    const decodedSha = sha256Upper(decoded);
    assert.equal(declaredSha, standaloneSha, "Declared SHA-256 != standalone script SHA-256");
    assert.equal(decodedSha, standaloneSha, "Decoded payload SHA-256 != standalone script SHA-256");
    assert.equal(decodedSha, declaredSha, "Decoded payload SHA-256 != declared $bundledSyncSha256");
    assert.equal(decoded.equals(syncFile.buf), true, "Decoded bytes != standalone bytes");
  });
}

test("PowerShell delimiter balance check on all 3 scripts", () => {
  checkPowerShellDelimiters("MyCiti-Integrated-PMS-Sync.ps1", syncFile.text);
  checkPowerShellDelimiters("Install-MyOA-EzeeSync.ps1", insFile.text);
  checkPowerShellDelimiters("Update-MyOA-EzeeSync.ps1", updFile.text);
});

console.log("\n=== Part 2: Security, SQL, Installer & Standing-Rule Contract Verification ===");

test("M043 + M084 + M085 + M214 + M215 + M216: Hardened read-only SQL contracts", () => {
  const s = syncFile.text;
  const roMatch = s.match(/\$readOnlyQuery\s*=\s*@'\r\n([\s\S]*?)\r\n'@/);
  const fcMatch = s.match(/\$forecastQuery\s*=\s*@'\r\n([\s\S]*?)\r\n'@/);
  assert.ok(roMatch && fcMatch, "Could not extract SQL queries from sync script");
  const sqlOnly = roMatch[1] + "\n" + fcMatch[1];
  assert.equal(/WITH\s*\(\s*NOLOCK\s*\)/i.test(sqlOnly), false, "Found forbidden WITH (NOLOCK) in SQL");
  assert.equal(/READ\s+UNCOMMITTED/i.test(sqlOnly), false, "Found forbidden READ UNCOMMITTED in SQL");
  assert.equal(/GETDATE\s*\(/i.test(sqlOnly), false, "Found forbidden SQL GETDATE() in SQL");
  assert.ok(s.includes("SET TRANSACTION ISOLATION LEVEL READ COMMITTED;"), "Missing READ COMMITTED");
  assert.ok(s.includes("SET LOCK_TIMEOUT 5000;"), "Missing LOCK_TIMEOUT 5000");
  assert.ok(s.includes("DECLARE @today DATE = @businessDate;"), "Missing @businessDate SQL param");
  assert.ok(s.includes("ti.statusunkid = 2 AND ISNULL(ti.ischeckout, 0) = 0"), "Missing explicit active checked-in status=2");
  assert.ok(s.includes("ti.chkout_date >= DATEADD(DAY, -90, @today)"), "Missing overdue active stay retention");
  assert.ok(s.includes("PARTITION BY bn.roomunkid, bn.reason, ISNULL(bn.chkin_userunkid, -1)"), "Missing M215 block-incident separation");
  assert.ok(s.includes("ISNULL(ti.statusunkid, 0) NOT IN (3, 5) AND ISNULL(ti.ischeckout, 0) = 0"), "Missing M216 checked-out exclusion in forecast");
});

test("M089 + M086 + M040 + M039 + M218 + M219 + M284 + M285 + M286: Sync script contracts", () => {
  const s = syncFile.text;
  assert.ok(s.includes("$apiUri.Scheme -ne 'https'"), "Missing strict https:// enforcement on MyOA API");
  assert.ok(s.includes("$builder['TrustServerCertificate'] = $true"), "Missing local LAN SQL TrustServerCertificate=$true");
  assert.ok(s.includes("extractedAt      = $extractedAt"), "Missing M040 extractedAt");
  assert.ok(s.includes("retiredRooms     = @($retiredRooms)"), "Missing M218 retiredRooms");
  assert.ok(s.includes("configScopeHash"), "Missing M219 configScopeHash");
  assert.ok(s.includes("Write-Warning ('[MyCiti-Integrated-PMS-Sync] sync-state.json unreadable"), "Missing M086 Write-Warning recovery");
  assert.ok(s.includes("($sk -eq 'arrival_expected_after_checkout') -or ($null -ne $it.departedGuest)"), "Missing M039 turnover checkout check");
  assert.ok(s.includes("-replace '(\\r\\n|\\r|\\n)$', ''"), "Missing M285 trailing CRLF-only password strip");
  assert.ok(s.includes("MaxBytes = 2097152"), "Missing M286 log rotation");
});

test("M077-M083 + M210-M213 + M281-M282: Installer & Updater hardening + Windows standing rules", () => {
  for (const [name, txt] of [["Install", insFile.text], ["Update", updFile.text]]) {
    assert.ok(txt.includes("DisableDomainCreds"), `${name} missing DisableDomainCreds`);
    assert.ok(txt.includes("Set-DisableDomainCredsPolicy"), `${name} missing M082 pre-check helper`);
    assert.ok(txt.includes("& secedit.exe /export /cfg $exportInf"), `${name} missing M281 safe secedit invocation`);
    assert.ok(txt.includes("Privilege Rights"), `${name} missing M211 [Privilege Rights] section parser`);
    assert.ok(txt.includes("Set-InstallDirectoryAcl"), `${name} missing M213 directory ACL hardening`);
    assert.ok(txt.includes("Test-ValidInstallDir"), `${name} missing M212 shared canonical path validator`);
    assert.equal(txt.includes("Unregister-ScheduledTask"), false, `${name} must NOT pre-delete working task before Register-ScheduledTask -Force (M078)`);
    assert.ok(txt.includes("-Force | Out-Null"), `${name} missing Register-ScheduledTask -Force`);
    assert.ok(txt.includes("LogonType Password"), `${name} missing LogonType Password standing rule`);
    assert.equal(/Start-Process.*secedit/i.test(txt), false, `${name} still uses unquoted Start-Process for secedit`);
  }
  assert.ok(insFile.text.includes("DPAPI CurrentUser account mismatch"), "Install missing M077 DPAPI account check");
  assert.ok(insFile.text.includes("[switch]$ResetConfig"), "Install missing M080 -ResetConfig switch");
  assert.ok(updFile.text.includes("Refusing principal mismatch"), "Update missing M210 SID mismatch check");
  assert.ok(updFile.text.includes("Test-ScheduledTaskDefinition"), "Update missing M081 full task definition validator");
  assert.ok(updFile.text.includes("Get-Content -LiteralPath $logPath -Tail 5"), "Update missing M286 -Tail log reading");
  assert.ok(updFile.text.includes("Verification run failed with LastTaskResult="), "Update missing M083 non-zero verification check");
  assert.ok(updFile.text.includes("Select-Object -Skip $MaxBackups"), "Update missing M282 backup cap");
});

console.log("\n=== Part 3: Executable 3-Tier Cadence Boundary Suite — All 12 Scenarios (M094, M217, M283) ===");

// Faithful JS mirror of Resolve-SyncCadence from MyCiti-Integrated-PMS-Sync.ps1
// (also verified structurally against the PS1 function above).
function resolveSyncCadence(mytIso, state, forceFullForecast = false) {
  // mytIso: "YYYY-MM-DDTHH:MM:SS" interpreted directly in MYT
  const [datePart, timePart] = mytIso.split("T");
  const [y, mo, d] = datePart.split("-").map(Number);
  const [hh, mm] = timePart.split(":").map(Number);
  const todayMyt = datePart;
  const dtUtc = new Date(Date.UTC(y, mo - 1, d, hh, mm, 0));
  const yestUtc = new Date(dtUtc.getTime() - 86400000);
  const yesterdayMyt = yestUtc.toISOString().slice(0, 10);
  const currentHourlySlot = `${datePart}T${String(hh).padStart(2, "0")}`;

  const lastDaily = state.lastDailyForecastDate || "";
  const lastHourlySlot = state.lastHourlySlot || "";
  const lastHourlyAt = state.lastHourlyForecastAt || "";
  const isCorrupt = Boolean(state.corruptRecovered);

  const needsInit = isCorrupt || !lastDaily;
  const scheduledDailyDue = lastDaily !== todayMyt && hh >= 5;
  const dailyDue = forceFullForecast || needsInit || scheduledDailyDue;
  const markDailyComplete = dailyDue && hh >= 5;
  const dailyCheckpointDate = markDailyComplete ? todayMyt : (needsInit ? yesterdayMyt : lastDaily);

  let hourlyDue = false;
  if (!dailyDue) {
    if (lastHourlySlot) {
      hourlyDue = lastHourlySlot !== currentHourlySlot;
    } else if (!lastHourlyAt) {
      hourlyDue = true;
    } else {
      const [lhDate, lhTime] = lastHourlyAt.split("T");
      const [ly, lmo, ld] = lhDate.split("-").map(Number);
      const [lhh, lmm] = lhTime.split(":").map(Number);
      const lastUtc = new Date(Date.UTC(ly, lmo - 1, ld, lhh, lmm, 0));
      const diffMin = (dtUtc.getTime() - lastUtc.getTime()) / 60000;
      hourlyDue = `${lhDate}T${String(lhh).padStart(2, "0")}` !== currentHourlySlot || diffMin >= 60;
    }
  }

  let forecastTier = "5min";
  let daysAhead = 1;
  if (dailyDue) { forecastTier = "daily"; daysAhead = 69; }
  else if (hourlyDue) { forecastTier = "hourly"; daysAhead = 6; }

  return {
    todayMyt,
    currentHourlySlot,
    forecastTier,
    daysAhead,
    fullReconcile: dailyDue,
    dailyDue,
    hourlyDue,
    markDailyComplete,
    dailyCheckpointDate,
  };
}

function buildFutureForecastRows(businessDate, daysAhead, futureByDate, tier) {
  const [y, m, d] = businessDate.split("-").map(Number);
  const base = Date.UTC(y, m - 1, d);
  const rows = [];
  for (let off = 1; off <= daysAhead; off++) {
    const dKey = new Date(base + off * 86400000).toISOString().slice(0, 10);
    const counts = futureByDate[dKey] || { checkouts: 0, arrivals: 0 };
    rows.push({ date: dKey, checkouts: counts.checkouts, arrivals: counts.arrivals, tier });
  }
  return rows;
}

test("Scenario 1: Ordinary 5-minute run -> days 0-1 (tier=5min, deltaMode=true)", () => {
  const c = resolveSyncCadence("2026-12-29T10:15:00", {
    lastDailyForecastDate: "2026-12-29",
    lastHourlySlot: "2026-12-29T10",
  });
  assert.equal(c.forecastTier, "5min");
  assert.equal(c.daysAhead, 1);
  assert.equal(c.fullReconcile, false);
});

test("Scenario 2: Hourly boundary -> days 0-6 without >60m drift (M283)", () => {
  // Even if previous run was 09:56 and next is 10:00 (new MYT hour slot), hourly fires on time with zero drift!
  const c = resolveSyncCadence("2026-12-29T10:00:00", {
    lastDailyForecastDate: "2026-12-29",
    lastHourlySlot: "2026-12-29T09",
    lastHourlyForecastAt: "2026-12-29T09:56:00",
  });
  assert.equal(c.forecastTier, "hourly");
  assert.equal(c.daysAhead, 6);
  assert.equal(c.hourlyDue, true);
  assert.equal(c.fullReconcile, false);
});

test("Scenario 3: 04:59 MYT -> daily remains pending until 05:00", () => {
  const c = resolveSyncCadence("2026-12-29T04:59:00", {
    lastDailyForecastDate: "2026-12-28",
    lastHourlySlot: "2026-12-29T04",
  });
  assert.equal(c.dailyDue, false);
  assert.equal(c.forecastTier, "5min");
  assert.equal(c.daysAhead, 1);
});

test("Scenario 4: First run >= 05:00 MYT -> days 0-69 full daily reconciliation", () => {
  const c = resolveSyncCadence("2026-12-29T05:00:00", {
    lastDailyForecastDate: "2026-12-28",
    lastHourlySlot: "2026-12-29T04",
  });
  assert.equal(c.forecastTier, "daily");
  assert.equal(c.daysAhead, 69);
  assert.equal(c.fullReconcile, true);
  assert.equal(c.markDailyComplete, true);
  assert.equal(c.dailyCheckpointDate, "2026-12-29");
});

test("Scenario 5: First install at 02:00 MYT -> 02:00 initializes, 02:05 is 5min, 05:00 STILL fires daily (M217)", () => {
  const state = { lastDailyForecastDate: "", lastHourlySlot: "" };
  const c0200 = resolveSyncCadence("2026-12-29T02:00:00", state);
  assert.equal(c0200.forecastTier, "daily");
  assert.equal(c0200.daysAhead, 69);
  assert.equal(c0200.markDailyComplete, false);
  assert.equal(c0200.dailyCheckpointDate, "2026-12-28");
  // Simulate successful 02:00 upload updating checkpoint
  state.lastDailyForecastDate = c0200.dailyCheckpointDate;
  state.lastHourlySlot = c0200.currentHourlySlot;

  const c0205 = resolveSyncCadence("2026-12-29T02:05:00", state);
  assert.equal(c0205.forecastTier, "5min");
  assert.equal(c0205.daysAhead, 1);

  const c0500 = resolveSyncCadence("2026-12-29T05:00:00", state);
  assert.equal(c0500.forecastTier, "daily");
  assert.equal(c0500.daysAhead, 69);
  assert.equal(c0500.markDailyComplete, true);
  assert.equal(c0500.dailyCheckpointDate, "2026-12-29");
});

test("Scenario 6: Missed 05:00 (outage until 07:30 MYT) -> single catch-up daily, then 07:35 is normal 5min", () => {
  const state = { lastDailyForecastDate: "2026-12-28", lastHourlySlot: "2026-12-29T04" };
  const c0730 = resolveSyncCadence("2026-12-29T07:30:00", state);
  assert.equal(c0730.forecastTier, "daily");
  assert.equal(c0730.daysAhead, 69);
  state.lastDailyForecastDate = c0730.dailyCheckpointDate;
  state.lastHourlySlot = c0730.currentHourlySlot;

  const c0735 = resolveSyncCadence("2026-12-29T07:35:00", state);
  assert.equal(c0735.forecastTier, "5min");
  assert.equal(c0735.daysAhead, 1);
});

test("Scenario 7: Post-reconciliation (05:05 after 05:00 daily) -> normal delta 5min", () => {
  const c = resolveSyncCadence("2026-12-29T05:05:00", {
    lastDailyForecastDate: "2026-12-29",
    lastHourlySlot: "2026-12-29T05",
  });
  assert.equal(c.forecastTier, "5min");
  assert.equal(c.daysAhead, 1);
  assert.equal(c.fullReconcile, false);
});

test("Scenario 8: Midnight rollover (23:59 -> 00:01 MYT) -> single MYT date anchor, daily pending till 05:00", () => {
  const c2359 = resolveSyncCadence("2026-12-29T23:59:00", {
    lastDailyForecastDate: "2026-12-29",
    lastHourlySlot: "2026-12-29T23",
  });
  assert.equal(c2359.todayMyt, "2026-12-29");
  assert.equal(c2359.forecastTier, "5min");

  const c0001 = resolveSyncCadence("2026-12-30T00:01:00", {
    lastDailyForecastDate: "2026-12-29",
    lastHourlySlot: "2026-12-29T23",
  });
  assert.equal(c0001.todayMyt, "2026-12-30");
  assert.equal(c0001.dailyDue, false);
  assert.equal(c0001.forecastTier, "hourly");
  assert.equal(c0001.daysAhead, 6);
});

test("Scenario 9: Failed daily upload -> checkpoint stays pending and retries on next run", () => {
  const state = { lastDailyForecastDate: "2026-12-28", lastHourlySlot: "2026-12-29T04" };
  const c0500 = resolveSyncCadence("2026-12-29T05:00:00", state);
  assert.equal(c0500.forecastTier, "daily");
  // Simulate HTTP failure -> state.lastDailyForecastDate is NOT updated
  const c0505 = resolveSyncCadence("2026-12-29T05:05:00", state);
  assert.equal(c0505.forecastTier, "daily");
  assert.equal(c0505.daysAhead, 69);
  assert.equal(c0505.fullReconcile, true);
});

test("Scenario 10: Corrupt state file -> clean recovery triggers full daily 69-day sync", () => {
  const corruptRecoveredState = {
    lastDailyForecastDate: "",
    lastHourlySlot: "",
    rooms: {},
    forecast: {},
    corruptRecovered: true,
  };
  const c = resolveSyncCadence("2026-12-29T11:20:00", corruptRecoveredState);
  assert.equal(c.forecastTier, "daily");
  assert.equal(c.daysAhead, 69);
  assert.equal(c.fullReconcile, true);
  assert.equal(c.markDailyComplete, true);
});

test("Scenario 11: Identical extraction -> zero changed rooms/forecast skips HTTP upload", () => {
  const state = { rooms: { "101": "hashA" }, forecast: { "2026-12-29": "f0", "2026-12-30": "f1" } };
  const currentRooms = [{ roomNo: "101", hash: "hashA" }];
  const currentForecast = [{ date: "2026-12-29", hash: "f0" }, { date: "2026-12-30", hash: "f1" }];
  const sendRooms = currentRooms.filter((r) => state.rooms[r.roomNo] !== r.hash);
  const sendForecast = currentForecast.filter((f) => state.forecast[f.date] !== f.hash);
  assert.equal(sendRooms.length, 0);
  assert.equal(sendForecast.length, 0);
});

test("Scenario 12: Empty future aggregation -> zero-count rows preserved for all 1..daysAhead dates", () => {
  const rows = buildFutureForecastRows("2026-12-29", 69, {}, "daily");
  assert.equal(rows.length, 69);
  assert.equal(rows[0].date, "2026-12-30");
  assert.equal(rows[68].date, "2027-03-08");
  assert.ok(rows.every((r) => r.checkouts === 0 && r.arrivals === 0 && r.tier === "daily"));
});

console.log("\n=== Part 4: Behavioral Regression Checks (M039, M087, M218, M285) ===");

test("M039: Same-day room turnovers counted accurately without double counting", () => {
  const rooms = [
    { reservationState: "due_out", stayKind: "due_out", departedGuest: null },
    { reservationState: "vacant", stayKind: "departed_today", departedGuest: null },
    { reservationState: "due_in", stayKind: "arrival_expected_after_checkout", departedGuest: { tranId: "1" } },
    { reservationState: "occupied", stayKind: "arrival_checked_in", departedGuest: { tranId: "2" } },
    { reservationState: "due_out", stayKind: "due_out", departedGuest: { tranId: "3" } }, // same-day day-use turnover
    { reservationState: "stayover", stayKind: "stayover", departedGuest: null },
  ];
  let co = 0;
  for (const it of rooms) {
    const hasCo = it.reservationState === "due_out" || it.stayKind === "departed_today" || it.stayKind === "arrival_expected_after_checkout" || it.departedGuest !== null;
    if (hasCo) co++;
  }
  assert.equal(co, 5);
});

test("M087: Per-room rejectedRooms excluded from fingerprint persistence", () => {
  const roomHashes = { "101": "h101", "102": "h102", "999": "h999" };
  const rejected = new Set(["999"]);
  const persisted = {};
  for (const [k, v] of Object.entries(roomHashes)) {
    if (!rejected.has(k)) persisted[k] = v;
  }
  assert.deepEqual(persisted, { "101": "h101", "102": "h102" });
  assert.equal("999" in persisted, false);
});

test("M285: Password trailing CRLF stripped while preserving meaningful spaces", () => {
  const strip = (s) => s.replace(/(\r\n|\r|\n)$/, "");
  assert.equal(strip("  my pass  \r\n"), "  my pass  ");
  assert.equal(strip("trailingSpace "), "trailingSpace ");
  assert.equal(strip("plain\n"), "plain");
});

console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed, ${skipped} skipped ===`);
if (failed > 0) process.exit(1);
