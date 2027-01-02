import { createOpsApp } from "./app.ts";
import { authenticateSession, createSession, toSessionUser } from "./auth.ts";
import {
  advanceClockOffsetMs,
  CLOCK_ADVANCE_MAX_MINUTES,
  CLOCK_ADVANCE_MIN_MINUTES,
  clockPayload,
  readClockOffsetMs,
  resetClockOffsetMs,
  resolveServerNow,
} from "./clock.ts";
import { runCronTick, type CronTickResult } from "./cron.ts";
import { wrapD1, type SqlDatabase } from "./db.ts";
import { extractSessionToken } from "./framework/context.ts";
import { hasRole } from "./rbac.ts";
import {
  captureOpsSnapshot,
  diffOpsSnapshots,
  listActiveUsers,
  type OpsSnapshot,
} from "./test-rig-snapshot.ts";
import {
  collectSetCookies,
  injectSlotHtml,
  isValidSlotId,
  parseSlotPath,
  rewriteCookieHeaderForSlot,
  rewriteSetCookieForSlot,
  slotCookieName,
} from "./test-rig-slot.ts";
import { checkGuidedStep, GUIDED_STEPS, isGuidedStepId } from "./test-rig-guided.ts";
import { TEST_RIG_HTML, TEST_RIG_JS } from "./test-rig-ui.ts";
import { preferredStaffName, type MyoaEnv, type SessionUser, type UserRecord } from "./types.ts";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const EVENT_CAP = 200;

export interface RigEventRow {
  id: number;
  simulatedAt: string;
  actorName: string;
  actorRole: string;
  actorNickname: string;
  slotId: string | null;
  method: string;
  path: string;
  status: number;
  summary: string;
  changes: string[];
}

