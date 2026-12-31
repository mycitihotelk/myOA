import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDist = path.join(root, "web", "dist", "index.html");
const serverModules = path.join(root, "server", "node_modules");
const webModules = path.join(root, "web", "node_modules");
const port = Number(process.env.TEST_RIG_PORT || 8788);
const host = process.env.TEST_RIG_HOST || "0.0.0.0";
const probeHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: process.env, shell: process.platform === "win32" });
  if (result.error) {
    throw new Error(command + " " + args.join(" ") + " failed: " + result.error.message);
  }
  if (result.status !== 0) {
    throw new Error(command + " " + args.join(" ") + " failed");
  }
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

function workbenchUrl() {
  return "http://localhost:" + port + "/rig";
}

function printBanner(alreadyRunning) {
  const lanIps = lanIpv4Addresses();
  console.log("");
  console.log("============================================================");
  console.log(alreadyRunning ? "MyOA Test Rig is already running" : "MyOA Test Rig is ready");
  console.log("Workbench on this PC: " + workbenchUrl());
  if (lanIps.length === 0) {
    console.log("LAN URL: none found because this PC has no non-internal IPv4 address");
  }
  for (const ip of lanIps) {
    console.log("LAN URL for other PCs and phones: http://" + ip + ":" + port);
    console.log("LAN workbench: http://" + ip + ":" + port + "/rig");
  }
  console.log("Other PCs on the same Wi-Fi or LAN open the LAN URL and sign in as a different staff member.");
  console.log("Each browser keeps its own cookies, so those logins share this live test session.");
  console.log("============================================================");
  console.log("");
}

function openWorkbench() {
  if (process.env.TEST_RIG_NO_OPEN === "1") {
    console.log("TEST_RIG_NO_OPEN=1; skipped opening the browser");
    return;
  }
  const url = workbenchUrl();
  let child;
  if (process.platform === "win32") {
    child = spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" });
  } else if (process.platform === "darwin") {
    child = spawn("open", [url], { detached: true, stdio: "ignore" });
  } else {
    child = spawn("xdg-open", [url], { detached: true, stdio: "ignore" });
  }
  child.on("error", (err) => {
    console.error("test_rig.browser_open_failed", err instanceof Error ? err.message : String(err));
  });
  child.unref();
}

async function probeRigState(logFailure) {
  try {
    const res = await fetch("http://" + probeHost + ":" + port + "/rig-api/state");
    if (res.status === 200) return true;
    if (logFailure) {
      console.log("Probe of /rig-api/state returned HTTP " + res.status + "; treating the rig as not ready");
    }
    return false;
  } catch (err) {
    if (logFailure) {
      console.log("Probe of /rig-api/state failed: " + (err instanceof Error ? err.message : String(err)));
    }
    return false;
  }
}

function isPortOpen() {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: probeHost }, () => {
      socket.end();
      resolve(true);
    });
    socket.on("error", () => {
      resolve(false);
    });
  });
}

async function waitForRigState(timeoutMs, hasExited) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await probeRigState(false)) return true;
    if (hasExited()) {
      console.error("Test rig process exited before /rig-api/state returned HTTP 200");
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  console.error("Timed out waiting for /rig-api/state to return HTTP 200 on port " + port);
  return false;
}

async function reuseRunningRig() {
  printBanner(true);
  openWorkbench();
}

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  console.error("TEST_RIG_PORT must be an integer from 1 to 65535");
  process.exit(1);
}

if (await probeRigState(true)) {
  console.log("Rig already answered /rig-api/state on port " + port + "; reusing the running session");
  await reuseRunningRig();
  process.exit(0);
}

if (await isPortOpen()) {
  if (await probeRigState(true)) {
    console.log("Port " + port + " became ready after the first probe; reusing the running session");
    await reuseRunningRig();
    process.exit(0);
  }
  console.error("Port " + port + " is in use, but /rig-api/state did not return HTTP 200. Stop the other process or set TEST_RIG_PORT.");
  process.exit(1);
}

console.log("Port " + port + " is free; starting a new test rig session");

if (!fs.existsSync(serverModules)) {
  console.log("Installing server dependencies");
  run("npm", ["install"], path.join(root, "server"));
} else {
  console.log("Skipping server npm install because server/node_modules already exists");
}
if (!fs.existsSync(webModules)) {
  console.log("Installing web dependencies");
  run("npm", ["install"], path.join(root, "web"));
} else {
  console.log("Skipping web npm install because web/node_modules already exists");
}
if (!fs.existsSync(webDist) || process.argv.includes("--rebuild")) {
  console.log("Building MyOA web app");
  run("npm", ["run", "build"], path.join(root, "web"));
} else {
  console.log("Skipping web build because web/dist/index.html already exists");
}

if (!process.env.TEST_RIG_SEED_PASSWORD) {
  process.env.TEST_RIG_SEED_PASSWORD = "TestRig-Local-Only";
  console.log("TEST_RIG_SEED_PASSWORD was unset; using the local test-rig default documented in test-rig/README.md");
}

const snapshotFlag = process.argv.indexOf("--snapshot");
const serverArgs = ["--experimental-strip-types", path.join(root, "test-rig", "server.ts")];
if (snapshotFlag >= 0 && process.argv[snapshotFlag + 1]) {
  serverArgs.push("--snapshot", process.argv[snapshotFlag + 1]);
} else if (snapshotFlag >= 0) {
  console.log("Ignoring --snapshot because no snapshot path was provided");
}

console.log("Starting MyOA multi-user test rig on " + host + ":" + port);
const child = spawn(process.execPath, serverArgs, {
  cwd: root,
  stdio: "inherit",
  env: process.env,
});

let childExited = false;
let childExitCode = 1;
child.on("error", (err) => {
  console.error("test_rig.server_spawn_failed", err instanceof Error ? err.message : String(err));
});
const childExit = new Promise((resolve) => {
  child.on("exit", (code, signal) => {
    childExited = true;
    childExitCode = code ?? (signal ? 1 : 0);
    resolve(childExitCode);
  });
});

const ready = await waitForRigState(60000, () => childExited);
if (!ready) {
  if (!childExited) {
    child.kill();
    await childExit;
  }
  if (await probeRigState(true)) {
    console.log("Server process exited, but the rig is reachable; reusing the running session");
    await reuseRunningRig();
    process.exit(0);
  }
  process.exit(childExitCode || 1);
}

printBanner(false);
openWorkbench();

const stopChild = () => {
  if (!childExited) child.kill();
};
process.on("SIGINT", stopChild);
process.on("SIGTERM", stopChild);

const exitCode = await childExit;
process.exit(exitCode);
