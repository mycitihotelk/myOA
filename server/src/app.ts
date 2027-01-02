import { Hono } from "hono";
import { ApiError, wrapD1 } from "./db.ts";
import { createDefaultOpsEventBus } from "./framework/event-bus.ts";
import { jsonResponse, readJsonObject, requireStaffActor, resolveSql, type OpsAppDeps } from "./ops-app-helpers.ts";
import { mountOpsModuleRoutes } from "./ops-http.ts";
import { mountWorkforceRoutes } from "./workforce-http.ts";
import { handleRequest, type RouterEnv } from "./router.ts";
import { createStaffRequest, decideStaffRequest, listStaffRequests } from "./staff-requests.ts";
import type { MyoaEnv } from "./types.ts";

export type { OpsAppDeps };

interface OpsBindings {
  Bindings: MyoaEnv;
}

function routerEnvFromWorker(env: MyoaEnv | undefined, override?: RouterEnv): RouterEnv {
  if (override) return override;
  if (!env) return {};
  return {
    cronSecret: env.MYOA_CRON_SECRET || env.CRON_SECRET,
    ezeeSyncToken: env.EZEE_SYNC_TOKEN,
    backupSigningSecret: env.MYOA_BACKUP_SECRET || env.MYOA_CRON_SECRET || env.CRON_SECRET,
    revenueDb: env.REVENUE_DB ? wrapD1(env.REVENUE_DB) : undefined,
    vapidPublicKey: env.VAPID_PUBLIC_KEY,
    vapidPrivateKey: env.VAPID_PRIVATE_KEY,
  };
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

  mountOpsModuleRoutes(app, deps);
  mountWorkforceRoutes(app, deps);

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
