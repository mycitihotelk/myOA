#!/usr/bin/env node
// Deterministic Windows deploy packager & verifier for MyOA eZee PMS Sync (M004, M093)
// 1. Ensures UTF-8 BOM + CRLF on MyCiti-Integrated-PMS-Sync.ps1 and Authenticode-signs it via /workspace/myciti-signing/sign.sh.
// 2. Computes exact SHA-256 digest and Base64 payload of the signed sync script.
// 3. Embeds that exact SHA-256 + Base64 payload into BOTH Install-MyOA-EzeeSync.ps1 and Update-MyOA-EzeeSync.ps1.
// 4. Ensures UTF-8 BOM + CRLF and Authenticode-signs both installers via /workspace/myciti-signing/sign.sh.
// 5. Independently verifies all 3 Authenticode signatures (osslsigncode verify -> Signature verification: ok)
//    + decodes and asserts exact byte-for-byte & SHA-256 match against both standalone script and $bundledSyncSha256.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";

const DEPLOY_DIR = "/workspace/myoa/windows-deploy";
const SIGN_SH = "/workspace/myciti-signing/sign.sh";
const ROOT_PEM = "/workspace/myciti-signing/public/MyCiti-Hotel-Code-Signing-Root.pem";
const TSA_CA = "/etc/ssl/certs/ca-certificates.crt";
const SYNC_PS1 = path.join(DEPLOY_DIR, "MyCiti-Integrated-PMS-Sync.ps1");
const INSTALL_PS1 = path.join(DEPLOY_DIR, "Install-MyOA-EzeeSync.ps1");
const UPDATE_PS1 = path.join(DEPLOY_DIR, "Update-MyOA-EzeeSync.ps1");

function stripSigAndNormalizeBomCrlf(filePath) {
  let raw = fs.readFileSync(filePath, "utf8");
  if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
  const sigIdx = raw.indexOf("# SIG # Begin signature block");
  if (sigIdx !== -1) {
    raw = raw.slice(0, sigIdx).replace(/(\r?\n)+$/, "") + "\n";
  }
  const crlf = raw.replace(/\r?\n/g, "\r\n");
  const bom = Buffer.from([0xEF, 0xBB, 0xBF]);
  fs.writeFileSync(filePath, Buffer.concat([bom, Buffer.from(crlf, "utf8")]));
  return crlf;
}

function wrapBase64(b64, width = 76) {
  const lines = [];
  for (let i = 0; i < b64.length; i += width) {
    lines.push(b64.slice(i, i + width));
  }
  return lines.join("\r\n");
}

function sha256Upper(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex").toUpperCase();
}

function verifySignature(filePath) {
  const out = execFileSync(
    "osslsigncode",
    ["verify", "-CAfile", ROOT_PEM, "-TSA-CAfile", TSA_CA, "-in", filePath],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  );
  if (!out.includes("Signature verification: ok") || !out.includes("Succeeded")) {
    throw new Error(`Signature verification did not report ok for ${filePath}:\n${out}`);
  }
  const tsLine = out.split("\n").find((l) => l.includes("Timestamp Server Signature verification:")) || "";
  console.log(`[VERIFY OK] ${path.basename(filePath)} -> Signature verification: ok (${tsLine.trim()})`);
  return out;
}

function runSign(filePath) {
  // Invoke /workspace/myciti-signing/sign.sh; note sign.sh's internal pipefail+grep -q can exit 1 even after
  // signing succeeds, so we immediately enforce independent osslsigncode verification right after.
  const r = spawnSync(SIGN_SH, [filePath], { encoding: "utf8" });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (!r.stdout.includes("signed with timestamp")) {
    throw new Error(`sign.sh did not sign ${filePath} with timestamp (rc=${r.status})`);
  }
  verifySignature(filePath);
}

function assertHotelIpContract(syncPath, installPath, updatePath) {
  const read = (p) => fs.readFileSync(p, "utf8").replace(/\$bundledSyncBase64\s*=\s*@'[\s\S]*?'@/, "");
  const sync = read(syncPath);
  for (const needle of ["/api/sync/hotel-ip", "'X-Sync-Key' = $Token", "hotel-ip-state.json", "$sinceFull -lt 270"]) {
    if (!sync.includes(needle)) throw new Error(`Sync script missing Hotel IP contract: ${needle}`);
  }
  for (const p of [installPath, updatePath]) {
    const t = read(p);
    if (!t.includes("$ipTrigger = New-ScheduledTaskTrigger") || !t.includes("-RepetitionInterval (New-TimeSpan -Minutes 1)") || !t.includes("-RepetitionInterval (New-TimeSpan -Minutes 5)")) {
      throw new Error(`${path.basename(p)} missing 1-minute Hotel IP / 5-minute PMS trigger configuration`);
    }
  }
  if (!read(updatePath).includes("force-full-sync.flag")) throw new Error("Updater must force a full PMS sync for verification");
}

