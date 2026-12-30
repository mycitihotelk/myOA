import { runCronTick } from "./cron.ts";
import { wrapD1 } from "./db.ts";
import { handleRequest } from "./router.ts";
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
    const db = wrapD1(env.DB);
    return handleRequest(db, request, {
      cronSecret: env.MYOA_CRON_SECRET || env.CRON_SECRET,
      ezeeSyncToken: env.EZEE_SYNC_TOKEN,
      backupSigningSecret: env.MYOA_BACKUP_SECRET || env.MYOA_CRON_SECRET || env.CRON_SECRET,
      revenueDb: env.REVENUE_DB ? wrapD1(env.REVENUE_DB) : undefined,
    });
  },

  async scheduled(_event: ScheduledEvent, env: MyoaEnv): Promise<void> {
    if (!env.DB) return;
    const db = wrapD1(env.DB);
    await runCronTick(db);
  },
};
