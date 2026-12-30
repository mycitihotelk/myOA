import { createOpsApp } from "./app.ts";
import { runCronTick } from "./cron.ts";
import { wrapD1 } from "./db.ts";
import type { MyoaEnv } from "./types.ts";

export default {
  async fetch(request: Request, env: MyoaEnv): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/") && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    if (!env.DB) {
      return new Response(JSON.stringify({ error: "DB_NOT_BOUND", message: "D1 database binding DB is missing." }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    const app = createOpsApp();
    return app.fetch(request, env);
  },

  async scheduled(_event: ScheduledEvent, env: MyoaEnv): Promise<void> {
    if (!env.DB) return;
    const db = wrapD1(env.DB);
    await runCronTick(db);
  },
};
