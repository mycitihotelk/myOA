import { Hono } from "hono";
import { authenticateSession, toSessionUser } from "./auth.ts";
import { ApiError, wrapD1, type SqlDatabase } from "./db.ts";
import {
  extractSessionToken,
  resolveCloudflareRequestContext,
  type RequestContext,
  type ResolveContext,
} from "./framework/context.ts";
import {
  createD1SqlAdapter,
  createSqlAdapterFromSqlDatabase,
  createSqlDatabaseFromAdapter,
  type SqlAdapter,
} from "./framework/db.ts";
import { createDefaultOpsEventBus, type OpsEventBus } from "./framework/event-bus.ts";
import { corsHeaders, handleRequest, type RouterEnv } from "./router.ts";
import { createStaffRequest, decideStaffRequest, listStaffRequests } from "./staff-requests.ts";
import type { MyoaEnv, SessionUser, UserRecord } from "./types.ts";

export interface OpsAppDeps {
  sql?: SqlAdapter;
  db?: SqlDatabase;
  eventBus?: OpsEventBus;
  resolveContext?: ResolveContext;
  routerEnv?: RouterEnv;
  now?: Date;
}

interface OpsBindings {
  Bindings: MyoaEnv;
}

function jsonResponse(request: Request, data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...corsHeaders(request) },
  });
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiError(400, "INVALID_JSON", "Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function routerEnvFromWorker(env: MyoaEnv | undefined, override?: RouterEnv): RouterEnv {
  if (override) return override;
  if (!env) return {};
  return {
    cronSecret: env.MYOA_CRON_SECRET || env.CRON_SECRET,
    ezeeSyncToken: env.EZEE_SYNC_TOKEN,
    backupSigningSecret: env.MYOA_BACKUP_SECRET || env.MYOA_CRON_SECRET || env.CRON_SECRET,
    revenueDb: env.REVENUE_DB ? wrapD1(env.REVENUE_DB) : undefined,
  };
}

function resolveSql(deps: OpsAppDeps, env: MyoaEnv | undefined): { sql: SqlAdapter; db: SqlDatabase } {
  if (deps.sql && deps.db) return { sql: deps.sql, db: deps.db };
  if (deps.sql) return { sql: deps.sql, db: createSqlDatabaseFromAdapter(deps.sql) };
  if (deps.db) return { sql: createSqlAdapterFromSqlDatabase(deps.db), db: deps.db };
  if (env?.DB) {
    const db = wrapD1(env.DB);
    return { sql: createD1SqlAdapter(env.DB), db };
  }
  throw new ApiError(500, "DB_NOT_BOUND", "D1 database binding DB is missing.");
}

async function loadActor(db: SqlDatabase, ctx: RequestContext): Promise<SessionUser> {
  const user = await db.first<UserRecord>("SELECT * FROM users WHERE uid = ?", [ctx.userId]);
  if (!user) {
    throw new ApiError(401, "UNAUTHORIZED", "Authenticated user record was not found.");
  }
  const actor = toSessionUser(user);
  if (ctx.department) actor.department = ctx.department as SessionUser["department"];
  return actor;
}

async function requireStaffActor(
  request: Request,
  deps: OpsAppDeps,
  sql: SqlAdapter,
  db: SqlDatabase,
  now: Date,
): Promise<{ ctx: RequestContext; actor: SessionUser }> {
  const resolveContext = deps.resolveContext ?? resolveCloudflareRequestContext;
  const ctx = await resolveContext({ request, sql, db, now });
  if (!ctx || !ctx.userId) {
    throw new ApiError(401, "UNAUTHORIZED", "Authentication required.");
  }
  if (!deps.resolveContext) {
    const token = extractSessionToken(request);
    const session = await authenticateSession(db, token, now);
    if (!session) throw new ApiError(401, "UNAUTHORIZED", "Authentication required.");
    if (session.user.mustChangePassword) {
      throw new ApiError(403, "MUST_CHANGE_PASSWORD", "You must change your password before accessing other endpoints.");
    }
    return { ctx, actor: session.user };
  }
  const actor = await loadActor(db, ctx);
  if (actor.mustChangePassword) {
    throw new ApiError(403, "MUST_CHANGE_PASSWORD", "You must change your password before accessing other endpoints.");
  }
  return { ctx, actor };
}

export function createOpsApp(deps: OpsAppDeps = {}) {
  const app = new Hono<OpsBindings>();

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      return jsonResponse(c.req.raw, { error: err.code, message: err.message, ...(err.details ?? {}) }, err.status);
    }
    console.error("ops_app.unhandled_error", err instanceof Error ? err.message : String(err));
    return jsonResponse(c.req.raw, { error: "INTERNAL_ERROR", message: "Internal server error." }, 500);
  });

  app.get("/api/health", (c) => {
    const now = deps.now ?? new Date();
    return jsonResponse(c.req.raw, { ok: true, service: "myoa-server", timestamp: now.toISOString() });
  });

  app.get("/api/staff-requests", async (c) => {
    const now = deps.now ?? new Date();
    const { sql, db } = resolveSql(deps, c.env);
    const { ctx, actor } = await requireStaffActor(c.req.raw, deps, sql, db, now);
    return jsonResponse(c.req.raw, { staffRequests: await listStaffRequests(sql, ctx, actor) });
  });

  app.post("/api/staff-requests", async (c) => {
    const now = deps.now ?? new Date();
    const { sql, db } = resolveSql(deps, c.env);
    const { ctx, actor } = await requireStaffActor(c.req.raw, deps, sql, db, now);
    const body = await readJsonObject(c.req.raw);
    const eventBus = deps.eventBus ?? createDefaultOpsEventBus({ db });
    const staffRequest = await createStaffRequest(sql, ctx, eventBus, actor, body, now);
    return jsonResponse(c.req.raw, { staffRequest }, 201);
  });

  app.post("/api/staff-requests/:id/decide", async (c) => {
    const now = deps.now ?? new Date();
    const { sql, db } = resolveSql(deps, c.env);
    const { ctx, actor } = await requireStaffActor(c.req.raw, deps, sql, db, now);
    const body = await readJsonObject(c.req.raw);
    const eventBus = deps.eventBus ?? createDefaultOpsEventBus({ db });
    const staffRequest = await decideStaffRequest(sql, ctx, eventBus, actor, decodeURIComponent(c.req.param("id")), body, now);
    return jsonResponse(c.req.raw, { staffRequest });
  });

  const fallback = async (c: { req: { raw: Request }; env: MyoaEnv }) => {
    const request = c.req.raw;
    const url = new URL(request.url);
    const env = c.env;
    if (!url.pathname.startsWith("/api/") && env?.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    const { db } = resolveSql(deps, env);
    return handleRequest(db, request, routerEnvFromWorker(env, deps.routerEnv), deps.now ?? new Date());
  };

  app.all("*", fallback);
  app.notFound(fallback);

  return app;
}
