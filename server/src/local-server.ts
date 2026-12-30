import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { SqlDatabase, SqlRow, SqlStatement } from "./db.ts";
import { createOpsApp } from "./app.ts";
import { createSqlAdapterFromSqlDatabase } from "./framework/db.ts";
import type { RouterEnv } from "./router.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, "..", "migrations");
// Apply every migration file in migrations/ sequentially in sorted order (mirrors wrangler d1 migrations apply).

export function createSqliteAdapter(sqlite: DatabaseSync): SqlDatabase {
  return {
    async all<T = SqlRow>(sql: string, params: unknown[] = []): Promise<T[]> {
      const stmt = sqlite.prepare(sql);
      return stmt.all(...(params as never[])).map((row) => ({ ...(row as Record<string, unknown>) }) as T);
    },
    async first<T = SqlRow>(sql: string, params: unknown[] = []): Promise<T | null> {
      const stmt = sqlite.prepare(sql);
      const row = stmt.get(...(params as never[]));
      return row ? ({ ...(row as Record<string, unknown>) } as T) : null;
    },
    async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
      const stmt = sqlite.prepare(sql);
      const res = stmt.run(...(params as never[]));
      return { changes: Number(res.changes ?? 0) };
    },
    async exec(sql: string): Promise<void> {
      sqlite.exec(sql);
    },
    async batch(statements: SqlStatement[]): Promise<void> {
      if (!statements.length) return;
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        for (const s of statements) sqlite.prepare(s.sql).run(...((s.params ?? []) as never[]));
        sqlite.exec("COMMIT");
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

export function openMigratedSqlite(dbPath = ":memory:"): { sqlite: DatabaseSync; db: SqlDatabase } {
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  for (const file of migrationFiles) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    sqlite.exec(sql);
  }
  return { sqlite, db: createSqliteAdapter(sqlite) };
}

export interface LocalServerHandle {
  server: http.Server;
  port: number;
  baseUrl: string;
  db: SqlDatabase;
  sqlite: DatabaseSync;
  close(): Promise<void>;
}

export async function startLocalServer(options: {
  port?: number;
  dbPath?: string;
  existing?: { sqlite: DatabaseSync; db: SqlDatabase };
  env?: RouterEnv;
} = {}): Promise<LocalServerHandle> {
  const { sqlite, db } = options.existing ?? openMigratedSqlite(options.dbPath ?? ":memory:");
  const env: RouterEnv = options.env ?? {
    cronSecret: process.env.MYOA_CRON_SECRET || "local-dev-cron-secret",
    ezeeSyncToken: process.env.MYOA_EZEE_TOKEN || "local-dev-ezee-token",
  };

  const server = http.createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      }
      const bodyBuf = Buffer.concat(chunks);
      const host = req.headers.host || "127.0.0.1";
      const fullUrl = `http://${host}${req.url || "/"}`;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) headers.set(k, v.join(", "));
        else if (typeof v === "string") headers.set(k, v);
      }
      const method = req.method || "GET";
      const webReq = new Request(fullUrl, {
        method,
        headers,
        body: method === "GET" || method === "HEAD" ? undefined : bodyBuf.length > 0 ? bodyBuf : undefined,
      });

      const app = createOpsApp({ sql: createSqlAdapterFromSqlDatabase(db), db, routerEnv: env });
      const webRes = await app.request(webReq);
      res.statusCode = webRes.status;
      webRes.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      const outBuf = Buffer.from(await webRes.arrayBuffer());
      res.end(outBuf);
    } catch (err) {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "SERVER_ERROR", message: err instanceof Error ? err.message : "error" }));
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : options.port ?? 8787;

  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    db,
    sqlite,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (!options.existing) sqlite.close();
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}

// Run standalone when executed directly (npm run dev)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8787);
  const dbPath = process.env.MYOA_DB_PATH || path.resolve(__dirname, "..", "myoa-local.sqlite");
  startLocalServer({ port, dbPath }).then((handle) => {
    console.log(`MyOA local server listening on ${handle.baseUrl} (SQLite: ${dbPath})`);
  });
}
