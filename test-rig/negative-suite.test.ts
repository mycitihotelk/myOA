import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { startTestRig } from "./server.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDist = path.join(root, "web", "dist", "index.html");
if (!fs.existsSync(webDist)) {
  const built = spawnSync("npm", ["run", "build"], { cwd: path.join(root, "web"), stdio: "inherit" });
  if (built.status !== 0) throw new Error("web build failed");
}

const results: Array<{ name: string; pass: boolean; error?: string }> = [];
const seedPassword = "TestRig-Local-Only";

async function runTest(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log("  [PASS] " + name);
  } catch (err) {
    results.push({ name, pass: false, error: err instanceof Error ? err.message : String(err) });
    console.error("  [FAIL] " + name + ": " + (err instanceof Error ? err.stack : err));
  }
}

function cookieFrom(res: Response, name: string): string {
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const hit = cookies.find((c) => c.startsWith(name + "="));
  if (!hit) throw new Error("missing cookie " + name + " in " + cookies.join(" | "));
  return hit.split(";")[0];
}

interface JsonResult {
  status: number;
  body: Record<string, unknown>;
  text: string;
  headers: Headers;
}

async function readJson(res: Response): Promise<JsonResult> {
  const text = await res.text();
  let body: Record<string, unknown> = {};
  if (text) {
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch (err) {
      console.error("negative_suite.json_parse_failed", res.status, err instanceof Error ? err.message : String(err), text.slice(0, 200));
      body = { raw: text };
    }
  } else {
    console.error("negative_suite.empty_body", res.status, res.url);
  }
  return { status: res.status, body, text, headers: res.headers };
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "myoa-negative-suite-"));
const dbPath = path.join(tmpDir, "test-rig.sqlite");
const handle = await startTestRig({
  port: 0,
  host: "127.0.0.1",
  dbPath,
  seedPassword,
});
const base = "http://127.0.0.1:" + handle.port;

interface SlotSession {
  slotId: string;
  uid: string;
  mobile: string;
  token: string;
  cookie: string;
}

const ROLE_SLOTS: Array<{ slotId: string; uid: string; mobile: string }> = [
  { slotId: "hk1", uid: "rig-hk", mobile: "0190000105" },
  { slotId: "hk2", uid: "rig-hk-2", mobile: "0190000108" },
  { slotId: "hksup", uid: "rig-hk-sup", mobile: "0190000104" },
  { slotId: "fo", uid: "rig-fo", mobile: "0190000106" },
  { slotId: "mnt", uid: "rig-mnt", mobile: "0190000107" },
  { slotId: "hod", uid: "rig-hod", mobile: "0190000103" },
  { slotId: "hm", uid: "rig-hm", mobile: "0190000102" },
  { slotId: "su", uid: "rig-su", mobile: "0190000101" },
];

async function loginSlot(slotId: string, mobile: string): Promise<SlotSession> {
  const res = await fetch(base + "/slot/" + slotId + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mobile, password: seedPassword }),
  });
  const parsed = await readJson(res);
  assert.equal(parsed.status, 200, parsed.text);
  const user = parsed.body.user as { uid: string };
  return {
    slotId,
    uid: user.uid,
    mobile,
    token: String(parsed.body.token || ""),
    cookie: cookieFrom(res, "myoa_session_" + slotId),
  };
}

async function loginAll(): Promise<Record<string, SlotSession>> {
  const out: Record<string, SlotSession> = {};
  for (const role of ROLE_SLOTS) {
    out[role.slotId] = await loginSlot(role.slotId, role.mobile);
    assert.equal(out[role.slotId].uid, role.uid);
  }
  return out;
}

function slotPath(session: SlotSession, apiPath: string): string {
  return base + "/slot/" + session.slotId + apiPath;
}

async function call(session: SlotSession | null, method: string, apiPath: string, body?: unknown, rawBody?: string): Promise<JsonResult> {
  const headers: Record<string, string> = {};
  if (session) {
    headers.cookie = session.cookie;
    headers.authorization = "Bearer " + session.token;
  }
  let payload: string | undefined;
  if (rawBody !== undefined) {
    headers["content-type"] = "application/json";
    payload = rawBody;
  } else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const url = session ? slotPath(session, apiPath) : base + apiPath;
  const res = await fetch(url, { method, headers, body: payload });
  return readJson(res);
}

async function resetRig(): Promise<void> {
  const res = await fetch(base + "/rig-api/reset", { method: "POST" });
  const parsed = await readJson(res);
  assert.equal(parsed.status, 200, parsed.text);
}

async function rigState(): Promise<Record<string, unknown>> {
  const res = await fetch(base + "/rig-api/state");
  const parsed = await readJson(res);
  assert.equal(parsed.status, 200, parsed.text);
  return parsed.body;
}

