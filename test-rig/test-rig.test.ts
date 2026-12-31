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

async function readSseUntil(
  url: string,
  predicate: (payload: Record<string, unknown>) => boolean,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal, headers: { accept: "text/event-stream" } });
    if (!res.ok || !res.body) throw new Error("SSE failed " + res.status);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buf += decoder.decode(chunk.value, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop() || "";
      for (const part of parts) {
        const line = part.split("\n").find((l) => l.startsWith("data: "));
        if (!line) continue;
        const payload = JSON.parse(line.slice(6)) as Record<string, unknown>;
        if (predicate(payload)) {
          await reader.cancel();
          return payload;
        }
      }
    }
    throw new Error("SSE ended before matching event");
  } finally {
    clearTimeout(timer);
  }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "myoa-test-rig-"));
const dbPath = path.join(tmpDir, "test-rig.sqlite");
const seedPassword = "TestRig-Local-Only";
const handle = await startTestRig({
  port: 0,
  host: "127.0.0.1",
  dbPath,
  seedPassword,
});
const base = "http://127.0.0.1:" + handle.port;

try {
  await runTest("two slots keep independent staff sessions", async () => {
    const login1 = await fetch(base + "/slot/1/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mobile: "0190000105", password: seedPassword }),
    });
    assert.equal(login1.status, 200);
    const cookie1 = cookieFrom(login1, "myoa_session_1");
    const body1 = await login1.json() as { user: { uid: string; role: string } };
    assert.equal(body1.user.uid, "rig-hk");

    const login2 = await fetch(base + "/slot/2/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mobile: "0190000106", password: seedPassword }),
    });
    assert.equal(login2.status, 200);
    const cookie2 = cookieFrom(login2, "myoa_session_2");
    const body2 = await login2.json() as { user: { uid: string } };
    assert.equal(body2.user.uid, "rig-fo");

    const me1 = await fetch(base + "/slot/1/api/auth/me", { headers: { cookie: cookie1 } });
    const me2 = await fetch(base + "/slot/2/api/auth/me", { headers: { cookie: cookie2 } });
    assert.equal(me1.status, 200);
    assert.equal(me2.status, 200);
    const me1Body = await me1.json() as { user: { uid: string; department: string } };
    const me2Body = await me2.json() as { user: { uid: string; department: string } };
    assert.equal(me1Body.user.uid, "rig-hk");
    assert.equal(me1Body.user.department, "Housekeeping");
    assert.equal(me2Body.user.uid, "rig-fo");
    assert.equal(me2Body.user.department, "Front Office");

    const crossed = await fetch(base + "/slot/1/api/auth/me", { headers: { cookie: cookie2 } });
    assert.equal(crossed.status, 401);
  });

  await runTest("mutating slot action is captured with actor, event, and diff", async () => {
    const login = await fetch(base + "/slot/1/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mobile: "0190000105", password: seedPassword }),
    });
    assert.equal(login.status, 200);
    const tokenBody = await login.json() as { token: string };
    const ssePromise = readSseUntil(
      base + "/rig-api/stream",
      (payload) => payload.type === "action" && Boolean((payload.item as { endpoint?: string } | undefined)?.endpoint === "/api/staff-requests"),
      8000,
    );
    await new Promise((r) => setTimeout(r, 50));
    const created = await fetch(base + "/slot/1/api/staff-requests", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + tokenBody.token,
      },
      body: JSON.stringify({ room_or_area: "Room 101", details: "Need extra towels", urgent: false }),
    });
    assert.equal(created.status, 201);
    const event = await ssePromise;
    const item = event.item as {
      actorName: string;
      actorRole: string;
      endpoint: string;
      events: Array<{ topic: string }>;
      changes: string[];
      summary: string;
    };
    assert.equal(item.actorName, "Rig HK Attendant");
    assert.equal(item.endpoint, "/api/staff-requests");
    assert.ok(item.events.some((e) => e.topic === "staff_request.created"), JSON.stringify(item.events));
    assert.ok(item.changes.some((c) => c.includes("Staff request")), JSON.stringify(item.changes));
    assert.match(item.summary, /Rig HK Attendant/);
  });

  await runTest("reset restores the isolated sqlite database", async () => {
    const before = await fetch(base + "/rig-api/state");
    assert.equal(before.status, 200);
    const beforeState = await before.json() as { workflows: { staffRequests: Array<{ label: string }> } };
    assert.ok(beforeState.workflows.staffRequests.some((r) => r.label === "Room 101"));

    const reset = await fetch(base + "/rig-api/reset", { method: "POST" });
    assert.equal(reset.status, 200);
    const resetBody = await reset.json() as { ok: boolean; state: { workflows: { staffRequests: unknown[] }; staff: Array<{ uid: string }> } };
    assert.equal(resetBody.ok, true);
    assert.equal(resetBody.state.workflows.staffRequests.length, 0);
    assert.ok(resetBody.state.staff.some((s) => s.uid === "rig-hk"));

    const after = await fetch(base + "/rig-api/state");
    const afterState = await after.json() as { workflows: { staffRequests: unknown[]; rooms: unknown[] } };
    assert.equal(afterState.workflows.staffRequests.length, 0);
    assert.ok(afterState.workflows.rooms.length > 0);
  });

  await runTest("rig monitor escapes HTML payloads as plain text", async () => {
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
    const payload = "<img src=x onerror=alert(1)>";
    (context as unknown as { renderWorkflows: (snapshot: unknown) => void }).renderWorkflows({
      rooms: [],
      cleaningQueue: [],
      clockIns: [],
      pci: [],
      maintenance: [{ label: payload, status: "open" }],
      guestRequests: [],
      staffRequests: [{ label: payload, status: "pending" }],
    });
    (context as unknown as { renderFeed: (items: unknown) => void }).renderFeed([
      {
        at: "now",
        slotId: "1",
        status: 201,
        actorName: payload,
        actorRole: "staff",
        method: "POST",
        endpoint: "/api/staff-requests",
        events: [{ topic: "staff_request.created" }],
        changes: ["Staff request added: " + payload + " (pending)"],
      },
    ]);
    const workflowHtml = elements.get("workflow-view")?.innerHTML || "";
    const feedHtml = elements.get("feed-list")?.innerHTML || "";
    assert.equal(workflowHtml.includes("<img"), false, workflowHtml);
    assert.equal(feedHtml.includes("<img"), false, feedHtml);
    assert.equal(workflowHtml.includes("&lt;img src=x onerror=alert(1)&gt;"), true, workflowHtml);
    assert.equal(feedHtml.includes("&lt;img src=x onerror=alert(1)&gt;"), true, feedHtml);
  });

  await runTest("concurrent reset does not return HTTP 500 on state or slot polls", async () => {
    const resetPromise = fetch(base + "/rig-api/reset", { method: "POST" });
    const polls = await Promise.all([
      ...Array.from({ length: 12 }, () => fetch(base + "/rig-api/state")),
      ...Array.from({ length: 8 }, () => fetch(base + "/slot/1/api/auth/me")),
      ...Array.from({ length: 4 }, () => fetch(base + "/rig-api/staff")),
    ]);
    const reset = await resetPromise;
    assert.equal(reset.status, 200, await reset.clone().text());
    const statuses = polls.map((res) => res.status);
    assert.equal(statuses.filter((status) => status === 500).length, 0, JSON.stringify(statuses));
    for (const res of polls) {
      assert.notEqual(res.status, 500);
      assert.ok(res.status === 200 || res.status === 401, "unexpected status " + res.status);
    }
  });

  await runTest("quick-login rejects invalid slotId values", async () => {
    for (const slotId of ["../x", "a b; Domain=evil", "slot/1", ""]) {
      const res = await fetch(base + "/rig-api/quick-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slotId, uid: "rig-hk" }),
      });
      assert.equal(res.status, 400, slotId + " -> " + res.status + " " + (await res.clone().text()));
      const setCookie = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
      assert.equal(setCookie.length, 0, JSON.stringify(setCookie));
    }
  });

  await runTest("malformed percent-encoded slot paths return 400", async () => {
    for (const pathName of ["/slot/%/api/auth/me", "/slot/%E0%A4%A/api/auth/me"]) {
      const res = await fetch(base + pathName);
      assert.equal(res.status, 400, pathName + " -> " + res.status + " " + (await res.clone().text()));
    }
  });

  await runTest("oversized test-rig request body returns 413", async () => {
    const body = "x".repeat(2 * 1024 * 1024 + 1);
    const res = await fetch(base + "/rig-api/quick-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    assert.equal(res.status, 413, await res.clone().text());
  });
} finally {
  await handle.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.pass);
console.log("TOTAL " + results.length + " PASS " + (results.length - failed.length) + " FAIL " + failed.length);
process.exit(failed.length ? 1 : 0);
