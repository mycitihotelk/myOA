import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const resultsDir = fs.mkdtempSync(path.join(os.tmpdir(), "myoa-test-all-"));
const suites = [];

function ensureInstall(dir) {
  const pkg = path.join(root, dir, "package.json");
  const modules = path.join(root, dir, "node_modules");
  if (!fs.existsSync(pkg)) {
    throw new Error("Missing package.json in " + dir);
  }
  if (fs.existsSync(modules)) return;
  console.log("Installing dependencies in " + dir);
  const installed = spawnSync("npm", ["install"], { cwd: path.join(root, dir), stdio: "inherit" });
  if (installed.status !== 0) {
    throw new Error("npm install failed in " + dir);
  }
}

function runSuite(name, command, args, cwd) {
  console.log("\n======== " + name + " ========");
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    env: process.env,
  });
  const ok = result.status === 0;
  suites.push({ name, ok, status: result.status ?? 1 });
  console.log((ok ? "PASS" : "FAIL") + " " + name + (ok ? "" : " (exit " + (result.status ?? 1) + ")"));
  return ok;
}

ensureInstall("server");
ensureInstall("web");
ensureInstall("cron-worker");

runSuite("server typecheck", "npm", ["run", "typecheck"], path.join(root, "server"));
runSuite("web typecheck", "npm", ["run", "typecheck"], path.join(root, "web"));
runSuite("cron-worker typecheck", "npm", ["run", "typecheck"], path.join(root, "cron-worker"));

const serverDir = path.join(root, "server");
runSuite("framework-contract", "node", ["--experimental-strip-types", "tests/framework-contract.test.mjs"], serverDir);
runSuite("skyshot-integration", "node", ["--experimental-strip-types", "tests/skyshot-integration.test.mjs"], serverDir);
runSuite("staff-requests", "node", ["--experimental-strip-types", "tests/staff-requests.test.mjs"], serverDir);
runSuite("user-contact-invite", "node", ["--experimental-strip-types", "tests/user-contact-invite.test.mjs"], serverDir);
runSuite("on-duty", "node", ["--experimental-strip-types", "tests/on-duty.test.mjs"], serverDir);
runSuite("live-pass-regressions", "node", ["--experimental-strip-types", "tests/live-pass-regressions.test.mjs"], serverDir);
runSuite("backend", "node", ["--experimental-strip-types", "tests/myoa-backend.test.mjs"], serverDir);
runSuite("comments", "node", ["--experimental-strip-types", "tests/comments-1-6.test.mjs"], serverDir);
runSuite("top-up duty", "node", ["--experimental-strip-types", "tests/topup-duty.test.mjs"], serverDir);
runSuite("manage-shifts-rbac", "node", ["--experimental-strip-types", "tests/manage-shifts-rbac.test.mjs"], serverDir);
runSuite("staff-shift-manager", "node", ["--experimental-strip-types", "tests/staff-shift-manager.test.mjs"], serverDir);
runSuite("attendance-parity-wave1", "node", ["--experimental-strip-types", "tests/attendance-parity-wave1.test.mjs"], serverDir);
runSuite("attendance-parity-wave2", "node", ["--experimental-strip-types", "tests/attendance-parity-wave2.test.mjs"], serverDir);
runSuite("attendance-parity-wave3", "node", ["--experimental-strip-types", "tests/attendance-parity-wave3.test.mjs"], serverDir);
runSuite("cloudflare-test-rig", "node", ["--experimental-strip-types", "tests/cloudflare-test-rig.test.ts"], serverDir);
runSuite("rig-guided-tester", "node", ["--experimental-strip-types", "tests/rig-guided-tester.test.mjs"], serverDir);
runSuite(
  "audit-independent-api",
  "node",
  ["--experimental-strip-types", "tests/audit-independent-api.test.mjs", root, path.join(resultsDir, "independent-api-results.json")],
  serverDir,
);
runSuite(
  "audit-source-contract",
  "node",
  ["tests/audit-source-contract.test.mjs", root, path.join(resultsDir, "source-contract-results.json")],
  serverDir,
);

const repoRoot = root;
runSuite("end-shift UI", "node", ["tests/end-shift-check-ui.test.mjs"], repoRoot);
runSuite("hide public holidays UI", "node", ["tests/hide-public-holidays-ui.test.mjs"], repoRoot);
runSuite("add new user modal", "node", ["tests/add-new-user-modal.test.mjs"], repoRoot);
runSuite("staff invite pwa", "node", ["tests/staff-invite-pwa.test.mjs"], repoRoot);
runSuite("camera", "node", ["tests/production-photo-capture.test.mjs"], repoRoot);
runSuite("room photos", "node", ["tests/room-photo-persistence.test.mjs"], repoRoot);
runSuite("i18n", "node", ["tests/i18n-completeness.test.mjs"], repoRoot);
runSuite("shift-clock UI and geo", "node", ["--experimental-strip-types", "tests/shift-clock-ui-and-geo.test.mjs"], repoRoot);
runSuite("manage-shifts UI", "node", ["tests/manage-shifts-ui.test.mjs"], repoRoot);
runSuite("staff-shift-manager UI", "node", ["tests/staff-shift-manager-ui.test.mjs"], repoRoot);
runSuite("attendance-parity-wave1 UI", "node", ["tests/attendance-parity-wave1-ui.test.mjs"], repoRoot);
runSuite("attendance-parity-wave2 UI", "node", ["tests/attendance-parity-wave2-ui.test.mjs"], repoRoot);
runSuite("attendance-parity-wave3 UI", "node", ["tests/attendance-parity-wave3-ui.test.mjs"], repoRoot);
runSuite("ot form UI", "node", ["--experimental-strip-types", "tests/ot-form-ui.test.mjs"], repoRoot);
runSuite("standalone floor top-up", "node", ["tests/floor-topup-standalone.test.mjs"], repoRoot);
runSuite("cron-worker", "npm", ["test"], path.join(root, "cron-worker"));
runSuite("test-rig", "npm", ["run", "test-rig:test"], repoRoot);

const failed = suites.filter((suite) => !suite.ok);
console.log("\n======== SUMMARY ========");
for (const suite of suites) {
  console.log((suite.ok ? "PASS" : "FAIL") + " " + suite.name);
}
console.log("TOTAL " + suites.length + " PASS " + (suites.length - failed.length) + " FAIL " + failed.length);
fs.rmSync(resultsDir, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
