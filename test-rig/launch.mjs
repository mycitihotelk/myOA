import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDist = path.join(root, "web", "dist", "index.html");
const serverModules = path.join(root, "server", "node_modules");
const webModules = path.join(root, "web", "node_modules");

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: process.env, shell: process.platform === "win32" });
  if (result.status !== 0) {
    throw new Error(command + " " + args.join(" ") + " failed");
  }
}

if (!fs.existsSync(serverModules)) {
  console.log("Installing server dependencies");
  run("npm", ["install"], path.join(root, "server"));
}
if (!fs.existsSync(webModules)) {
  console.log("Installing web dependencies");
  run("npm", ["install"], path.join(root, "web"));
}
if (!fs.existsSync(webDist) || process.argv.includes("--rebuild")) {
  console.log("Building MyOA web app");
  run("npm", ["run", "build"], path.join(root, "web"));
}

if (!process.env.TEST_RIG_SEED_PASSWORD) {
  process.env.TEST_RIG_SEED_PASSWORD = "TestRig-Local-Only";
  console.log("TEST_RIG_SEED_PASSWORD was unset; using the local test-rig default documented in test-rig/README.md");
}

const snapshotFlag = process.argv.indexOf("--snapshot");
const serverArgs = ["--experimental-strip-types", path.join(root, "test-rig", "server.ts")];
if (snapshotFlag >= 0 && process.argv[snapshotFlag + 1]) {
  serverArgs.push("--snapshot", process.argv[snapshotFlag + 1]);
}

const child = spawnSync(process.execPath, serverArgs, {
  cwd: root,
  stdio: "inherit",
  env: process.env,
});
process.exit(child.status ?? 1);
