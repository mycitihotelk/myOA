import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { authenticateSession, loginWithMobile } from "../server/src/auth.ts";
import { createOpsApp } from "../server/src/app.ts";
import { createSqlAdapterFromSqlDatabase } from "../server/src/framework/db.ts";
import { resolveCloudflareRequestContext } from "../server/src/framework/context.ts";
import type { OpsEvent } from "../server/src/framework/event-bus.ts";
import { openTestRigDatabase, resetTestRigDatabase, type TestRigDatabase } from "./db.ts";
import { actionCapture, createRecordingEventBus, RigEventHub } from "./event-hub.ts";
import { captureOpsSnapshot, diffOpsSnapshots, listActiveUsers, type OpsSnapshot } from "./ops-state.ts";
import {
  collectSetCookies,
  isValidSlotId,
  parseSlotPath,
  rewriteCookieHeaderForSlot,
  rewriteSetCookieForLocalHttp,
  slotCookieName,
} from "./slot-session.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const WEB_DIST = path.join(ROOT, "web", "dist");
const PUBLIC_DIR = path.join(__dirname, "public");
const DEFAULT_DB_PATH = path.join(__dirname, ".data", "test-rig.sqlite");
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export interface ActionFeedItem {
  id: string;
  at: string;
  slotId: string | null;
  actorName: string;
  actorRole: string;
  actorDepartment: string;
  method: string;
  endpoint: string;
  status: number;
  events: Array<{ topic: string; actorId: string; idempotencyKey: string }>;
  changes: string[];
  summary: string;
}

export interface TestRigHandle {
  server: http.Server;
  port: number;
  host: string;
  localUrl: string;
  lanUrls: string[];
  dbPath: string;
  close(): Promise<void>;
  reset(): Promise<void>;
}

interface RigRuntime {
  store: TestRigDatabase;
  seedPassword: string;
  snapshotPath?: string;
  hub: RigEventHub;
  feed: ActionFeedItem[];
  mutationChain: Promise<void>;
  dbChain: Promise<void>;
  resetting: boolean;
  cronSecret: string;
  ezeeToken: string;
}

function lanIpv4Addresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === "IPv4" && !item.internal) out.push(item.address);
    }
  }
  return out;
}

function contentTypeFor(filePath: string): string {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".json") || filePath.endsWith(".webmanifest")) return "application/json; charset=utf-8";
  if (filePath.endsWith(".png")) return "image/png";
  if (filePath.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

function sendFile(res: http.ServerResponse, filePath: string, status = 200): void {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.statusCode = 404;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: "NOT_FOUND", message: "File not found" }));
    return;
  }
  res.statusCode = status;
  res.setHeader("content-type", contentTypeFor(filePath));
  res.end(fs.readFileSync(filePath));
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string | string[]> = {}): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

class PayloadTooLargeError extends Error {
  readonly status = 413;
  constructor() {
    super("Request body exceeds the test-rig limit.");
  }
}

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const declared = Number(req.headers["content-length"] || 0);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    req.resume();
    throw new PayloadTooLargeError();
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    size += buf.length;
    if (size > MAX_BODY_BYTES) {
      req.destroy();
      throw new PayloadTooLargeError();
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function enqueueDbWork<T>(runtime: RigRuntime, work: () => Promise<T>): Promise<T> {
  const next = runtime.dbChain.then(work, work);
  runtime.dbChain = next.then(
    () => undefined,
    (err) => {
      console.error("test_rig.db_work_failed", err instanceof Error ? err.message : String(err));
    },
  );
  return next;
}

function requestHeaders(req: http.IncomingMessage, slotId: string | null): Headers {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) headers.set(k, v.join(", "));
    else if (typeof v === "string") headers.set(k, v);
  }
  if (slotId) {
    const cookie = headers.get("cookie") || "";
    headers.set("cookie", rewriteCookieHeaderForSlot(cookie, slotId));
  }
  return headers;
}

function extractTokenFromHeaders(headers: Headers): string {
  const auth = headers.get("authorization") ?? "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const cookie = headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [k, v] = part.trim().split("=");
    if (k === "myoa_session" && v) {
      try {
        return decodeURIComponent(v);
      } catch (err) {
        console.error("test_rig.cookie_decode_failed", err instanceof Error ? err.message : String(err));
        return "";
      }
    }
  }
  return "";
}

