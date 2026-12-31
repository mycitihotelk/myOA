import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");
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

const bundleDir = path.join(root, "tests", ".staff-invite-pwa");
fs.rmSync(bundleDir, { recursive: true, force: true });
fs.mkdirSync(bundleDir, { recursive: true });
const waBundle = path.join(bundleDir, "whatsapp.mjs");
const pwaBundle = path.join(bundleDir, "pwa.mjs");
await esbuild.build({ entryPoints: [path.join(root, "web", "src", "whatsappInvite.ts")], bundle: true, format: "esm", outfile: waBundle, logLevel: "error" });
await esbuild.build({ entryPoints: [path.join(root, "web", "src", "pwaInstall.ts")], bundle: true, format: "esm", outfile: pwaBundle, logLevel: "error" });
const wa = await import(waBundle + "?t=" + Date.now());
const pwa = await import(pwaBundle + "?t=" + Date.now());

await runTest("WhatsApp phone normalization matches Malaysian examples", async () => {
  assert.equal(wa.normalizeWhatsAppPhone("019-123 4567"), "60191234567");
  assert.equal(wa.normalizeWhatsAppPhone("+60 12-345 6789"), "60123456789");
  assert.equal(wa.normalizeWhatsAppPhone("60191234567"), "60191234567");
});

await runTest("wa.me invite URL encodes the one-time setup link", async () => {
  const setup = wa.staffSetupUrl("https://ops.myciti.example", "invite", "tok en");
  assert.equal(setup, "https://ops.myciti.example/?invite=tok%20en");
  const reset = wa.staffSetupUrl("https://ops.myciti.example/", "reset", "reset-token");
  assert.equal(reset, "https://ops.myciti.example/?reset=reset-token");
  const message = wa.buildStaffInviteMessage("Ayu", setup, "Tap the link to set your password and install MyOA on your phone.");
  assert.match(message, /Hi Ayu/);
  assert.match(message, /invite=tok%20en/);
  const waUrl = wa.buildWhatsAppInviteUrl("019-123 4567", message);
  assert.equal(waUrl.startsWith("https://wa.me/60191234567?text="), true);
  assert.equal(decodeURIComponent(waUrl.split("text=")[1]).includes(setup), true);
});

await runTest("install banner stays hidden in standalone or after dismiss", async () => {
  assert.equal(pwa.shouldShowInstallBanner({ standalone: true, dismissed: false, fromInviteOrReset: true, afterPasswordSetup: true }), false);
  assert.equal(pwa.shouldShowInstallBanner({ standalone: false, dismissed: true, fromInviteOrReset: true, afterPasswordSetup: false }), false);
  assert.equal(pwa.shouldShowInstallBanner({ standalone: false, dismissed: false, fromInviteOrReset: true, afterPasswordSetup: false }), true);
  assert.equal(pwa.shouldShowInstallBanner({ standalone: false, dismissed: false, fromInviteOrReset: false, afterPasswordSetup: true }), true);
  assert.equal(pwa.shouldShowInstallBanner({ standalone: false, dismissed: false, fromInviteOrReset: false, afterPasswordSetup: false }), false);
  assert.equal(pwa.isStandaloneDisplay({ matchMedia: () => ({ matches: true }), navigator: {} }), true);
  assert.equal(pwa.isIosInstallTarget({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", platform: "iPhone", maxTouchPoints: 5 }), true);
});

await runTest("built PWA manifest is installable and named MyOA", async () => {
  const built = spawnSync("npm", ["run", "build"], { cwd: path.join(root, "web"), encoding: "utf8" });
  if (built.status !== 0) {
    console.error("staff-invite-pwa web build failed", built.stdout, built.stderr);
    throw new Error("web build failed");
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "web", "dist", "manifest.webmanifest"), "utf8"));
  assert.equal(manifest.name, "MyCiti Operations App (MyOA)");
  assert.equal(manifest.short_name, "MyOA");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/");
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  for (const icon of manifest.icons) {
    assert.equal(icon.type, "image/png");
    const file = path.join(root, "web", "dist", path.basename(icon.src));
    assert.equal(fs.existsSync(file), true);
  }
  const sw = fs.readFileSync(path.join(root, "web", "dist", "sw.js"), "utf8");
  assert.match(sw, /\/api\//);
  assert.equal(sw.includes("url.pathname.startsWith(\"/api/\")"), true);
  const html = fs.readFileSync(path.join(root, "web", "dist", "index.html"), "utf8");
  assert.match(html, /manifest\.webmanifest/);
});

fs.rmSync(bundleDir, { recursive: true, force: true });
const failed = results.filter((r) => !r.pass);
console.log("staff-invite-pwa: " + (results.length - failed.length) + " passed, " + failed.length + " failed");
process.exit(failed.length ? 1 : 0);