function json(data: unknown, status = 200, extra?: Headers): Response {
  const headers = extra ?? new Headers();
  if (!headers.has("content-type")) headers.set("content-type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(data), { status, headers });
}

function notFound(): Response {
  return json({ error: "NOT_FOUND", message: "Not found." }, 404);
}

function badRequest(code: string, message: string): Response {
  return json({ error: code, message }, 400);
}

async function readJson(request: Request): Promise<Record<string, unknown> | Response> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch (err) {
    console.error("test_rig.invalid_json", err instanceof Error ? err.message : String(err));
    return json({ error: "INVALID_JSON", message: "Request body must be valid JSON." }, 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return json({ error: "INVALID_JSON", message: "Request body must be a JSON object." }, 400);
  }
  return parsed as Record<string, unknown>;
}

function isRigManager(user: SessionUser): boolean {
  return hasRole(user, "hm") || hasRole(user, "admin") || hasRole(user, "superuser");
}

function canResetOps(user: SessionUser): boolean {
  return hasRole(user, "hm") || hasRole(user, "superuser");
}

async function requireRigActor(
  request: Request,
  db: SqlDatabase,
  now: Date,
): Promise<{ user: SessionUser } | Response> {
  const token = extractSessionToken(request);
  if (!token) {
    console.error("test_rig.unauthenticated", "missing session token");
    return json({ error: "UNAUTHORIZED", message: "Authentication required." }, 401);
  }
  const session = await authenticateSession(db, token, now);
  if (!session) {
    console.error("test_rig.unauthenticated", "session rejected");
    return json({ error: "UNAUTHORIZED", message: "Authentication required." }, 401);
  }
  return { user: session.user };
}

async function requireRigManager(
  request: Request,
  db: SqlDatabase,
  now: Date,
): Promise<{ user: SessionUser } | Response> {
  const actor = await requireRigActor(request, db, now);
  if (actor instanceof Response) return actor;
  if (!isRigManager(actor.user)) {
    console.error("test_rig.forbidden", actor.user.uid, actor.user.role);
    return json({ error: "FORBIDDEN", message: "Hotel Manager, Admin, or Superuser access is required." }, 403);
  }
  return actor;
}

async function resolveActorLabel(
  db: SqlDatabase,
  request: Request,
  now: Date,
): Promise<{ name: string; role: string; nickname: string }> {
  const token = extractSessionToken(request);
  if (!token) return { name: "Anonymous", role: "", nickname: "Anonymous" };
  const session = await authenticateSession(db, token, now);
  if (!session) {
    console.error("test_rig.actor_unresolved", "session rejected");
    return { name: "Anonymous", role: "", nickname: "Anonymous" };
  }
  return {
    name: session.user.name,
    role: session.user.role,
    nickname: preferredStaffName(session.user) || session.user.name,
  };
}

async function appendRigEvent(
  db: SqlDatabase,
  row: Omit<RigEventRow, "id">,
): Promise<void> {
  const inserted = await db.run(
    `INSERT INTO test_rig_events
      (simulated_at, actor_name, actor_role, actor_nickname, slot_id, method, path, status, summary, diff_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.simulatedAt,
      row.actorName,
      row.actorRole,
      row.actorNickname,
      row.slotId,
      row.method,
      row.path,
      row.status,
      row.summary,
      JSON.stringify(row.changes),
    ],
  );
  if (inserted.changes !== 1) {
    console.error("test_rig.event_insert_failed", row.method, row.path);
    throw new Error("Failed to record the test-rig action");
  }
  const trimmed = await db.run(
    "DELETE FROM test_rig_events WHERE id NOT IN (SELECT id FROM test_rig_events ORDER BY id DESC LIMIT ?)",
    [EVENT_CAP],
  );
  if (trimmed.changes < 0) {
    console.error("test_rig.event_trim_failed", "unexpected negative change count");
    throw new Error("Failed to trim the test-rig action feed");
  }
}

async function listRigEvents(db: SqlDatabase, afterId: number | null): Promise<RigEventRow[]> {
  const rows = afterId && afterId > 0
    ? await db.all<{
        id: number;
        simulated_at: string;
        actor_name: string;
        actor_role: string;
        actor_nickname: string;
        slot_id: string | null;
        method: string;
        path: string;
        status: number;
        summary: string;
        diff_json: string;
      }>(
        `SELECT id, simulated_at, actor_name, actor_role, actor_nickname, slot_id, method, path, status, summary, diff_json
         FROM test_rig_events WHERE id > ? ORDER BY id ASC LIMIT ?`,
        [afterId, EVENT_CAP],
      )
    : await db.all<{
        id: number;
        simulated_at: string;
        actor_name: string;
        actor_role: string;
        actor_nickname: string;
        slot_id: string | null;
        method: string;
        path: string;
        status: number;
        summary: string;
        diff_json: string;
      }>(
        `SELECT id, simulated_at, actor_name, actor_role, actor_nickname, slot_id, method, path, status, summary, diff_json
         FROM test_rig_events ORDER BY id DESC LIMIT ?`,
        [EVENT_CAP],
      );
  const mapped = rows.map((r) => {
    let changes: string[] = [];
    try {
      const parsed = JSON.parse(r.diff_json) as unknown;
      changes = Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
    } catch (err) {
      console.error("test_rig.event_diff_invalid", r.id, err instanceof Error ? err.message : String(err));
    }
    return {
      id: r.id,
      simulatedAt: r.simulated_at,
      actorName: r.actor_name,
      actorRole: r.actor_role,
      actorNickname: r.actor_nickname,
      slotId: r.slot_id,
      method: r.method,
      path: r.path,
      status: r.status,
      summary: r.summary,
      changes,
    };
  });
  return afterId && afterId > 0 ? mapped : mapped.reverse();
}

function rewriteSlotResponse(response: Response, slotId: string | null): Response {
  if (!slotId) return response;
  const headers = new Headers();
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") return;
    headers.append(key, value);
  });
  for (const cookie of collectSetCookies(response.headers)) {
    headers.append("set-cookie", rewriteSetCookieForSlot(cookie, slotId));
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function rewriteSlotRequest(request: Request, slotId: string, restPath: string): Request {
  const url = new URL(request.url);
  url.pathname = restPath;
  const headers = new Headers(request.headers);
  const cookie = headers.get("cookie") || "";
  headers.set("cookie", rewriteCookieHeaderForSlot(cookie, slotId));
  const method = request.method.toUpperCase();
  const init: RequestInit = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    init.body = request.body;
    (init as RequestInit & { duplex?: string }).duplex = "half";
  }
  return new Request(url.toString(), init);
}

async function serveSlotHtml(env: MyoaEnv, slotId: string, request: Request): Promise<Response> {
  let html = "";
  if (env.ASSETS) {
    const assetRes = await env.ASSETS.fetch(new Request(new URL("/index.html", request.url).toString()));
    if (!assetRes.ok) {
      console.error("test_rig.slot_html_missing", assetRes.status);
      html = "<!DOCTYPE html><html><body><div id=\"root\"></div><script src=\"/app.js\"></script></body></html>";
    } else {
      html = await assetRes.text();
    }
  } else {
    console.error("test_rig.assets_unbound", "ASSETS binding missing; serving fallback slot HTML");
    html = "<!DOCTYPE html><html><body><div id=\"root\"></div><script src=\"/app.js\"></script></body></html>";
  }
  return new Response(injectSlotHtml(html, slotId), {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

async function dispatchOps(
  request: Request,
  env: MyoaEnv,
  now: Date,
): Promise<Response> {
  const app = createOpsApp({ now });
  return app.fetch(request, env);
}

async function recordMutation(options: {
  db: SqlDatabase;
  request: Request;
  env: MyoaEnv;
  now: Date;
  slotId: string | null;
  path: string;
}): Promise<Response> {
  const method = options.request.method.toUpperCase();
  const mutating = MUTATING.has(method);
  let before: OpsSnapshot | null = null;
  if (mutating) {
    before = await captureOpsSnapshot(options.db, options.now);
  }
  const actorBefore = mutating ? await resolveActorLabel(options.db, options.request, options.now) : null;
  const response = await dispatchOps(options.request, options.env, options.now);
  if (!mutating) return rewriteSlotResponse(response, options.slotId);

  const after = await captureOpsSnapshot(options.db, options.now);
  const actorAfter = await resolveActorLabel(options.db, options.request, options.now);
  let actor = actorAfter.nickname !== "Anonymous" ? actorAfter : actorBefore || actorAfter;
  if (options.path === "/api/auth/login" && response.status === 200) {
    try {
      const cloned = response.clone();
      const parsed = (await cloned.json()) as { user?: { name?: string; nickname?: string; role?: string } };
      if (parsed.user?.name) {
        actor = {
          name: parsed.user.name,
          role: String(parsed.user.role || ""),
          nickname: String(parsed.user.nickname || parsed.user.name),
        };
      }
    } catch (err) {
      console.error("test_rig.login_actor_parse_failed", err instanceof Error ? err.message : String(err));
    }
  }
  const changes = before ? diffOpsSnapshots(before, after) : ["Snapshot unavailable"];
  const summary =
    actor.nickname +
    " · " +
    method +
    " " +
    options.path +
    " → " +
    changes.join("; ");
  await appendRigEvent(options.db, {
    simulatedAt: options.now.toISOString(),
    actorName: actor.name,
    actorRole: actor.role,
    actorNickname: actor.nickname,
    slotId: options.slotId,
    method,
    path: options.path,
    status: response.status,
    summary,
    changes,
  });
  return rewriteSlotResponse(response, options.slotId);
}

async function currentClock(db: SqlDatabase): Promise<ReturnType<typeof clockPayload>> {
  const offsetMs = await readClockOffsetMs(db);
  return clockPayload(new Date(), offsetMs);
}

async function handleClockPost(request: Request, db: SqlDatabase, now: Date): Promise<Response> {
  const manager = await requireRigManager(request, db, now);
  if (manager instanceof Response) return manager;
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const action = String(body.action || "");
  if (action === "reset") {
    await resetClockOffsetMs(db, new Date().toISOString());
    const clock = await currentClock(db);
    await appendRigEvent(db, {
      simulatedAt: clock.simulatedNowIso,
      actorName: manager.user.name,
      actorRole: manager.user.role,
      actorNickname: preferredStaffName(manager.user) || manager.user.name,
      slotId: null,
      method: "POST",
      path: "/rig-api/clock",
      status: 200,
      summary: (preferredStaffName(manager.user) || manager.user.name) + " reset the simulated clock to now",
      changes: ["Clock offset → 0"],
    });
    return json({ ok: true, clock });
  }
  if (action !== "advance") {
    return badRequest("INVALID_CLOCK_ACTION", "action must be advance or reset.");
  }
  const minutes = Number(body.minutes);
  if (!Number.isInteger(minutes) || minutes < CLOCK_ADVANCE_MIN_MINUTES || minutes > CLOCK_ADVANCE_MAX_MINUTES) {
    return badRequest("INVALID_CLOCK_MINUTES", "minutes must be an integer from -10080 to 10080.");
  }
  const offsetMs = await advanceClockOffsetMs(db, minutes * 60000, new Date().toISOString());
  const simulatedNow = new Date(Date.now() + offsetMs);
  let scheduler: CronTickResult | null = null;
  if (minutes > 0) {
    scheduler = await runCronTick(db, simulatedNow);
  } else {
    console.error("test_rig.scheduler_skipped", "clock advance minutes was not positive", minutes);
  }
  const clock = clockPayload(new Date(), offsetMs);
  const closed = scheduler?.autoClose?.closedPunches ?? 0;
  const closedOt = scheduler?.autoClose?.closedOt ?? 0;
  const changes = [
    "Clock advanced by " + minutes + " minutes",
    "Auto clock-outs: " + closed,
    "Auto OT clock-outs: " + closedOt,
  ];
  if (scheduler?.errors) {
    changes.push("Scheduler errors: " + Object.keys(scheduler.errors).join(", "));
  }
  await appendRigEvent(db, {
    simulatedAt: clock.simulatedNowIso,
    actorName: manager.user.name,
    actorRole: manager.user.role,
    actorNickname: preferredStaffName(manager.user) || manager.user.name,
    slotId: null,
    method: "POST",
    path: "/rig-api/clock",
    status: 200,
    summary: (preferredStaffName(manager.user) || manager.user.name) + " advanced the simulated clock by " + minutes + " minutes",
    changes,
  });
  return json({ ok: true, clock, scheduler });
}

async function resetOperationalState(db: SqlDatabase, nowIso: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const wipe = async (label: string, sql: string) => {
    const res = await db.run(sql);
    counts[label] = res.changes;
  };
  await wipe("housekeepingTasks", "DELETE FROM housekeeping_tasks");
  await wipe("guestRequests", "DELETE FROM guest_requests");
  await wipe("staffRequests", "DELETE FROM staff_requests");
  await wipe("maintenanceTickets", "DELETE FROM maintenance_tickets");
  await wipe("pciRequests", "DELETE FROM pci_requests");
  await wipe("attendance", "DELETE FROM attendance_daily_ledger");
  await wipe("clockFailures", "DELETE FROM clock_failures");
  await wipe("events", "DELETE FROM test_rig_events");
  const workflow = await db.first<{ state_json: string; version: number }>(
    "SELECT state_json, version FROM hk_workflow_state WHERE id = ? AND tenant_id = ?",
    ["current", "myciti"],
  );
  if (!workflow) {
    console.error("test_rig.reset_ops_workflow_missing", "hk_workflow_state current row not found");
    counts.workflow = 0;
  } else {
    try {
      const doc = JSON.parse(workflow.state_json) as Record<string, unknown>;
      doc.queue = [];
      doc.topUpDuties = {};
      doc.topUpReassignmentNotices = [];
      const updated = await db.run(
        "UPDATE hk_workflow_state SET state_json = ?, version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ? AND version = ?",
        [JSON.stringify(doc), nowIso, "current", "myciti", workflow.version],
      );
      if (updated.changes !== 1) {
        console.error("test_rig.reset_ops_workflow_conflict", "hk_workflow_state version changed during reset");
        throw new Error("Could not reset workflow state because it changed concurrently.");
      }
      counts.workflow = 1;
    } catch (err) {
      if (err instanceof Error && err.message.includes("concurrently")) throw err;
      console.error("test_rig.reset_ops_workflow_invalid", err instanceof Error ? err.message : String(err));
      throw new Error("Workflow state JSON is invalid.");
    }
  }
  await resetClockOffsetMs(db, nowIso);
  counts.clock = 1;
  return counts;
}

export async function handleTestRigRequest(request: Request, env: MyoaEnv): Promise<Response> {
  if (!env.DB) {
    return json({ error: "DB_NOT_BOUND", message: "D1 database binding DB is missing." }, 500);
  }
  const db = wrapD1(env.DB);
  const url = new URL(request.url);
  const pathname = url.pathname;
  const now = await resolveServerNow(env, db);

  if (pathname === "/rig" || pathname === "/rig/" || pathname === "/rig/index.html") {
    return new Response(TEST_RIG_HTML, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    });
  }
  if (pathname === "/rig/rig.js") {
    return new Response(TEST_RIG_JS, {
      status: 200,
      headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store" },
    });
  }
  if (pathname.startsWith("/rig/")) {
    return notFound();
  }

  if (pathname === "/rig-api/clock" && request.method === "GET") {
    const manager = await requireRigManager(request, db, now);
    if (manager instanceof Response) return manager;
    return json(await currentClock(db));
  }
  if (pathname === "/rig-api/clock" && request.method === "POST") {
    return handleClockPost(request, db, now);
  }
  if (pathname === "/rig-api/staff" && request.method === "GET") {
    const manager = await requireRigManager(request, db, now);
    if (manager instanceof Response) return manager;
    return json({ staff: await listActiveUsers(db) });
  }
  if (pathname === "/rig-api/events" && request.method === "GET") {
    const manager = await requireRigManager(request, db, now);
    if (manager instanceof Response) return manager;
    const afterRaw = url.searchParams.get("afterId");
    const afterId = afterRaw ? Number(afterRaw) : null;
    if (afterRaw && (!Number.isInteger(afterId) || (afterId ?? 0) < 0)) {
      return badRequest("INVALID_AFTER_ID", "afterId must be a non-negative integer.");
    }
    const events = await listRigEvents(db, afterId);
    return json({ events, lastEventId: events.length ? events[events.length - 1].id : afterId || 0 });
  }
  if (pathname === "/rig-api/guided-steps" && request.method === "GET") {
    const manager = await requireRigManager(request, db, now);
    if (manager instanceof Response) return manager;
    return json({ ok: true, steps: GUIDED_STEPS });
  }
  if (pathname === "/rig-api/check-step" && request.method === "GET") {
    const manager = await requireRigManager(request, db, now);
    if (manager instanceof Response) return manager;
    const step = String(url.searchParams.get("step") || "").trim();
    if (!step || !isGuidedStepId(step)) {
      console.error("test_rig.check_step_unknown", step || "(empty)");
      return badRequest("UNKNOWN_STEP", "step must be a known guided test step id.");
    }
    try {
      return json(await checkGuidedStep(db, step, now));
    } catch (err) {
      console.error("test_rig.check_step_failed", step, err instanceof Error ? err.message : String(err));
      return json({ error: "CHECK_STEP_FAILED", message: "Guided step check failed." }, 500);
    }
  }
  if (pathname === "/rig-api/state" && request.method === "GET") {
    const manager = await requireRigManager(request, db, now);
    if (manager instanceof Response) return manager;
    const afterRaw = url.searchParams.get("afterId");
    const afterId = afterRaw ? Number(afterRaw) : null;
    if (afterRaw && (!Number.isInteger(afterId) || (afterId ?? 0) < 0)) {
      return badRequest("INVALID_AFTER_ID", "afterId must be a non-negative integer.");
    }
    const snapshot = await captureOpsSnapshot(db, now);
    const staff = await listActiveUsers(db);
    const feed = await listRigEvents(db, afterId);
    const latest = await db.first<{ id: number }>("SELECT id FROM test_rig_events ORDER BY id DESC LIMIT 1");
    const lastEventId = latest?.id ?? afterId ?? 0;
    return json({
      clock: await currentClock(db),
      inventory: snapshot,
      workflows: snapshot,
      staff,
      feed,
      lastEventId,
      incremental: Boolean(afterId && afterId > 0),
    });
  }
  if (pathname === "/rig-api/quick-login" && request.method === "POST") {
    const manager = await requireRigManager(request, db, now);
    if (manager instanceof Response) return manager;
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const slotId = String(body.slotId || "");
    const uid = String(body.uid || "");
    if (!isValidSlotId(slotId)) {
      return badRequest("INVALID_SLOT_ID", "slotId must be 1-32 letters, digits, underscores, or hyphens.");
    }
    const row = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [uid]);
    if (!row || row.active !== 1) {
      console.error("test_rig.quick_login_user_missing", uid);
      return badRequest("INVALID_QUICK_LOGIN", "uid must be an active staff account.");
    }
    const session = await createSession(db, row.uid, now);
    const user = toSessionUser(row);
    const cookie =
      slotCookieName(slotId) +
      "=" +
      encodeURIComponent(session.token) +
      "; Path=/slot/" +
      slotId +
      "; HttpOnly; SameSite=Lax; Secure; Max-Age=1209600";
    await appendRigEvent(db, {
      simulatedAt: now.toISOString(),
      actorName: manager.user.name,
      actorRole: manager.user.role,
      actorNickname: preferredStaffName(manager.user) || manager.user.name,
      slotId,
      method: "POST",
      path: "/rig-api/quick-login",
      status: 200,
      summary: (preferredStaffName(manager.user) || manager.user.name) + " signed slot " + slotId + " in as " + preferredStaffName(user),
      changes: ["Slot " + slotId + " session → " + preferredStaffName(user)],
    });
    return json(
      { ok: true, user, cookieName: slotCookieName(slotId) },
      200,
      new Headers({ "content-type": "application/json; charset=utf-8", "set-cookie": cookie }),
    );
  }
  if (pathname === "/rig-api/clear-feed" && request.method === "POST") {
    const manager = await requireRigManager(request, db, now);
    if (manager instanceof Response) return manager;
    const cleared = await db.run("DELETE FROM test_rig_events");
    return json({ ok: true, cleared: cleared.changes });
  }
  if (pathname === "/rig-api/reset-ops" && request.method === "POST") {
    const actor = await requireRigActor(request, db, now);
    if (actor instanceof Response) return actor;
    if (!canResetOps(actor.user)) {
      console.error("test_rig.reset_ops_forbidden", actor.user.uid, actor.user.role);
      return json({ error: "FORBIDDEN", message: "Hotel Manager or Superuser access is required." }, 403);
    }
    const counts = await resetOperationalState(db, now.toISOString());
    return json({ ok: true, counts, clock: await currentClock(db) });
  }
  if (pathname.startsWith("/rig-api/")) {
    return notFound();
  }

  const slot = parseSlotPath(pathname);
  if (slot.kind === "malformed" || slot.kind === "invalid") {
    return badRequest("INVALID_SLOT_ID", "slotId must be 1-32 letters, digits, underscores, or hyphens.");
  }
  if (slot.kind === "slot") {
    if (slot.rest.startsWith("/api/") || slot.rest === "/api") {
      const rewritten = rewriteSlotRequest(request, slot.slotId, slot.rest);
      return recordMutation({
        db,
        request: rewritten,
        env,
        now,
        slotId: slot.slotId,
        path: slot.rest,
      });
    }
    if (slot.rest === "/" || slot.rest === "/index.html" || !slot.rest.includes(".")) {
      return serveSlotHtml(env, slot.slotId, request);
    }
    if (env.ASSETS) {
      const assetUrl = new URL(request.url);
      assetUrl.pathname = slot.rest;
      return env.ASSETS.fetch(new Request(assetUrl.toString(), request));
    }
    console.error("test_rig.slot_asset_unbound", slot.rest);
    return notFound();
  }

  return notFound();
}

export async function handleOpsApiRequest(
  request: Request,
  env: MyoaEnv,
  db: SqlDatabase,
  now: Date,
  recordEvents: boolean,
): Promise<Response> {
  const url = new URL(request.url);
  if (!recordEvents) {
    return dispatchOps(request, env, now);
  }
  return recordMutation({
    db,
    request,
    env,
    now,
    slotId: null,
    path: url.pathname,
  });
}