async function resolveActor(runtime: RigRuntime, headers: Headers): Promise<{ name: string; role: string; department: string }> {
  const token = extractTokenFromHeaders(headers);
  if (!token) return { name: "Anonymous", role: "", department: "" };
  const session = await authenticateSession(runtime.store.db, token, new Date());
  if (!session) {
    console.error("test_rig.actor_unresolved", "session rejected");
    return { name: "Anonymous", role: "", department: "" };
  }
  return {
    name: session.user.name,
    role: session.user.role,
    department: session.user.department,
  };
}

function mimeOrSpa(urlPath: string): string | null {
  const clean = urlPath.split("?")[0] || "/";
  if (clean === "/" || clean === "/index.html") return path.join(WEB_DIST, "index.html");
  const rel = clean.replace(/^\/+/, "");
  const candidate = path.join(WEB_DIST, rel);
  if (candidate.startsWith(WEB_DIST) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  if (!path.extname(clean)) return path.join(WEB_DIST, "index.html");
  return null;
}

function injectSlotHtml(slotId: string): string {
  const htmlPath = path.join(WEB_DIST, "index.html");
  if (!fs.existsSync(htmlPath)) {
    throw new Error("MyOA web build is missing. Run the web build first.");
  }
  const html = fs.readFileSync(htmlPath, "utf8");
  const boot = `<script>window.__MYOA_API_BASE__=${JSON.stringify("/slot/" + slotId)};window.__MYOA_SLOT_HOTEL_GEO__={lat:3.151217,lng:101.696186,accuracyM:10};</script>`;
  if (html.includes("<script src=\"/app.js\">")) {
    return html.replace("<script src=\"/app.js\">", boot + "<script src=\"/app.js\">");
  }
  return boot + html;
}

async function currentState(runtime: RigRuntime): Promise<{
  inventory: OpsSnapshot;
  workflows: OpsSnapshot;
  users: Awaited<ReturnType<typeof listActiveUsers>>;
  staff: TestRigDatabase["staff"];
  feed: ActionFeedItem[];
}> {
  const snapshot = await captureOpsSnapshot(runtime.store.db);
  const users = await listActiveUsers(runtime.store.db);
  return {
    inventory: snapshot,
    workflows: snapshot,
    users,
    staff: runtime.store.staff,
    feed: runtime.feed.slice(-200),
  };
}

async function proxyOps(
  runtime: RigRuntime,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  apiPath: string,
  slotId: string | null,
  bodyBuf: Buffer,
): Promise<void> {
  const method = (req.method || "GET").toUpperCase();
  const host = req.headers.host || "127.0.0.1";
  const headers = requestHeaders(req, slotId);
  const search = (req.url || "").includes("?") ? "?" + (req.url || "").split("?").slice(1).join("?") : "";
  const fullUrl = "http://" + host + apiPath + search;
  const mutating = MUTATING.has(method);

  const run = async () => {
    const events: OpsEvent[] = [];
    const before = mutating ? await captureOpsSnapshot(runtime.store.db) : null;
    const actorBefore = mutating ? await resolveActor(runtime, headers) : null;
    const webReq = new Request(fullUrl, {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : bodyBuf.length > 0 ? bodyBuf : undefined,
    });
    const eventBus = createRecordingEventBus(runtime.store.db);
    const app = createOpsApp({
      sql: createSqlAdapterFromSqlDatabase(runtime.store.db),
      db: runtime.store.db,
      eventBus,
      resolveContext: resolveCloudflareRequestContext,
      routerEnv: {
        cronSecret: process.env.TEST_RIG_CRON_SECRET || process.env.MYOA_CRON_SECRET || runtime.cronSecret,
        ezeeSyncToken: process.env.TEST_RIG_EZEE_TOKEN || process.env.MYOA_EZEE_TOKEN || runtime.ezeeToken,
      },
    });
    const webRes = await actionCapture.run({ events }, () => app.request(webReq));
    const after = mutating ? await captureOpsSnapshot(runtime.store.db) : null;
    const actorAfter = mutating ? await resolveActor(runtime, headers) : null;
    const actor = actorAfter && actorAfter.name !== "Anonymous" ? actorAfter : actorBefore || { name: "Anonymous", role: "", department: "" };

    res.statusCode = webRes.status;
    webRes.headers.forEach((value, key) => {
      if (key.toLowerCase() === "set-cookie") return;
      res.setHeader(key, value);
    });
    const cookies = collectSetCookies(webRes.headers).map((c) => rewriteSetCookieForLocalHttp(c, slotId));
    if (cookies.length) res.setHeader("set-cookie", cookies);
    const outBuf = Buffer.from(await webRes.arrayBuffer());
    res.end(outBuf);

    let resolvedActor = actor;
    if (apiPath === "/api/auth/login" && webRes.status === 200) {
      try {
        const parsed = JSON.parse(outBuf.toString("utf8")) as { user?: { name?: string; role?: string; department?: string } };
        if (parsed.user?.name) {
          resolvedActor = {
            name: parsed.user.name,
            role: String(parsed.user.role || ""),
            department: String(parsed.user.department || ""),
          };
        }
      } catch (err) {
        console.error("test_rig.login_actor_parse_failed", err instanceof Error ? err.message : String(err));
      }
    }

    if (mutating && before && after) {
      const changes = diffOpsSnapshots(before, after);
      const eventRows = events.map((e) => ({ topic: e.topic, actorId: e.actorId, idempotencyKey: e.idempotencyKey }));
      const item: ActionFeedItem = {
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        slotId,
        actorName: resolvedActor.name,
        actorRole: resolvedActor.role,
        actorDepartment: resolvedActor.department,
        method,
        endpoint: apiPath,
        status: webRes.status,
        events: eventRows,
        changes,
        summary:
          resolvedActor.name +
          (resolvedActor.department ? " (" + resolvedActor.department + ")" : resolvedActor.role ? " (" + resolvedActor.role + ")" : "") +
          " · " +
          method +
          " " +
          apiPath +
          " → " +
          changes.join("; ") +
          (eventRows.length ? "; Event: " + eventRows.map((e) => e.topic).join(", ") : ""),
      };
      runtime.feed.push(item);
      if (runtime.feed.length > 500) runtime.feed.splice(0, runtime.feed.length - 500);
      runtime.hub.broadcast({ type: "action", item, state: await currentState(runtime) });
    }
  };

  if (!mutating) {
    await run();
    return;
  }

  const next = runtime.mutationChain.then(run, run);
  runtime.mutationChain = next.then(
    () => undefined,
    (err) => {
      console.error("test_rig.mutation_failed", err instanceof Error ? err.message : String(err));
    },
  );
  await next;
}

async function handleRigApi(
  runtime: RigRuntime,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  bodyBuf: Buffer,
  lanUrls: string[],
  localUrl: string,
): Promise<void> {
  if (pathname === "/rig-api/stream" && (req.method || "GET") === "GET") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    runtime.hub.add(res);
    req.on("close", () => runtime.hub.remove(res));
    return;
  }

  if (pathname === "/rig-api/state" && (req.method || "GET") === "GET") {
    sendJson(res, 200, {
      ...(await currentState(runtime)),
      localUrl,
      lanUrls,
      seedHint: "Use seeded mobiles with TEST_RIG_SEED_PASSWORD",
    });
    return;
  }

  if (pathname === "/rig-api/staff" && (req.method || "GET") === "GET") {
    sendJson(res, 200, { staff: runtime.store.staff });
    return;
  }

  if (pathname === "/rig-api/reset" && (req.method || "GET") === "POST") {
    try {
      await runtime.mutationChain;
      runtime.store = await resetTestRigDatabase(runtime.store, {
        seedPassword: runtime.seedPassword,
        snapshotPath: runtime.snapshotPath,
      });
      runtime.feed = [];
      const state = await currentState(runtime);
      runtime.hub.broadcast({ type: "reset", state });
      sendJson(res, 200, { ok: true, state });
    } catch (err) {
      console.error("test_rig.reset_failed", err instanceof Error ? err.message : String(err));
      sendJson(res, 500, { error: "RESET_FAILED", message: err instanceof Error ? err.message : "reset failed" });
    }
    return;
  }

  if (pathname === "/rig-api/quick-login" && (req.method || "GET") === "POST") {
    let parsed: { slotId?: string; uid?: string } = {};
    try {
      parsed = bodyBuf.length ? (JSON.parse(bodyBuf.toString("utf8")) as { slotId?: string; uid?: string }) : {};
    } catch (err) {
      sendJson(res, 400, { error: "INVALID_JSON", message: err instanceof Error ? err.message : "invalid json" });
      return;
    }
    const slotId = String(parsed.slotId || "");
    const uid = String(parsed.uid || "");
    if (!isValidSlotId(slotId)) {
      sendJson(res, 400, { error: "INVALID_SLOT_ID", message: "slotId must be 1-32 letters, digits, underscores, or hyphens." });
      return;
    }
    const staff = runtime.store.staff.find((s) => s.uid === uid);
    if (!staff || !staff.mobile) {
      sendJson(res, 400, { error: "INVALID_QUICK_LOGIN", message: "slotId and a seeded uid with a mobile are required." });
      return;
    }
    try {
      const login = await loginWithMobile(runtime.store.db, staff.mobile, runtime.seedPassword, new Date());
      const cookie = rewriteSetCookieForLocalHttp(
        "myoa_session=" + encodeURIComponent(login.token) + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=1209600",
        slotId,
      );
      sendJson(res, 200, { ok: true, user: login.user, cookieName: slotCookieName(slotId) }, { "set-cookie": cookie });
    } catch (err) {
      console.error("test_rig.quick_login_failed", uid, err instanceof Error ? err.message : String(err));
      sendJson(res, 401, { error: "QUICK_LOGIN_FAILED", message: err instanceof Error ? err.message : "login failed" });
    }
    return;
  }

  sendJson(res, 404, { error: "NOT_FOUND", message: "Unknown rig API route" });
}