function embedPayload(installerPath, expectedSha256, wrappedB64) {
  let text = stripSigAndNormalizeBomCrlf(installerPath);
  const shaRe = /\$bundledSyncSha256\s*=\s*'[^']*'/;
  const b64Re = /\$bundledSyncBase64\s*=\s*@'\r?\n[\s\S]*?\r?\n'@/;
  if (!shaRe.test(text)) throw new Error(`Missing $bundledSyncSha256 in ${installerPath}`);
  if (!b64Re.test(text)) throw new Error(`Missing $bundledSyncBase64 here-string in ${installerPath}`);
  text = text.replace(shaRe, `\$bundledSyncSha256 = '${expectedSha256}'`);
  text = text.replace(b64Re, `\$bundledSyncBase64 = @'\r\n${wrappedB64}\r\n'@`);
  const bom = Buffer.from([0xEF, 0xBB, 0xBF]);
  fs.writeFileSync(installerPath, Buffer.concat([bom, Buffer.from(text, "utf8")]));
}

function verifyEmbedded(installerPath, syncBytes, syncSha) {
  const rawBuf = fs.readFileSync(installerPath);
  if (!(rawBuf[0] === 0xEF && rawBuf[1] === 0xBB && rawBuf[2] === 0xBF)) {
    throw new Error(`Missing UTF-8 BOM in ${installerPath}`);
  }
  const text = rawBuf.slice(3).toString("utf8");
  const shaMatch = text.match(/\$bundledSyncSha256\s*=\s*'([0-9A-Fa-f]{64})'/);
  const b64Match = text.match(/\$bundledSyncBase64\s*=\s*@'\r?\n([\s\S]*?)\r?\n'@/);
  if (!shaMatch) throw new Error(`Could not parse $bundledSyncSha256 from ${installerPath}`);
  if (!b64Match) throw new Error(`Could not parse $bundledSyncBase64 from ${installerPath}`);
  const declaredSha = shaMatch[1].toUpperCase();
  const decoded = Buffer.from(b64Match[1].replace(/\s+/g, ""), "base64");
  const decodedSha = sha256Upper(decoded);
  if (declaredSha !== syncSha) throw new Error(`Declared SHA mismatch in ${installerPath}: ${declaredSha} !== ${syncSha}`);
  if (decodedSha !== syncSha) throw new Error(`Decoded SHA mismatch in ${installerPath}: ${decodedSha} !== ${syncSha}`);
  if (!decoded.equals(syncBytes)) throw new Error(`Byte-for-byte mismatch in ${installerPath}`);
  return { declaredSha, decodedSha, bytes: decoded.length };
}

assertHotelIpContract(SYNC_PS1, INSTALL_PS1, UPDATE_PS1);

console.log("=== [1/4] Normalizing & signing MyCiti-Integrated-PMS-Sync.ps1 ===");
stripSigAndNormalizeBomCrlf(SYNC_PS1);
runSign(SYNC_PS1);

const signedSyncBytes = fs.readFileSync(SYNC_PS1);
const syncSha = sha256Upper(signedSyncBytes);
const wrappedB64 = wrapBase64(signedSyncBytes.toString("base64"));
console.log(`Signed sync script: ${signedSyncBytes.length} bytes, SHA-256=${syncSha}`);

console.log("=== [2/4] Embedding signed sync script & SHA-256 into Install + Update ===");
embedPayload(INSTALL_PS1, syncSha, wrappedB64);
embedPayload(UPDATE_PS1, syncSha, wrappedB64);

console.log("=== [3/4] Signing Install-MyOA-EzeeSync.ps1 and Update-MyOA-EzeeSync.ps1 ===");
runSign(INSTALL_PS1);
runSign(UPDATE_PS1);

console.log("=== [4/4] Independent final verification of all 3 signatures + embedded payloads ===");
verifySignature(SYNC_PS1);
verifySignature(INSTALL_PS1);
verifySignature(UPDATE_PS1);

const insCheck = verifyEmbedded(INSTALL_PS1, signedSyncBytes, syncSha);
const updCheck = verifyEmbedded(UPDATE_PS1, signedSyncBytes, syncSha);
console.log("Install payload verified:", insCheck);
console.log("Update payload verified: ", updCheck);
console.log("ALL PACKAGING & SIGNATURE CHECKS PASSED.");
