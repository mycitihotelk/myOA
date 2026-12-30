import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");
const bundle = path.join(root, "tests", ".floor-topup-bundle.mjs");
await esbuild.build({
  stdin: {
    contents: 'export { floorTopUpAccessOf, isFloorTopUpAlert } from "../web/src/allocation.ts"; export { emptyFloorStores } from "../web/src/hkWorkflowCore.ts";',
    resolveDir: path.join(root, "tests"),
    sourcefile: "floor-topup-entry.ts",
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  outfile: bundle,
  logLevel: "error",
  platform: "neutral",
});
const { floorTopUpAccessOf, isFloorTopUpAlert, emptyFloorStores } = await import(bundle + "?t=" + Date.now());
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

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

function staff(id, name) {
  return { id, role: "attendant", name, nickname: name, title: "HK Attendant", shortLabel: name, phone: "", email: "", dept: "Housekeeping" };
}

function baseState() {
  const stores = emptyFloorStores("2026-12-28");
  stores[2] = { ...stores[2], stocked: { "P.case": 0 }, toppedUp: {}, taken: {}, returned: {} };
  return {
    rooms: [
      { id: "r301", number: "301", floor: 3, type: "Deluxe", kind: "Checkout", status: "Cleaning", assignedTo: "Ace", assignedToUid: "td-a", waitingCheckout: false, stockDeducted: false },
      { id: "r302", number: "302", floor: 3, type: "Family", kind: "Checkout", status: "Cleaning", assignedTo: "Bea", assignedToUid: "td-b", waitingCheckout: false, stockDeducted: false },
    ],
    hkAttendants: [
      { uid: "td-a", name: "Ace", clockedIn: true, status: "Busy", currentFloor: 3 },
      { uid: "td-b", name: "Bea", clockedIn: true, status: "Busy", currentFloor: 3 },
      { uid: "td-c", name: "Cal", clockedIn: true, status: "Available", currentFloor: 1 },
    ],
    floorStores: stores,
    settings: {},
    topUpDuties: {
      3: {
        floor: 3,
        assigneeUid: "td-a",
        assigneeName: "Ace",
        room: "301",
        items: { "P.case": 2 },
        assignedAt: "2026-12-28T02:00:00.000Z",
        dueAt: "2026-12-28T02:15:00.000Z",
      },
    },
    topUpReassignmentNotices: [],
  };
}

await runTest("Step 2 Stock has no top-up notice or circled instruction block", () => {
  const rooms = read("web/src/screens/RoomsAndInspection.tsx");
  const stockIdx = rooms.indexOf('step === "stock"');
  assert.ok(stockIdx > 0);
  const stockEnd = rooms.indexOf('step === "fixtures"', stockIdx);
  const stockBlock = rooms.slice(stockIdx, stockEnd === -1 ? stockIdx + 4000 : stockEnd);
  assert.equal(rooms.includes("FloorTopUpNotice"), false);
  assert.equal(rooms.includes("TopUpReassignmentBanners"), false);
  assert.equal(stockBlock.includes("Record only what you collected or returned."), false);
  assert.equal(stockBlock.includes("Leave the rest blank. Dirty linen collected is recorded below and feeds the daily report."), false);
  assert.equal(stockBlock.includes("Take for this room:"), false);
  assert.equal(stockBlock.includes("floor-topup"), false);
  assert.equal(stockBlock.includes('tx("Room amenities")'), false);
  assert.equal(stockBlock.includes("This room's linen and amenities are taken from"), false);
  assert.equal(stockBlock.includes("when you finish. Tap an unused amenity below only when the guest did not use it."), false);
  assert.ok(stockBlock.includes("Dirty linen collected"));
  assert.ok(stockBlock.includes("Stained linen"));
  assert.ok(stockBlock.includes("Unused amenities"));
  assert.ok(stockBlock.includes("Tap only amenities the guest did not use (returned unused to"));
});

await runTest("Room queue and Floor Stores no longer embed FloorTopUpNotice", () => {
  const queue = read("web/src/screens/RoomQueuePanel.tsx");
  const stores = read("web/src/screens/FloorStores.tsx");
  assert.equal(queue.includes("FloorTopUpNotice"), false);
  assert.equal(queue.includes("TopUpReassignmentBanners"), false);
  assert.equal(stores.includes("FloorTopUpNotice"), false);
  assert.equal(stores.includes("TopUpReassignmentBanners"), false);
  assert.equal(queue.includes("floor-topup-btn"), false);
  assert.equal(stores.includes("floor-topup-btn"), false);
});

await runTest("Standalone Floor Top-Up screen exists and App routes only eligible staff", () => {
  const screen = read("web/src/screens/FloorTopUpScreen.tsx");
  const app = read("web/src/App.tsx");
  assert.ok(screen.includes("export function FloorTopUpScreen"));
  assert.ok(screen.includes("Taken from Main Store & Top-Up Done"));
  assert.ok(screen.includes("OK Noted"));
  assert.ok(screen.includes("floor-topup-wait-"));
  assert.equal(screen.includes("floor-topup-back"), false);
  assert.equal(screen.includes("tx(\"Back\")"), false);
  assert.ok(app.includes("screen === \"floor_topup\""));
  assert.ok(app.includes("topUpAccess.canOpen"));
  assert.ok(app.includes("FloorTopUpScreen"));
  assert.equal(app.includes("FloorTopUpNotice"), false);
});

await runTest("Toast CSS wraps multi-line messages in a rounded rectangle", () => {
  const css = read("web/src/styles.ts");
  const toastIdx = css.indexOf(".toast {");
  assert.ok(toastIdx > 0);
  const toastBlock = css.slice(toastIdx, css.indexOf("}", toastIdx) + 1);
  assert.ok(toastBlock.includes("border-radius: 12px"));
  assert.ok(toastBlock.includes("max-width: min(92vw, 420px)"));
  assert.ok(toastBlock.includes("line-height: 1.4"));
  assert.ok(toastBlock.includes("text-align: left"));
  assert.equal(toastBlock.includes("border-radius: 999px"), false);
});

await runTest("Room start is gated on floor stock and Job completed no longer blocks on overdraft", () => {
  const rooms = read("web/src/screens/RoomsAndInspection.tsx");
  const workflow = read("server/src/hk-workflow.ts");
  assert.ok(rooms.includes("ensureFloorStockBeforeStart"));
  assert.ok(rooms.includes("onNeedFloorTopUp"));
  assert.equal(rooms.includes("Top up before completing this room."), false);
  assert.equal(workflow.includes("Top up before completing this room."), false);
  assert.ok(workflow.includes("hk_floor_stock_variance"));
  assert.ok(workflow.includes("assertFloorStockBeforeRoomStart"));
  assert.ok(workflow.includes("roomIsStockReady"));
});

await runTest("Assigned person can open the standalone top-up screen", () => {
  const access = floorTopUpAccessOf(baseState(), staff("td-a", "Ace"), Date.parse("2026-12-28T02:05:00.000Z"));
  assert.equal(access.canOpen, true);
  assert.equal(access.duties.length, 1);
  assert.equal(access.duties[0].assigneeUid, "td-a");
  assert.equal(access.waits.length, 0);
});

await runTest("Unassigned attendant cannot open the standalone top-up screen", () => {
  const access = floorTopUpAccessOf(baseState(), staff("td-c", "Cal"), Date.parse("2026-12-28T02:05:00.000Z"));
  assert.equal(access.canOpen, false);
  assert.equal(access.duties.length, 0);
  assert.equal(access.notices.length, 0);
  assert.equal(access.waits.length, 0);
});

await runTest("Person B blocked inside the 15-minute window can open wait-only access", () => {
  const access = floorTopUpAccessOf(baseState(), staff("td-b", "Bea"), Date.parse("2026-12-28T02:05:00.000Z"));
  assert.equal(access.canOpen, true);
  assert.equal(access.duties.length, 0);
  assert.equal(access.waits.length, 1);
  assert.equal(access.waits[0].assigneeUid, "td-a");
});

await runTest("Person A with a pending reassignment notice can open the standalone screen", () => {
  const state = baseState();
  state.topUpDuties = {};
  state.topUpReassignmentNotices = [{ id: "rn-1", floor: 3, toUid: "td-a", newAssigneeUid: "td-b", newAssigneeName: "Bea", reassignedAt: "2026-12-28T02:16:00.000Z" }];
  const access = floorTopUpAccessOf(state, staff("td-a", "Ace"), Date.parse("2026-12-28T02:16:00.000Z"));
  assert.equal(access.canOpen, true);
  assert.equal(access.notices.length, 1);
  assert.equal(access.duties.length, 0);
});

await runTest("Top-up alerts resolve to the standalone Floor Top-Up screen", () => {
  assert.equal(isFloorTopUpAlert({ title: "Floor 3 linen top-up assigned to you", refType: "floor", refId: "3" }), true);
  assert.equal(isFloorTopUpAlert({ title: "Floor 3 linen top-up reassigned", refType: "floor" }), true);
  assert.equal(isFloorTopUpAlert({ title: "Room 304 assigned to you", refType: "room", target: "rooms" }), false);
});

const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
console.log("\n=== FLOOR TOP-UP STANDALONE SUMMARY: " + passed + "/" + results.length + " PASSED, " + failed + " FAILED ===\n");
if (failed > 0) process.exit(1);
