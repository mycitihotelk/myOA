#!/usr/bin/env node
/**
 * One-time Superuser Bootstrap for live myoa-db (ONLY when users table is empty).
 * Generates a single-use 7-day invite link so Harvinder sets his own password directly
 * on https://myoa-server.mycitihotelkl.workers.dev/invite/<token> — zero passwords handled here.
 */
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
function getArg(flag, fallback = "") {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}
const printToken = args.includes("--print-token");

const name = getArg("--name");
const mobileRaw = getArg("--mobile");
const email = getArg("--email");
const baseUrl = getArg("--url", "https://myoa-server.mycitihotelkl.workers.dev").replace(/\/+$/, "");

if (!name || !mobileRaw) {
  console.error("Usage: node bootstrap-superuser.mjs --name \"Full Name\" --mobile \"+6012XXXXXXX\" [--email \"owner@mycitihotel.com\"] [--print-token]");
  process.exit(1);
}

// M107: Match normalizeMobile() in src/db.ts exactly (digits-only, leading 0 -> 60)
const digits = mobileRaw.replace(/[^0-9]/g, "");
const mobile = digits.startsWith("0") ? `60${digits.slice(1)}` : digits;
if (mobile.length < 9 || mobile.length > 15) {
  console.error("Invalid mobile number.");
  process.exit(1);
}

function runD1(sql) {
  const out = execFileSync(
    "npx",
    ["--no-install", "wrangler", "d1", "execute", "myoa-db", "--remote", "--command", sql, "--json"],
    { cwd: "/workspace/myoa/server", env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: "02761a731c5b2f676320dd06c6b4296c" }, encoding: "utf8" },
  );
  return JSON.parse(out);
}

const uid = "u_" + crypto.randomBytes(8).toString("hex");
const inviteId = "inv_" + crypto.randomBytes(8).toString("hex");
const rawToken = crypto.randomBytes(24).toString("base64url");
const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
const nowIso = new Date().toISOString();
const expiresIso = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();

const esc = (s) => "'" + String(s).replace(/'/g, "''") + "'";
// M243: Atomic empty-DB guard inside the INSERT itself
const sql = `
INSERT INTO users (uid, staff_code, name, mobile, email, role, department, roles_json, can_act_as_hm, active, pending, account_ready, must_change_password, anywhere, created_at, updated_at)
SELECT ${esc(uid)}, NULL, ${esc(name)}, ${esc(mobile)}, ${email ? esc(email) : "NULL"}, 'superuser', '', '["superuser"]', 1, 1, 1, 0, 0, 1, ${esc(nowIso)}, ${esc(nowIso)}
WHERE NOT EXISTS (SELECT 1 FROM users);
INSERT INTO invites (id, uid, token_hash, mobile, invited_by, status, expires_at, created_at, updated_at)
SELECT ${esc(inviteId)}, ${esc(uid)}, ${esc(tokenHash)}, ${esc(mobile)}, ${esc(uid)}, 'pending', ${esc(expiresIso)}, ${esc(nowIso)}, ${esc(nowIso)}
WHERE EXISTS (SELECT 1 FROM users WHERE uid = ${esc(uid)});
`.trim();

runD1(sql);
const verify = runD1(`SELECT uid FROM users WHERE uid = ${esc(uid)};`);
if (!verify?.[0]?.results?.length) {
  console.error("Refusing to bootstrap: users table is not empty.");
  process.exit(1);
}
console.log("Superuser bootstrap invite created cleanly (valid 7 days).");
console.log("UID:", uid);
console.log("Mobile:", mobile);
// M108: Avoid leaking raw invite tokens into operational logs unless explicitly requested
if (printToken) {
  console.log("Invite URL:", `${baseUrl}/invite/${rawToken}`);
} else {
  console.log("Invite URL redacted from logs. Re-run with --print-token only in an interactive private terminal.");
}
