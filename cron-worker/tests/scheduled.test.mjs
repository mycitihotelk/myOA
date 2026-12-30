import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import worker from "../src/index.ts";

const TICK_URL = "https://myoa-server.example.test/api/cron/tick";
const SECRET = "unit-test-cron-secret";

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function headerValue(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === "function") return headers.get(name);
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : undefined;
}

describe("myoa-cron-worker scheduled tick", () => {
  let originalFetch;
  let globalFetchCalls;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    globalFetchCalls = [];
    globalThis.fetch = async (input, init) => {
      globalFetchCalls.push({ input, init });
      return jsonResponse(599, { error: "global fetch should not succeed this tick" });
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("invokes MYOA_SERVER with POST /api/cron/tick and the secret header", async () => {
    const bindingCalls = [];
    const env = {
      MYOA_CRON_SECRET: SECRET,
      MYOA_SERVER_URL: "https://myoa-server.example.test",
      MYOA_SERVER: {
        fetch: async (input, init) => {
          bindingCalls.push({ input, init });
          return jsonResponse(200, {
            missedClockIn: { checked: 1, sent: 0 },
            autoClose: { closedPunches: 0, closedOt: 0 },
            otAutoApprove: { approved: 0 },
            birthdays: { posted: 0 },
          });
        },
      },
    };

    await worker.scheduled({}, env, {});

    assert.equal(bindingCalls.length, 1);
    assert.equal(String(bindingCalls[0].input), TICK_URL);
    assert.equal(bindingCalls[0].init?.method, "POST");
    assert.equal(headerValue(bindingCalls[0].init?.headers, "x-cron-secret"), SECRET);
    assert.equal(globalFetchCalls.length, 0);
  });

  it("rejects scheduled() when the tick returns HTTP 404", async () => {
    const env = {
      MYOA_CRON_SECRET: SECRET,
      MYOA_SERVER_URL: "https://myoa-server.example.test",
      MYOA_SERVER: {
        fetch: async () => new Response("error code: 1042", { status: 404 }),
      },
    };

    await assert.rejects(() => worker.scheduled({}, env, {}), (err) => {
      assert.equal(err instanceof Error, true);
      assert.match(String(err.message), /cron tick failed: HTTP 404/);
      return true;
    });
  });

  it("rejects scheduled() when the tick returns HTTP 500", async () => {
    const env = {
      MYOA_CRON_SECRET: SECRET,
      MYOA_SERVER_URL: "https://myoa-server.example.test",
      MYOA_SERVER: {
        fetch: async () => jsonResponse(500, { error: "boom" }),
      },
    };

    await assert.rejects(() => worker.scheduled({}, env, {}), (err) => {
      assert.equal(err instanceof Error, true);
      assert.match(String(err.message), /cron tick failed: HTTP 500/);
      return true;
    });
  });

  it("resolves cleanly when the tick returns HTTP 200", async () => {
    const env = {
      MYOA_CRON_SECRET: SECRET,
      MYOA_SERVER_URL: "https://myoa-server.example.test",
      MYOA_SERVER: {
        fetch: async () =>
          jsonResponse(200, {
            missedClockIn: { checked: 2, sent: 1 },
            autoClose: { closedPunches: 0, closedOt: 0 },
            otAutoApprove: { approved: 0 },
            birthdays: { posted: 0 },
          }),
      },
    };

    await worker.scheduled({}, env, {});
  });

  it("rethrows network errors from the service binding", async () => {
    const env = {
      MYOA_CRON_SECRET: SECRET,
      MYOA_SERVER_URL: "https://myoa-server.example.test",
      MYOA_SERVER: {
        fetch: async () => {
          throw new Error("binding unavailable");
        },
      },
    };

    await assert.rejects(() => worker.scheduled({}, env, {}), (err) => {
      assert.equal(err instanceof Error, true);
      assert.match(String(err.message), /binding unavailable/);
      return true;
    });
  });

  it("rejects scheduled() when the cron secret is missing", async () => {
    const env = {
      MYOA_SERVER_URL: "https://myoa-server.example.test",
      MYOA_SERVER: {
        fetch: async () => jsonResponse(200, { ok: true }),
      },
    };

    await assert.rejects(() => worker.scheduled({}, env, {}), (err) => {
      assert.equal(err instanceof Error, true);
      assert.match(String(err.message), /MYOA_CRON_SECRET is not set/);
      return true;
    });
    assert.equal(globalFetchCalls.length, 0);
  });

  it("falls back to global fetch only when MYOA_SERVER is unbound", async () => {
    globalThis.fetch = async (input, init) => {
      globalFetchCalls.push({ input, init });
      return jsonResponse(200, { ok: true });
    };
    const env = {
      MYOA_CRON_SECRET: SECRET,
      MYOA_SERVER_URL: "https://myoa-server.example.test",
    };

    await worker.scheduled({}, env, {});

    assert.equal(globalFetchCalls.length, 1);
    assert.equal(String(globalFetchCalls[0].input), TICK_URL);
    assert.equal(globalFetchCalls[0].init?.method, "POST");
    assert.equal(headerValue(globalFetchCalls[0].init?.headers, "x-cron-secret"), SECRET);
  });
});
