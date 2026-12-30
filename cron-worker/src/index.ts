interface Env {
  /** Base URL of the MyOA server (e.g. https://myoa-server.mycitihotelkl.workers.dev). */
  MYOA_SERVER_URL?: string;
  MYOA_BASE_URL?: string;
  /** Shared secret matching MYOA_CRON_SECRET / CRON_SECRET on the MyOA server. Never log it. */
  MYOA_CRON_SECRET?: string;
  CRON_SECRET?: string;
}

export default {
  async scheduled(_event: unknown, env: Env, _ctx: unknown): Promise<void> {
    const cronSecret = env.MYOA_CRON_SECRET || env.CRON_SECRET;
    if (!cronSecret) {
      console.error("myoa-cron: MYOA_CRON_SECRET is not set");
      return;
    }
    const baseUrl = (env.MYOA_SERVER_URL || env.MYOA_BASE_URL || "https://myoa-server.mycitihotelkl.workers.dev").replace(/\/+$/, "");
    try {
      const res = await fetch(`${baseUrl}/api/cron/tick`, {
        method: "POST",
        headers: { "x-cron-secret": cronSecret },
      });
      let summary = "";
      try {
        const body = (await res.json()) as {
          missedClockIn?: { checked?: number; sent?: number };
          autoClose?: { closedPunches?: number; closedOt?: number };
          otAutoApprove?: { approved?: number };
          birthdays?: { posted?: number };
        };
        summary = ` missed=${body.missedClockIn?.sent ?? 0}/${body.missedClockIn?.checked ?? 0} autoClose=${body.autoClose?.closedPunches ?? 0}p/${body.autoClose?.closedOt ?? 0}ot otAuto=${body.otAutoApprove?.approved ?? 0} bday=${body.birthdays?.posted ?? 0}`;
      } catch {
        /* non-JSON body */
      }
      console.log(`myoa-cron: status=${res.status}${summary}`);
    } catch (err) {
      console.error("myoa-cron: request failed", err instanceof Error ? err.message : "error");
    }
  },
};
