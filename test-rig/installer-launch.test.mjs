import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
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

function lanIpv4Addresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === "IPv4" && !item.internal) out.push(item.address);
    }
  }
  return out;
}

function assertNoComments(rel, kind) {
  const text = read(rel);
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (kind === "ps1") {
      assert.equal(line.includes("#"), false, rel + ":" + (i + 1) + " contains a PowerShell comment marker");
    } else if (kind === "bat") {
      assert.equal(/^rem(\s|$)/i.test(trimmed), false, rel + ":" + (i + 1) + " contains a REM comment");
      assert.equal(trimmed.startsWith("::"), false, rel + ":" + (i + 1) + " contains a :: comment");
    } else if (kind === "js") {
      const withoutUrls = line.replace(/https?:\/\/\S+/g, "");
      assert.equal(withoutUrls.includes("//"), false, rel + ":" + (i + 1) + " contains a // comment");
      assert.equal(line.includes("/*"), false, rel + ":" + (i + 1) + " contains a /* comment");
      assert.equal(line.includes("*/"), false, rel + ":" + (i + 1) + " contains a */ comment");
    }
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
    server.on("error", reject);
  });
}

function collectOutput(child) {
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  return {
    text() {
      return stdout + stderr;
    },
  };
}

function waitFor(predicate, timeoutMs, label) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      try {
        if (predicate()) {
          clearInterval(timer);
          resolve();
          return;
        }
      } catch (err) {
        clearInterval(timer);
        reject(err);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error("timed out waiting for " + label));
      }
    }, 100);
  });
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("process did not exit in time"));
    }, timeoutMs);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

await runTest("installer and launcher files exist with required structure and zero comments", async () => {
  const files = [
    "test-rig/install-windows.ps1",
    "test-rig/Install-MyOA-Test-Rig.bat",
    "test-rig/start-test-rig.bat",
    "test-rig/launch.mjs",
  ];
  for (const rel of files) {
    assert.equal(fs.existsSync(path.join(root, rel)), true, rel + " is missing");
  }

  const installer = read("test-rig/install-windows.ps1");
  assert.match(installer, /OpenJS\.NodeJS\.LTS/);
  assert.match(installer, /https:\/\/nodejs\.org\//);
  assert.match(installer, /winget install --id OpenJS\.NodeJS\.LTS -e --accept-package-agreements --accept-source-agreements/);
  assert.match(installer, /WScript\.Shell/);
  assert.match(installer, /GetFolderPath\('Desktop'\)/);
  assert.match(installer, /MyOA Test Rig\.lnk/);
  assert.match(installer, /Launch MyOA Multi-User Mobile Test Rig/);
  assert.match(installer, /shell32\.dll,13/);
  assert.match(installer, /MyOA Test Rig \(Port /);
  assert.match(installer, /npm/);
  assert.match(installer, /run', 'build'/);
  assert.match(installer, /LASTEXITCODE/);

  const installBat = read("test-rig/Install-MyOA-Test-Rig.bat");
  assert.match(installBat, /powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-windows\.ps1"/);
  assert.match(installBat, /pause/);

  const startBat = read("test-rig/start-test-rig.bat");
  assert.match(startBat, /launch\.mjs/);
  assert.match(startBat, /TEST_RIG_PORT/);
  assert.match(startBat, /TEST_RIG_HOST/);

  const launch = read("test-rig/launch.mjs");
  assert.match(launch, /TEST_RIG_NO_OPEN/);
  assert.match(launch, /\/rig-api\/state/);
  assert.match(launch, /LAN URL for other PCs and phones/);

  assertNoComments("test-rig/install-windows.ps1", "ps1");
  assertNoComments("test-rig/Install-MyOA-Test-Rig.bat", "bat");
  assertNoComments("test-rig/start-test-rig.bat", "bat");
  assertNoComments("test-rig/launch.mjs", "js");
});

await runTest("launch.mjs prints the LAN URL and reuses an already running rig", async () => {
  const webDist = path.join(root, "web", "dist", "index.html");
  if (!fs.existsSync(webDist)) {
    throw new Error("web/dist is missing; build the web app before this test");
  }
  const port = await freePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "myoa-launch-"));
  const env = {
    ...process.env,
    TEST_RIG_PORT: String(port),
    TEST_RIG_HOST: "127.0.0.1",
    TEST_RIG_NO_OPEN: "1",
    TEST_RIG_SEED_PASSWORD: "TestRig-Local-Only",
    TEST_RIG_DB_PATH: path.join(tmpDir, "test-rig.sqlite"),
  };

  const first = spawn(process.execPath, [path.join(root, "test-rig", "launch.mjs")], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const firstOut = collectOutput(first);

  try {
    await waitFor(() => firstOut.text().includes("Workbench on this PC: http://localhost:" + port + "/rig"), 60000, "first launch banner");
    const firstText = firstOut.text();
    assert.match(firstText, /TEST_RIG_NO_OPEN=1; skipped opening the browser/);
    const lanIps = lanIpv4Addresses();
    if (lanIps.length === 0) {
      assert.match(firstText, /LAN URL: none found because this PC has no non-internal IPv4 address/);
    } else {
      for (const ip of lanIps) {
        assert.equal(firstText.includes("LAN URL for other PCs and phones: http://" + ip + ":" + port), true, firstText);
        assert.equal(firstText.includes("LAN workbench: http://" + ip + ":" + port + "/rig"), true, firstText);
      }
    }

    const state = await fetch("http://127.0.0.1:" + port + "/rig-api/state");
    assert.equal(state.status, 200, await state.clone().text());

    const second = spawn(process.execPath, [path.join(root, "test-rig", "launch.mjs")], {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const secondOut = collectOutput(second);
    const secondExit = await waitForExit(second, 20000);
    const secondText = secondOut.text();
    assert.equal(secondExit.code, 0, secondText);
    assert.equal(secondText.includes("EADDRINUSE"), false, secondText);
    assert.match(secondText, /already running/);
    assert.match(secondText, new RegExp("Workbench on this PC: http://localhost:" + port + "/rig"));
    if (lanIps.length > 0) {
      assert.equal(secondText.includes("LAN URL for other PCs and phones: http://" + lanIps[0] + ":" + port), true, secondText);
    }
    assert.equal(first.exitCode, null, "first launch should still be running after the second launch reused it");
  } finally {
    if (first.exitCode === null) {
      first.kill("SIGTERM");
      try {
        await waitForExit(first, 10000);
      } catch (err) {
        first.kill("SIGKILL");
        console.error("first launch did not exit after SIGTERM: " + (err instanceof Error ? err.message : String(err)));
      }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

const failed = results.filter((r) => !r.pass);
console.log("TOTAL " + results.length + " PASS " + (results.length - failed.length) + " FAIL " + failed.length);
process.exit(failed.length ? 1 : 0);
