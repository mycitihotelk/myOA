interface Env {
  MYOA_SERVER?: Fetcher;
  MYOA_SERVER_URL?: string;
  MYOA_BASE_URL?: string;
  MYOA_CRON_SECRET?: string;
  CRON_SECRET?: string;
}

const DEFAULT_SERVER_URL = "https://myoa-server.mycitihotelkl.workers.dev";
const ERROR_BODY_SNIPPET_LIMIT = 200;

function tickUrl(env: Env): string {
  const baseUrl = (env.MYOA_SERVER_URL || env.MYOA_BASE_URL || DEFAULT_SERVER_URL).replace(/\/+$/, "");
  return `${baseUrl}/api/cron/tick`;
}

async function readBodySnippet(res: Response): Promise<string> {
  try {
    const text = await res.text();
    return text.slice(0, ERROR_BODY_SNIPPET_LIMIT);
  } catch (err) {
    const message = err instanceof Error ? err.message : "error";
    console.error(`myoa-cron: failed to read response body: ${message}`);
    return "";
  }
}

export default {
  async scheduled(_event: unknown, env: Env, _ctx: unknown): Promise<void> {
    const cronSecret = env.MYOA_CRON_SECRET || env.CRON_SECRET;
    if (!cronSecret) {
      console.error("myoa-cron: MYOA_CRON_SECRET is not set");
      throw new Error("cron tick failed: MYOA_CRON_SECRET is not set");
    }

    const url = tickUrl(env);
    const init: RequestInit = {
      method: "POST",
      headers: { "x-cron-secret": cronSecret },
    };

    let res: Response;
    try {
      if (env.MYOA_SERVER) {
        res = await env.MYOA_SERVER.fetch(url, init);
      } else {
        console.error("myoa-cron: MYOA_SERVER binding is unset; falling back to global fetch");
        res = await fetch(url, init);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "error";
      console.error(`myoa-cron: request failed: ${message}`);
      throw err instanceof Error ? err : new Error(`cron tick failed: ${message}`);
    }

    if (!res.ok) {
      const snippet = await readBodySnippet(res);
      console.error(`myoa-cron: tick failed status=${res.status} body=${snippet}`);
      throw new Error(`cron tick failed: HTTP ${res.status} ${snippet}`.trim());
    }

    let summary = "";
    try {
      const body = (await res.json()) as {
        missedClockIn?: { checked?: number; sent?: number };
        autoClose?: { closedPunches?: number; closedOt?: number };
        otAutoApprove?: { approved?: number };
        birthdays?: { posted?: number };
      };
      summary = ` missed=${body.missedClockIn?.sent ?? 0}/${body.missedClockIn?.checked ?? 0} autoClose=${body.autoClose?.closedPunches ?? 0}p/${body.autoClose?.closedOt ?? 0}ot otAuto=${body.otAutoApprove?.approved ?? 0} bday=${body.birthdays?.posted ?? 0}`;
    } catch (err) {
      const message = err instanceof Error ? err.message : "error";
      console.error(`myoa-cron: tick succeeded but response JSON was unreadable: ${message}`);
    }
    console.log(`myoa-cron: status=${res.status}${summary}`);
  },
};