export async function startTestRig(options: {
  port?: number;
  host?: string;
  dbPath?: string;
  seedPassword?: string;
  snapshotPath?: string;
} = {}): Promise<TestRigHandle> {
  const host = options.host || process.env.TEST_RIG_HOST || "0.0.0.0";
  const requestedPort = options.port ?? Number(process.env.TEST_RIG_PORT || 8788);
  const dbPath = options.dbPath || process.env.TEST_RIG_DB_PATH || DEFAULT_DB_PATH;
  const seedPassword = options.seedPassword || process.env.TEST_RIG_SEED_PASSWORD || "";
  const snapshotPath = options.snapshotPath || process.env.TEST_RIG_SNAPSHOT || undefined;
  if (!snapshotPath && (!seedPassword || seedPassword.length < 8)) {
    throw new Error("Set TEST_RIG_SEED_PASSWORD to at least 8 characters before starting the test rig.");
  }
  if (!fs.existsSync(path.join(WEB_DIST, "index.html"))) {
    throw new Error("web/dist is missing. Build the MyOA web app before starting the test rig.");
  }

  const store = await openTestRigDatabase({ dbPath, seedPassword: seedPassword || "snapshot-unused", snapshotPath });
  const runtime: RigRuntime = {
    store,
    seedPassword,
    snapshotPath,
    hub: new RigEventHub(),
    feed: [],
    mutationChain: Promise.resolve(),
    dbChain: Promise.resolve(),
    resetting: false,
    cronSecret: crypto.randomUUID(),
    ezeeToken: crypto.randomUUID(),
  };

  let localUrl = "";
  let lanUrls: string[] = [];

  const server = http.createServer(async (req, res) => {
    try {
      const hostHeader = req.headers.host || "127.0.0.1";
      const url = new URL(req.url || "/", "http://" + hostHeader);
      const pathname = url.pathname;
      const bodyBuf = req.method === "GET" || req.method === "HEAD" ? Buffer.alloc(0) : await readBody(req);

      if (pathname === "/rig" || pathname === "/rig/" || pathname === "/rig/index.html") {
        sendFile(res, path.join(PUBLIC_DIR, "index.html"));
        return;
      }
      if (pathname.startsWith("/rig/")) {
        const rel = pathname.slice("/rig/".length);
        const filePath = path.join(PUBLIC_DIR, rel);
        if (!filePath.startsWith(PUBLIC_DIR)) {
          sendJson(res, 400, { error: "BAD_PATH", message: "Invalid rig asset path" });
          return;
        }
        sendFile(res, filePath);
        return;
      }
      if (pathname.startsWith("/rig-api/")) {
        if (pathname === "/rig-api/stream") {
          await handleRigApi(runtime, req, res, pathname, bodyBuf, lanUrls, localUrl);
          return;
        }
        if (pathname === "/rig-api/reset" && (req.method || "GET") === "POST") {
          if (runtime.resetting) {
            sendJson(res, 409, { error: "RESET_IN_PROGRESS", message: "A reset is already running." });
            return;
          }
          runtime.resetting = true;
          try {
            await enqueueDbWork(runtime, () => handleRigApi(runtime, req, res, pathname, bodyBuf, lanUrls, localUrl));
          } finally {
            runtime.resetting = false;
          }
          return;
        }
        await enqueueDbWork(runtime, () => handleRigApi(runtime, req, res, pathname, bodyBuf, lanUrls, localUrl));
        return;
      }

      const slot = parseSlotPath(pathname);
      if (slot && "malformed" in slot) {
        sendJson(res, 400, { error: "MALFORMED_SLOT_PATH", message: "Slot path is not valid percent-encoding." });
        return;
      }
      if (slot) {
        if (slot.rest.startsWith("/api/") || slot.rest === "/api") {
          await enqueueDbWork(runtime, () => proxyOps(runtime, req, res, slot.rest, slot.slotId, bodyBuf));
          return;
        }
        if (slot.rest === "/" || slot.rest === "/index.html") {
          res.statusCode = 200;
          res.setHeader("content-type", "text/html; charset=utf-8");
          res.end(injectSlotHtml(slot.slotId));
          return;
        }
        const spa = mimeOrSpa(slot.rest);
        if (spa) {
          sendFile(res, spa);
          return;
        }
        sendJson(res, 404, { error: "NOT_FOUND", message: "Unknown slot path" });
        return;
      }

      if (pathname.startsWith("/api/") || pathname === "/api") {
        await enqueueDbWork(runtime, () => proxyOps(runtime, req, res, pathname, null, bodyBuf));
        return;
      }

      const spa = mimeOrSpa(pathname);
      if (spa) {
        sendFile(res, spa);
        return;
      }
      sendJson(res, 404, { error: "NOT_FOUND", message: "Not found" });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        console.error("test_rig.payload_too_large", err.message);
        if (!res.headersSent) {
          sendJson(res, 413, { error: "PAYLOAD_TOO_LARGE", message: "Request body exceeds the 2 MB test-rig limit." });
        } else {
          res.end();
        }
        return;
      }
      console.error("test_rig.request_failed", err instanceof Error ? err.message : String(err));
      if (!res.headersSent) {
        sendJson(res, 500, { error: "SERVER_ERROR", message: err instanceof Error ? err.message : "error" });
      } else {
        res.end();
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : requestedPort;
  localUrl = "http://localhost:" + port;
  lanUrls = lanIpv4Addresses().map((ip) => "http://" + ip + ":" + port);

  return {
    server,
    port,
    host,
    localUrl,
    lanUrls,
    dbPath,
    reset: async () => {
      await enqueueDbWork(runtime, async () => {
        runtime.store = await resetTestRigDatabase(runtime.store, { seedPassword, snapshotPath });
        runtime.feed = [];
      });
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        runtime.hub.close();
        server.close((err) => {
          runtime.dbChain.then(() => {
            try {
              runtime.store.sqlite.close();
            } catch (closeErr) {
              console.error("test_rig.sqlite_close_failed", closeErr instanceof Error ? closeErr.message : String(closeErr));
            }
            if (err) reject(err);
            else resolve();
          }, (chainErr) => {
            console.error("test_rig.close_wait_failed", chainErr instanceof Error ? chainErr.message : String(chainErr));
            try {
              runtime.store.sqlite.close();
            } catch (closeErr) {
              console.error("test_rig.sqlite_close_failed", closeErr instanceof Error ? closeErr.message : String(closeErr));
            }
            if (err) reject(err);
            else resolve();
          });
        });
      }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const snapshotFlag = process.argv.indexOf("--snapshot");
  const snapshotPath = snapshotFlag >= 0 ? process.argv[snapshotFlag + 1] : undefined;
  startTestRig({ snapshotPath })
    .then((handle) => {
      console.log("MyOA test rig listening on " + handle.localUrl);
      console.log("Workbench: " + handle.localUrl + "/rig");
      if (handle.lanUrls.length === 0) {
        console.error("test_rig.lan_ip_missing", "no non-internal IPv4 address found");
      }
      for (const url of handle.lanUrls) {
        console.log("LAN: " + url + "  workbench " + url + "/rig");
      }
      console.log("SQLite: " + handle.dbPath);
    })
    .catch((err) => {
      console.error("test_rig.start_failed", err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