function startSseCollector(): {
  events: Array<Record<string, unknown>>;
  ready: Promise<void>;
  stop: () => Promise<void>;
} {
  const events: Array<Record<string, unknown>> = [];
  const ac = new AbortController();
  let resolveReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const run = (async () => {
    const res = await fetch(base + "/rig-api/stream", { signal: ac.signal, headers: { accept: "text/event-stream" } });
    if (!res.ok || !res.body) throw new Error("SSE failed " + res.status);
    resolveReady();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() || "";
        for (const part of parts) {
          const line = part.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          events.push(JSON.parse(line.slice(6)) as Record<string, unknown>);
        }
      }
    } catch (err) {
      if ((err as { name?: string }).name !== "AbortError") {
        console.error("negative_suite.sse_read_failed", err instanceof Error ? err.message : String(err));
        throw err;
      }
    }
  })();
  return {
    events,
    ready,
    stop: async () => {
      ac.abort();
      try {
        await run;
      } catch (err) {
        if ((err as { name?: string }).name !== "AbortError") {
          console.error("negative_suite.sse_stop_failed", err instanceof Error ? err.message : String(err));
        }
      }
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out waiting for " + label);
}

function renderMonitor(snapshot: unknown, feed: unknown): { workflowHtml: string; feedHtml: string } {
  const source = fs.readFileSync(path.join(root, "test-rig", "public", "rig.js"), "utf8");
  const elements = new Map<string, { innerHTML: string; textContent: string; addEventListener: () => void; querySelector: () => unknown; classList: { add: () => void; remove: () => void }; dataset: Record<string, string>; appendChild: () => void; remove: () => void; value: string }>();
  const makeEl = () => ({
    innerHTML: "",
    textContent: "",
    value: "",
    dataset: {},
    classList: { add() {}, remove() {} },
    addEventListener() {},
    querySelector() { return makeEl(); },
    appendChild() {},
    remove() {},
  });
  const context = {
    document: {
      getElementById(id: string) {
        if (!elements.has(id)) elements.set(id, makeEl());
        return elements.get(id);
      },
      querySelectorAll() { return []; },
      createElement() { return makeEl(); },
    },
    fetch: () => new Promise(() => {}),
    EventSource: class {
      onmessage: ((event: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
    },
    confirm: () => false,
    alert() {},
    console,
    Date,
    JSON,
    Event: class {},
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  (context as unknown as { renderWorkflows: (value: unknown) => void }).renderWorkflows(snapshot);
  (context as unknown as { renderFeed: (value: unknown) => void }).renderFeed(feed);
  return {
    workflowHtml: elements.get("workflow-view")?.innerHTML || "",
    feedHtml: elements.get("feed-list")?.innerHTML || "",
  };
}

try {
  await runTest("seed exposes a second HK attendant and stocked floor stores", async () => {
    const staffRes = await fetch(base + "/rig-api/staff");
    const staffBody = await readJson(staffRes);
    assert.equal(staffBody.status, 200, staffBody.text);
    const staff = staffBody.body.staff as Array<{ uid: string }>;
    assert.ok(staff.some((s) => s.uid === "rig-hk"));
    assert.ok(staff.some((s) => s.uid === "rig-hk-2"));
    const state = await rigState();
    const workflows = state.workflows as { floorStores: Array<{ clean: Record<string, number> }>; clockIns: Array<{ uid: string }> };
    assert.ok((workflows.floorStores[0]?.clean["Bedsheet Q"] || 0) >= 2);
    assert.ok((workflows.floorStores[0]?.clean.Coffee || 0) >= 2);
    assert.ok(workflows.clockIns.some((c) => c.uid === "rig-hk"));
    assert.ok(workflows.clockIns.some((c) => c.uid === "rig-hk-2"));
  });

  await runTest("A. seven-plus roles keep isolated slot sessions", async () => {
    const sessions = await loginAll();
    const allCookies = Object.values(sessions).map((s) => s.cookie).join("; ");
    for (const role of ROLE_SLOTS) {
      const me = await fetch(base + "/slot/" + role.slotId + "/api/auth/me", { headers: { cookie: allCookies } });
      const parsed = await readJson(me);
      assert.equal(parsed.status, 200, role.slotId + " " + parsed.text);
      assert.equal((parsed.body.user as { uid: string }).uid, role.uid);
    }
    const hk = sessions.hk1;
    const fo = sessions.fo;
    const crossed = await fetch(base + "/slot/" + fo.slotId + "/api/auth/me", { headers: { cookie: hk.cookie } });
    assert.equal(crossed.status, 401);
    const rootReplay = await fetch(base + "/api/auth/me", { headers: { cookie: hk.cookie } });
    assert.equal(rootReplay.status, 401);
    for (const pathName of ["/api/auth/me", "/api/rooms", "/api/on-duty", "/api/staff-requests"]) {
      const anon = await fetch(base + pathName);
      assert.equal(anon.status, 401, pathName + " -> " + anon.status);
    }
    const logout = await fetch(slotPath(hk, "/api/auth/logout"), {
      method: "POST",
      headers: { cookie: hk.cookie, authorization: "Bearer " + hk.token },
    });
    assert.equal(logout.status, 200, await logout.clone().text());
    const hkAfter = await fetch(slotPath(hk, "/api/auth/me"), { headers: { cookie: hk.cookie } });
    assert.equal(hkAfter.status, 401);
    for (const role of ROLE_SLOTS.filter((r) => r.slotId !== "hk1")) {
      const me = await fetch(base + "/slot/" + role.slotId + "/api/auth/me", { headers: { cookie: sessions[role.slotId].cookie } });
      const parsed = await readJson(me);
      assert.equal(parsed.status, 200, role.slotId + " stayed logged in: " + parsed.text);
      assert.equal((parsed.body.user as { uid: string }).uid, role.uid);
    }
  });

  await runTest("B. role and permission negative matrix", async () => {
    await resetRig();
    const sessions = await loginAll();
    for (const slotId of ["hk1", "hksup", "fo", "mnt"]) {
      const onDuty = await call(sessions[slotId], "GET", "/api/on-duty");
      assert.equal(onDuty.status, 403, slotId + " on-duty " + onDuty.text);
    }
    const created = await call(sessions.hk1, "POST", "/api/staff-requests", {
      room_or_area: "Linen cage",
      details: "Need extra towels",
      urgent: false,
    });
    assert.equal(created.status, 201, created.text);
    const requestId = String((created.body.staffRequest as { id: string }).id);
    for (const slotId of ["hk1", "hk2", "hksup", "fo", "mnt"]) {
      const decide = await call(sessions[slotId], "POST", "/api/staff-requests/" + requestId + "/decide", {
        decision: "approved",
        comment: "no",
      });
      assert.equal(decide.status, 403, slotId + " decide " + decide.text);
    }
    const adminCalls: Array<{ method: string; path: string; body?: unknown }> = [
      { method: "PUT", path: "/api/settings", body: { key: "late_grace_minutes", value: 10 } },
      { method: "POST", path: "/api/month-locks", body: { periodKey: "2026-12" } },
      { method: "POST", path: "/api/users", body: { name: "Nope", mobile: "0190000999", password: "Password!123", role: "staff", department: "Housekeeping" } },
      { method: "POST", path: "/api/auth/impersonate", body: { uid: "rig-fo" } },
      { method: "GET", path: "/api/backup/export" },
      { method: "GET", path: "/api/audit/verify" },
      { method: "GET", path: "/api/dashboard/owner-kpi" },
      { method: "POST", path: "/api/rosters/publish", body: { uids: ["rig-hk"], yearMonth: "2026-12" } },
      { method: "GET", path: "/api/leave-admin" },
    ];
    for (const item of adminCalls) {
      const res = await call(sessions.hk1, item.method, item.path, item.body);
      assert.equal(res.status, 403, item.method + " " + item.path + " -> " + res.status + " " + res.text);
    }
    const foReq = await call(sessions.fo, "POST", "/api/staff-requests", {
      room_or_area: "FO desk",
      details: "Printer jam",
      urgent: false,
    });
    assert.equal(foReq.status, 201, foReq.text);
    const foId = String((foReq.body.staffRequest as { id: string }).id);
    const cross = await call(sessions.hod, "POST", "/api/staff-requests/" + foId + "/decide", {
      decision: "rejected",
      comment: "Not my department",
    });
    assert.equal(cross.status, 403, cross.text);
    const listed = await call(sessions.hm, "GET", "/api/staff-requests");
    assert.equal(listed.status, 200, listed.text);
    const rows = listed.body.staffRequests as Array<{ id: string; status: string }>;
    const still = rows.find((r) => r.id === foId);
    assert.equal(still?.status, "pending");
  });

  await runTest("C. on-duty positive and negative timestamps", async () => {
    await resetRig();
    const sessions = await loginAll();
    const now = new Date();
    const plus8 = new Date(now.getTime() + 8 * 3600_000).toISOString();
    const overnight = "2026-12-30T16:30:00.000Z";
    for (const slotId of ["hm", "hod"]) {
      const live = await call(sessions[slotId], "GET", "/api/on-duty");
      assert.equal(live.status, 200, live.text);
      assert.ok(Array.isArray(live.body.departments));
      assert.ok(Array.isArray(live.body.staff));
      const compared = await call(sessions[slotId], "GET", "/api/on-duty?at=" + encodeURIComponent(plus8) + "&compareAt=" + encodeURIComponent(now.toISOString()));
      assert.equal(compared.status, 200, compared.text);
      assert.ok(Array.isArray(compared.body.cameOnDuty));
      assert.ok(Array.isArray(compared.body.wentOffDuty));
      assert.ok(Array.isArray(compared.body.departments));
      const night = await call(sessions[slotId], "GET", "/api/on-duty?at=" + encodeURIComponent(overnight));
      assert.equal(night.status, 200, night.text);
      assert.equal(typeof night.body.atMytDate, "string");
      assert.equal(typeof night.body.atMytTime, "string");
    }
    const badQueries = [
      "/api/on-duty?at=not-a-date",
      "/api/on-duty?compareAt=garbage",
      "/api/on-duty?at=" + encodeURIComponent("+275760-09-13T00:00:00.000Z"),
      "/api/on-duty?at=" + encodeURIComponent("-271821-04-20T00:00:00.000Z"),
    ];
    for (const query of badQueries) {
      const res = await call(sessions.hm, "GET", query);
      assert.equal(res.status, 400, query + " -> " + res.status + " " + res.text);
      assert.notEqual(res.status, 500);
    }
  });

  await runTest("D. staff and guest request validation plus decision race", async () => {
    await resetRig();
    const sessions = await loginAll();
    const empty = await call(sessions.hk1, "POST", "/api/staff-requests", { room_or_area: "   ", details: "Need towels", urgent: false });
    assert.equal(empty.status, 400, empty.text);
    const blankDetails = await call(sessions.hk1, "POST", "/api/staff-requests", { room_or_area: "Room 101", details: "  ", urgent: false });
    assert.equal(blankDetails.status, 400, blankDetails.text);
    const created = await call(sessions.hk1, "POST", "/api/staff-requests", { room_or_area: "Room 101", details: "Need towels", urgent: false });
    assert.equal(created.status, 201, created.text);
    const id = String((created.body.staffRequest as { id: string }).id);
    const missingComment = await call(sessions.hod, "POST", "/api/staff-requests/" + id + "/decide", { decision: "approved" });
    assert.equal(missingComment.status, 400, missingComment.text);
    const blankComment = await call(sessions.hod, "POST", "/api/staff-requests/" + id + "/decide", { decision: "rejected", comment: "   " });
    assert.equal(blankComment.status, 400, blankComment.text);
    const badDecision = await call(sessions.hod, "POST", "/api/staff-requests/" + id + "/decide", { decision: "maybe", comment: "no" });
    assert.equal(badDecision.status, 400, badDecision.text);
    const unknown = await call(sessions.hm, "POST", "/api/staff-requests/does-not-exist/decide", { decision: "approved", comment: "ok" });
    assert.equal(unknown.status, 404, unknown.text);
    const objectField = await call(sessions.hk1, "POST", "/api/staff-requests", { room_or_area: { a: 1 }, details: "Need towels", urgent: false });
    assert.equal(objectField.status, 400, objectField.text);
    assert.equal(objectField.text.includes("[object Object]"), false, objectField.text);
    const longRoom = await call(sessions.hk1, "POST", "/api/staff-requests", { room_or_area: "A".repeat(201), details: "Need towels", urgent: false });
    assert.equal(longRoom.status, 400, longRoom.text);
    const longDetails = await call(sessions.hk1, "POST", "/api/staff-requests", { room_or_area: "Room 101", details: "B".repeat(4001), urgent: false });
    assert.equal(longDetails.status, 400, longDetails.text);
    const guestObject = await call(sessions.fo, "POST", "/api/guest-requests", { roomNumber: "101", category: "towels", details: { nested: true } });
    assert.equal(guestObject.status, 400, guestObject.text);
    const guestLong = await call(sessions.fo, "POST", "/api/guest-requests", { roomNumber: "101", category: "towels", details: "C".repeat(4001) });
    assert.equal(guestLong.status, 400, guestLong.text);
    const oversized = await fetch(slotPath(sessions.hk1, "/api/staff-requests"), {
      method: "POST",
      headers: { "content-type": "application/json", cookie: sessions.hk1.cookie, authorization: "Bearer " + sessions.hk1.token },
      body: "x".repeat(2 * 1024 * 1024 + 1),
    });
    assert.equal(oversized.status, 413, await oversized.clone().text());
    const raceReq = await call(sessions.hk1, "POST", "/api/staff-requests", { room_or_area: "Race room", details: "Decide once", urgent: true });
    assert.equal(raceReq.status, 201, raceReq.text);
    const raceId = String((raceReq.body.staffRequest as { id: string }).id);
    const raced = await Promise.all([
      call(sessions.hm, "POST", "/api/staff-requests/" + raceId + "/decide", { decision: "approved", comment: "HM wins or loses" }),
      call(sessions.su, "POST", "/api/staff-requests/" + raceId + "/decide", { decision: "rejected", comment: "SU wins or loses" }),
    ]);
    const statuses = raced.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 409], JSON.stringify(raced.map((r) => ({ status: r.status, body: r.body }))));
    const winner = raced.find((r) => r.status === 200);
    assert.ok(winner);
    const listed = await call(sessions.hm, "GET", "/api/staff-requests");
    const persisted = (listed.body.staffRequests as Array<{ id: string; status: string; decidedBy: string }>).find((r) => r.id === raceId);
    assert.ok(persisted);
    assert.equal(persisted?.status, (winner?.body.staffRequest as { status: string }).status);
    assert.equal(persisted?.decidedBy, (winner?.body.staffRequest as { decidedBy: string }).decidedBy);
  });

  await runTest("E. operational workflow negatives, races, and live SSE diffs", async () => {
    await resetRig();
    const sessions = await loginAll();
    const broken = await call(sessions.fo, "POST", "/api/housekeeping/workflow", undefined, "{broken");
    assert.equal(broken.status, 400, broken.text);
    const arrayBody = await call(sessions.fo, "POST", "/api/housekeeping/workflow", undefined, "[]");
    assert.equal(arrayBody.status, 400, arrayBody.text);
    const nullBody = await call(sessions.fo, "POST", "/api/housekeeping/workflow", undefined, "null");
    assert.equal(nullBody.status, 400, nullBody.text);
    const unknownRoom = await call(sessions.hk1, "POST", "/api/rooms/9999/assign", { action: "start" });
    assert.equal(unknownRoom.status, 404, unknownRoom.text);
    const unknownTask = await call(sessions.hk1, "POST", "/api/housekeeping/tasks/missing-task/claim");
    assert.equal(unknownTask.status, 404, unknownTask.text);

    const sseMissing = startSseCollector();
    await sseMissing.ready;
    const missingStay = await call(sessions.fo, "POST", "/api/housekeeping/workflow", { action: "stayover_request", room: "9999", code: "MK" });
    assert.equal(missingStay.status, 404, missingStay.text);
    const emptyStay = await call(sessions.fo, "POST", "/api/housekeeping/workflow", { action: "stayover_request", room: "", code: "MK" });
    assert.equal(emptyStay.status, 400, emptyStay.text);
    await new Promise((r) => setTimeout(r, 150));
    const createdEvents = sseMissing.events.filter((payload) => {
      const item = payload.item as { events?: Array<{ topic: string }> } | undefined;
      return payload.type === "action" && Boolean(item?.events?.some((e) => e.topic === "guest_request.created"));
    });
    assert.equal(createdEvents.length, 0, JSON.stringify(createdEvents));
    await sseMissing.stop();

    const workflow = await call(sessions.hk1, "GET", "/api/housekeeping/workflow");
    assert.equal(workflow.status, 200, workflow.text);
    const stores = ((workflow.body.workflow as { stores: Array<{ floor: number; stocked: Record<string, number>; toppedUp: Record<string, number>; taken: Record<string, number>; returned: Record<string, number> }> }).stores);
    const floor1 = stores.find((s) => s.floor === 1);
    assert.ok(floor1);
    const taken: Record<string, number> = {};
    for (const [item, qty] of Object.entries(floor1!.stocked || {})) {
      const available = (qty || 0) + (floor1!.toppedUp[item] || 0) - (floor1!.taken[item] || 0) + (floor1!.returned[item] || 0);
      if (available > 0) taken[item] = available;
    }
    const drained = await call(sessions.hk1, "POST", "/api/housekeeping/workflow", { action: "room_log", room: "101", taken });
    assert.equal(drained.status, 200, drained.text);
    const refused = await call(sessions.hk1, "POST", "/api/rooms/101/assign", { action: "start" });
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.body.error, "INSUFFICIENT_FLOOR_STOCK");
    const completeUnstarted = await call(sessions.hk1, "POST", "/api/rooms/101/assign", { action: "complete" });
    assert.equal(completeUnstarted.status, 409, completeUnstarted.text);
    assert.equal(completeUnstarted.body.error, "TASK_NOT_STARTED");
    const roomsAfter = await call(sessions.hk1, "GET", "/api/rooms");
    const room101 = (roomsAfter.body.rooms as Array<{ room_number?: string; roomNumber?: string; cleanliness_status?: string; cleanlinessStatus?: string }>).find((r) => (r.room_number || r.roomNumber) === "101");
    assert.ok(room101, roomsAfter.text);
    assert.equal(room101?.cleanliness_status || room101?.cleanlinessStatus, "dirty");

    await resetRig();
    const afterReset = await loginAll();
    for (const counted of [
      { clean: { "P.case": -5 }, dirty: {}, stained: {} },
      { clean: { "P.case": "abc" }, dirty: {}, stained: {} },
      { clean: { "P.case": "NaN" }, dirty: {}, stained: {} },
    ]) {
      const invalid = await call(afterReset.hk1, "POST", "/api/housekeeping/workflow", { action: "end_shift_submit", counted });
      assert.equal(invalid.status, 400, invalid.text);
      assert.equal(invalid.body.error, "INVALID_COUNT");
    }

    const startRace = await Promise.all([
      call(afterReset.hk1, "POST", "/api/rooms/201/assign", { action: "start" }),
      call(afterReset.hk2, "POST", "/api/rooms/201/assign", { action: "start" }),
    ]);
    assert.equal(startRace.filter((r) => r.status === 500).length, 0, JSON.stringify(startRace.map((r) => r.status)));
    const startOk = startRace.filter((r) => r.status === 200);
    const startConflict = startRace.filter((r) => r.status === 409);
    assert.equal(startOk.length, 1, JSON.stringify(startRace.map((r) => ({ status: r.status, body: r.body }))));
    assert.equal(startConflict.length, 1, JSON.stringify(startRace.map((r) => ({ status: r.status, body: r.body }))));
    const roomsRace = await call(afterReset.hk1, "GET", "/api/rooms");
    const room201 = (roomsRace.body.rooms as Array<{ room_number?: string; roomNumber?: string; cleanliness_status?: string; cleanlinessStatus?: string }>).find((r) => (r.room_number || r.roomNumber) === "201");
    assert.equal(room201?.cleanliness_status || room201?.cleanlinessStatus, "in_progress");
    const wfRace = await call(afterReset.hksup, "GET", "/api/housekeeping/workflow");
    const staffRace = ((wfRace.body.workflow as { staff: Array<{ uid: string; currentRoom?: string }> }).staff) || [];
    const owners = staffRace.filter((s) => s.currentRoom === "201").map((s) => s.uid);
    assert.equal(owners.length, 1, JSON.stringify(staffRace));
    assert.ok(owners[0] === "rig-hk" || owners[0] === "rig-hk-2");

    const drain2 = await call(afterReset.hk1, "GET", "/api/housekeeping/workflow");
    const floor2 = ((drain2.body.workflow as { stores: Array<{ floor: number; stocked: Record<string, number>; toppedUp: Record<string, number>; taken: Record<string, number>; returned: Record<string, number> }> }).stores).find((s) => s.floor === 2);
    assert.ok(floor2);
    const taken2: Record<string, number> = {};
    for (const [item, qty] of Object.entries(floor2!.stocked || {})) {
      const available = (qty || 0) + (floor2!.toppedUp[item] || 0) - (floor2!.taken[item] || 0) + (floor2!.returned[item] || 0);
      if (available > 0) taken2[item] = available;
    }
    const drained2 = await call(afterReset.hk2, "POST", "/api/housekeeping/workflow", { action: "room_log", room: "202", taken: taken2 });
    assert.equal(drained2.status, 200, drained2.text);
    const shortageStarts = await Promise.all([
      call(afterReset.hk1, "POST", "/api/rooms/202/assign", { action: "start" }),
      call(afterReset.hk2, "POST", "/api/rooms/202/assign", { action: "start" }),
    ]);
    assert.equal(shortageStarts.filter((r) => r.status === 500).length, 0, JSON.stringify(shortageStarts.map((r) => r.body)));
    assert.ok(shortageStarts.every((r) => r.status === 409), JSON.stringify(shortageStarts.map((r) => ({ status: r.status, error: r.body.error }))));
    const wfDuty = await call(afterReset.hk1, "GET", "/api/housekeeping/workflow");
    const duties = ((wfDuty.body.workflow as { topUpDuties: Record<string, { floor: number; assigneeUid: string }> }).topUpDuties) || {};
    const floor2Duty = duties["2"] || Object.values(duties).find((d) => d.floor === 2);
    assert.ok(floor2Duty, JSON.stringify(duties));
    const topUpRace = await Promise.all([
      call(afterReset.hk1, "POST", "/api/housekeeping/workflow", { action: "top_up", floor: 2 }),
      call(afterReset.hk2, "POST", "/api/housekeeping/workflow", { action: "top_up", floor: 2 }),
    ]);
    assert.equal(topUpRace.filter((r) => r.status === 500).length, 0, JSON.stringify(topUpRace.map((r) => r.body)));
    assert.equal(topUpRace.filter((r) => r.status === 200).length, 1, JSON.stringify(topUpRace.map((r) => ({ status: r.status, body: r.body }))));
    assert.equal(topUpRace.filter((r) => r.status === 409).length, 1, JSON.stringify(topUpRace.map((r) => ({ status: r.status, body: r.body }))));

    const assign1 = await call(afterReset.hk1, "POST", "/api/housekeeping/workflow", { action: "end_shift_assign" });
    assert.equal(assign1.status, 200, assign1.text);
    const wfEnd = await call(afterReset.hk1, "GET", "/api/housekeeping/workflow");
    const myStore = ((wfEnd.body.workflow as { stores: Array<{ floor: number; endShiftUid?: string; stocked: Record<string, number>; toppedUp: Record<string, number>; taken: Record<string, number>; returned: Record<string, number>; dirty: Record<string, number>; stained: Record<string, number> }> }).stores).find((s) => s.endShiftUid === "rig-hk");
    assert.ok(myStore, wfEnd.text);
    const countedClean: Record<string, number> = {};
    for (const item of Object.keys({ ...(myStore!.stocked || {}), ...(myStore!.toppedUp || {}) })) {
      const available = (myStore!.stocked[item] || 0) + (myStore!.toppedUp[item] || 0) - (myStore!.taken[item] || 0) + (myStore!.returned[item] || 0);
      if (available > 0) countedClean[item] = available;
    }
    const submitBody = { action: "end_shift_submit", counted: { clean: countedClean, dirty: myStore!.dirty || {}, stained: myStore!.stained || {} } };
    const firstSubmit = await call(afterReset.hk1, "POST", "/api/housekeeping/workflow", submitBody);
    assert.equal(firstSubmit.status, 200, firstSubmit.text);
    const secondSubmit = await call(afterReset.hk1, "POST", "/api/housekeeping/workflow", submitBody);
    assert.notEqual(secondSubmit.status, 500, secondSubmit.text);
    assert.ok(secondSubmit.status === 200 || secondSubmit.status === 409, secondSubmit.text);
    const afterSeq = await call(afterReset.hk1, "GET", "/api/housekeeping/workflow");
    const reconciled = ((afterSeq.body.workflow as { stores: Array<{ floor: number; reconciliation?: unknown }> }).stores).filter((s) => s.reconciliation);
    assert.equal(reconciled.length, 1, JSON.stringify(reconciled));

    await resetRig();
    const concurrentEnd = await loginAll();
    const assign2 = await call(concurrentEnd.hk2, "POST", "/api/housekeeping/workflow", { action: "end_shift_assign" });
    assert.equal(assign2.status, 200, assign2.text);
    const wfEnd2 = await call(concurrentEnd.hk2, "GET", "/api/housekeeping/workflow");
    const store2 = ((wfEnd2.body.workflow as { stores: Array<{ endShiftUid?: string; stocked: Record<string, number>; toppedUp: Record<string, number>; taken: Record<string, number>; returned: Record<string, number> }> }).stores).find((s) => s.endShiftUid === "rig-hk-2");
    assert.ok(store2);
    const counted2: Record<string, number> = {};
    for (const item of Object.keys(store2!.stocked || {})) {
      const available = (store2!.stocked[item] || 0) + (store2!.toppedUp[item] || 0) - (store2!.taken[item] || 0) + (store2!.returned[item] || 0);
      if (available > 0) counted2[item] = available;
    }
    const concurrentSubmit = await Promise.all([
      call(concurrentEnd.hk2, "POST", "/api/housekeeping/workflow", { action: "end_shift_submit", counted: { clean: counted2, dirty: {}, stained: {} } }),
      call(concurrentEnd.hk2, "POST", "/api/housekeeping/workflow", { action: "end_shift_submit", counted: { clean: counted2, dirty: {}, stained: {} } }),
    ]);
    assert.equal(concurrentSubmit.filter((r) => r.status === 500).length, 0, JSON.stringify(concurrentSubmit.map((r) => r.body)));
    assert.ok(concurrentSubmit.every((r) => r.status === 200 || r.status === 409), JSON.stringify(concurrentSubmit.map((r) => r.status)));
    const afterConcurrent = await call(concurrentEnd.hk2, "GET", "/api/housekeeping/workflow");
    const recs = ((afterConcurrent.body.workflow as { stores: Array<{ reconciliation?: unknown; endShiftUid?: string }> }).stores).filter((s) => s.reconciliation);
    assert.equal(recs.length, 1, JSON.stringify(recs));

    await resetRig();
    const flow = await loginAll();
    const sse = startSseCollector();
    await sse.ready;
    const stay = await call(flow.fo, "POST", "/api/housekeeping/workflow", { action: "stayover_request", room: "102", code: "MK" });
    assert.equal(stay.status, 200, stay.text);
    const guest = await call(flow.fo, "POST", "/api/guest-requests", { roomNumber: "102", category: "towels", details: "Need extra towels" });
    assert.equal(guest.status, 201, guest.text);
    const started = await call(flow.hk1, "POST", "/api/rooms/101/assign", { action: "start" });
    assert.equal(started.status, 200, started.text);
    const completed = await call(flow.hk1, "POST", "/api/rooms/101/assign", { action: "complete" });
    assert.equal(completed.status, 200, completed.text);
    const inspected = await call(flow.hksup, "POST", "/api/rooms/101/assign", { action: "inspect" });
    assert.equal(inspected.status, 200, inspected.text);
    const ticket = await call(flow.mnt, "POST", "/api/maintenance/tickets", { roomNumber: "101", title: "AC leak", description: "Drip tray", priority: "high" });
    assert.equal(ticket.status, 201, ticket.text);
    const ticketId = String((ticket.body.ticket as { id: string }).id);
    const resolved = await call(flow.mnt, "POST", "/api/maintenance/tickets/" + ticketId + "/resolve");
    assert.equal(resolved.status, 200, resolved.text);
    await waitFor(() => sse.events.filter((e) => e.type === "action").length >= 6, 8000, "workflow SSE actions");
    const actions = sse.events.filter((e) => e.type === "action").map((e) => e.item as { slotId: string | null; endpoint: string; changes: string[]; actorName: string; events: Array<{ topic: string }> });
    const foStay = actions.find((a) => a.endpoint === "/api/housekeeping/workflow" && a.slotId === "fo");
    const hkStart = actions.find((a) => a.endpoint === "/api/rooms/101/assign" && a.slotId === "hk1");
    const supInspect = actions.find((a) => a.endpoint === "/api/rooms/101/assign" && a.slotId === "hksup");
    const mntTicket = actions.find((a) => a.endpoint === "/api/maintenance/tickets" && a.slotId === "mnt");
    assert.ok(foStay, JSON.stringify(actions));
    assert.ok(hkStart, JSON.stringify(actions));
    assert.ok(supInspect, JSON.stringify(actions));
    assert.ok(mntTicket, JSON.stringify(actions));
    assert.ok((foStay?.changes || []).length > 0, JSON.stringify(foStay));
    assert.ok((hkStart?.changes || []).length > 0, JSON.stringify(hkStart));
    assert.ok(foStay?.events.some((e) => e.topic === "guest_request.created"));
    await sse.stop();
  });

  await runTest("F. rig security, slot URLs, XSS escaping, and reset resilience", async () => {
    await resetRig();
    const sessions = await loginAll();
    const xss = "<img src=x onerror=alert(1)>";
    const xssScript = "<script>alert(1)</script>";
    const staffXss = await call(sessions.hk1, "POST", "/api/staff-requests", { room_or_area: xss, details: xssScript, urgent: false });
    assert.equal(staffXss.status, 201, staffXss.text);
    const guestXss = await call(sessions.fo, "POST", "/api/guest-requests", { roomNumber: "101", category: xssScript, details: xss });
    assert.equal(guestXss.status, 201, guestXss.text);
    const maintXss = await call(sessions.mnt, "POST", "/api/maintenance/tickets", { roomNumber: "101", title: xssScript, description: xss, priority: "normal" });
    assert.equal(maintXss.status, 201, maintXss.text);
    const state = await rigState();
    const workflows = state.workflows as { staffRequests: unknown[]; guestRequests: unknown[]; maintenance: unknown[] };
    const feed = state.feed as unknown[];
    const rendered = renderMonitor(workflows, feed);
    assert.equal(rendered.workflowHtml.includes("<img"), false, rendered.workflowHtml);
    assert.equal(rendered.workflowHtml.includes("<script>"), false, rendered.workflowHtml);
    assert.equal(rendered.feedHtml.includes("<img"), false, rendered.feedHtml);
    assert.equal(rendered.feedHtml.includes("<script>"), false, rendered.feedHtml);
    assert.equal(rendered.workflowHtml.includes("&lt;img src=x onerror=alert(1)&gt;"), true, rendered.workflowHtml);
    assert.equal(rendered.workflowHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;") || rendered.feedHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), true, rendered.feedHtml);

    for (const slotId of ["../x", "a b; Domain=evil", "<script>", "x".repeat(33)]) {
      const res = await fetch(base + "/rig-api/quick-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slotId, uid: "rig-hk" }),
      });
      assert.equal(res.status, 400, slotId + " -> " + res.status + " " + (await res.clone().text()));
      const setCookie = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
      assert.equal(setCookie.length, 0, JSON.stringify(setCookie));
    }
    for (const pathName of ["/slot/%/api/auth/me", "/slot/%E0%A4%A/api/auth/me"]) {
      const res = await fetch(base + pathName);
      assert.equal(res.status, 400, pathName + " -> " + res.status + " " + (await res.clone().text()));
      assert.notEqual(res.status, 500);
    }

    const sse = startSseCollector();
    await sse.ready;
    const stale = sessions.hk1;
    const resetPromise = fetch(base + "/rig-api/reset", { method: "POST" });
    const secondReset = fetch(base + "/rig-api/reset", { method: "POST" });
    const polls = await Promise.all([
      ...Array.from({ length: 10 }, () => fetch(base + "/rig-api/state")),
      ...Array.from({ length: 8 }, () => fetch(base + "/slot/hk1/api/auth/me", { headers: { cookie: stale.cookie } })),
      ...Array.from({ length: 4 }, () => fetch(base + "/slot/fo/")),
    ]);
    const resetResults = await Promise.all([resetPromise, secondReset]);
    const resetStatuses = resetResults.map((r) => r.status).sort();
    assert.deepEqual(resetStatuses, [200, 409], JSON.stringify(resetStatuses));
    assert.equal(polls.filter((r) => r.status === 500).length, 0, JSON.stringify(polls.map((r) => r.status)));
    await waitFor(() => sse.events.some((e) => e.type === "reset"), 4000, "reset SSE event");
    const staleMe = await fetch(slotPath(stale, "/api/auth/me"), { headers: { cookie: stale.cookie, authorization: "Bearer " + stale.token } });
    assert.equal(staleMe.status, 401, await staleMe.clone().text());
    const after = await rigState();
    assert.equal(((after.feed as unknown[]) || []).length, 0);
    assert.equal(((after.workflows as { staffRequests: unknown[] }).staffRequests || []).length, 0);
    await sse.stop();
  });
} finally {
  await handle.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.pass);
console.log("TOTAL " + results.length + " PASS " + (results.length - failed.length) + " FAIL " + failed.length);
process.exit(failed.length ? 1 : 0);
