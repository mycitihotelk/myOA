import { createOpsApp } from "./app.ts";
import { isRigSurfacePath, isTestRigEnabled, resolveServerNow } from "./clock.ts";
import { runCronTick } from "./cron.ts";
import { wrapD1 } from "./db.ts";
import { handleOpsApiRequest, handleTestRigRequest } from "./test-rig-handler.ts";
import type { MyoaEnv } from "./types.ts";

function dbMissing(): Response {
  return new Response(JSON.stringify({ error: "DB_NOT_BOUND", message: "D1 database binding DB is missing." }), {
    status: 500,
    headers: { "content-type": "application/json" },
  });
}

function rigDisabled(): Response {
  return new Response(JSON.stringify({ error: "NOT_FOUND", message: "Not found." }), {
    status: 404,
    headers: { "content-type": "application/json" },
  });
}

export default {
  async fetch(request: Request, env: MyoaEnv): Promise<Response> {
    const url = new URL(request.url);
    const rigOn = isTestRigEnabled(env);
    if (isRigSurfacePath(url.pathname)) {
      if (!rigOn) {
        console.error("test_rig.disabled", url.pathname);
        return rigDisabled();
      }
      try {
        return await handleTestRigRequest(request, env);
      } catch (err) {
        console.error("test_rig.request_failed", err instanceof Error ? err.message : String(err));
        return new Response(JSON.stringify({ error: "INTERNAL_ERROR", message: "Internal server error." }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
    }
    if (!url.pathname.startsWith("/api/") && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    if (!env.DB) {
      return dbMissing();
    }
    const db = wrapD1(env.DB);
    let now: Date;
    try {
      now = await resolveServerNow(env, db);
    } catch (err) {
      console.error("server.clock_resolve_failed", err instanceof Error ? err.message : String(err));
      return new Response(JSON.stringify({ error: "CLOCK_UNAVAILABLE", message: "Server clock could not be resolved." }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    if (rigOn && url.pathname.startsWith("/api/")) {
      try {
        return await handleOpsApiRequest(request, env, db, now, true);
      } catch (err) {
        console.error("test_rig.api_record_failed", err instanceof Error ? err.message : String(err));
        return new Response(JSON.stringify({ error: "INTERNAL_ERROR", message: "Internal server error." }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
    }
    const app = createOpsApp(rigOn ? { now } : {});
    return app.fetch(request, env);
  },

  async scheduled(_event: ScheduledEvent, env: MyoaEnv): Promise<void> {
    if (!env.DB) {
      console.error("cron.db_missing", "scheduled tick skipped because D1 database binding DB is missing");
      return;
    }
    const db = wrapD1(env.DB);
    const now = await resolveServerNow(env, db);
    await runCronTick(db, now);
  },
};
