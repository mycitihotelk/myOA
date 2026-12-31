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
import type { OpsEventBus } from "./framework/event-bus.ts";
import { corsHeaders, type RouterEnv } from "./router.ts";
import type { MyoaEnv, SessionUser, UserRecord } from "./types.ts";

export interface OpsAppDeps {
  sql?: SqlAdapter;
  db?: SqlDatabase;
  eventBus?: OpsEventBus;
  resolveContext?: ResolveContext;
  routerEnv?: RouterEnv;
  now?: Date;
}

export function jsonResponse(request: Request, data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...corsHeaders(request) },
  });
}

export function csvResponse(request: Request, body: string, filename: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      ...corsHeaders(request),
    },
  });
}

export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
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

export function resolveSql(deps: OpsAppDeps, env: MyoaEnv | undefined): { sql: SqlAdapter; db: SqlDatabase } {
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

export async function requireStaffActor(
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
