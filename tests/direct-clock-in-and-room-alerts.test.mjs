import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractAssignedRoomNumber, isRoomAssignmentAlert, resolveRoomAlertRoute } from "../web/src/roomAlerts.ts";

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

await runTest("extracts room number from Room 201 assigned to you", () => {
  assert.equal(extractAssignedRoomNumber({ title: "Room 201 assigned to you" }), "201");
});

await runTest("extracts room number from Room 304 assigned to you", () => {
  assert.equal(extractAssignedRoomNumber({ title: "Room 304 assigned to you", sub: "Checkout · Floor 3" }), "304");
});

await runTest("extracts room number from assignment metadata", () => {
  assert.equal(extractAssignedRoomNumber({ title: "Housekeeping assignment", refType: "room", refId: "512" }), "512");
});

await runTest("ignores unrelated room mentions that are not assignments", () => {
  assert.equal(extractAssignedRoomNumber({ title: "Occupied Room 302 Redo Guard Active", sub: "Room 302 is occupied in eZee" }), null);
  assert.equal(isRoomAssignmentAlert({ title: "Leave Pending HOD Approval" }), false);
});

await runTest("clocked-in assignment routes to rooms and opens the assigned room", () => {
  const route = resolveRoomAlertRoute({ clockedIn: true, roomNumber: "201", assignedRoomNumbers: ["201", "304"] });
  assert.deepEqual(route, { screen: "rooms", focusRoomNumber: "201", waitForClockIn: false, missingRoom: false });
});

await runTest("not-clocked-in assignment still routes to rooms and waits for clock-in", () => {
  const route = resolveRoomAlertRoute({ clockedIn: false, roomNumber: "304", assignedRoomNumbers: ["304"] });
  assert.deepEqual(route, { screen: "rooms", focusRoomNumber: "304", waitForClockIn: true, missingRoom: false });
});

await runTest("clocked-in missing room is flagged without dropping rooms navigation", () => {
  const route = resolveRoomAlertRoute({ clockedIn: true, roomNumber: "201", assignedRoomNumbers: ["304"] });
  assert.equal(route.screen, "rooms");
  assert.equal(route.focusRoomNumber, "201");
  assert.equal(route.missingRoom, true);
  assert.equal(route.waitForClockIn, false);
});

await runTest("direct clock-in gate is wired on every gated housekeeping screen", () => {
  const files = [
    "web/src/screens/RoomsAndInspection.tsx",
    "web/src/screens/LaundryAndNight.tsx",
    "web/src/screens/ShiftAndDuties.tsx",
    "web/src/screens/FloorStores.tsx",
    "web/src/screens/ClockInGate.tsx",
  ];
  for (const file of files) {
    const src = read(file);
    assert.equal(src.includes("Go to Clock In"), false, file + " still navigates to Clock In");
  }
  const gate = read("web/src/screens/ClockInGate.tsx");
  assert.match(gate, /data-testid="direct-clock-in"/);
  assert.match(gate, /tx\("Clock in"\)/);
  assert.match(gate, /tx\("Clocking in…"\)/);
  assert.match(gate, /onClockIn/);
  const rooms = read("web/src/screens/RoomsAndInspection.tsx");
  const laundry = read("web/src/screens/LaundryAndNight.tsx");
  const duties = read("web/src/screens/ShiftAndDuties.tsx");
  const stores = read("web/src/screens/FloorStores.tsx");
  assert.match(rooms, /ClockInGateCard/);
  assert.match(rooms, /onClockIn=\{onClockIn\}/);
  assert.match(laundry, /ClockInGateCard/);
  assert.equal((laundry.match(/ClockInGateCard/g) || []).length >= 2, true);
  assert.match(duties, /ClockInGateCard/);
  assert.match(stores, /ClockInGateCard/);
});

await runTest("App and Attendance share the same clock-in execution path", () => {
  const app = read("web/src/App.tsx");
  const attendance = read("web/src/screens/AttendanceScreens.tsx");
  assert.match(app, /executeShiftClockIn/);
  assert.match(app, /onClockIn=\{runDirectClockIn\}/);
  assert.match(app, /extractAssignedRoomNumber/);
  assert.match(app, /focusRoomNumber=\{focusRoomNumber\}/);
  assert.match(attendance, /export async function executeShiftPunch/);
  assert.match(attendance, /export async function executeShiftClockIn/);
  assert.match(attendance, /const clockRes = await apiClock\(/);
  assert.match(attendance, /readHotelGeo/);
  assert.match(attendance, /navigator\.geolocation\.getCurrentPosition/);
  assert.equal(app.includes("onGoClock"), false);
});

const failed = results.filter((r) => !r.pass);
console.log("TOTAL", results.length, "PASS", results.length - failed.length, "FAIL", failed.length);
if (failed.length) process.exitCode = 1;
