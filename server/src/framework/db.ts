import type { SqlDatabase, SqlRow, SqlStatement } from "../db.ts";

export interface SqlAdapter {
  query<T = SqlRow>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = SqlRow>(sql: string, params?: unknown[]): Promise<T | null>;
  execute(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  batch(statements: SqlStatement[]): Promise<{ changes: number }>;
}

function bindParams(params: unknown[] = []): unknown[] {
  return params.map((value) => (value === undefined ? null : value));
}

function assertD1Success(result: { success?: boolean; error?: string } | null | undefined, action: string): void {
  if (!result || result.success !== true) {
    const detail = result?.error ? String(result.error) : "missing D1 result";
    throw new Error(`D1 ${action} failed: ${detail}`);
  }
}

export function createD1SqlAdapter(db: D1Database): SqlAdapter {
  return {
    async query<T = SqlRow>(sql: string, params: unknown[] = []): Promise<T[]> {
      const result = await db.prepare(sql).bind(...bindParams(params)).all<T>();
      assertD1Success(result, "query");
      return result.results ?? [];
    },
    async queryOne<T = SqlRow>(sql: string, params: unknown[] = []): Promise<T | null> {
      const result = await db.prepare(sql).bind(...bindParams(params)).all<T>();
      assertD1Success(result, "queryOne");
      const rows = result.results ?? [];
      return rows[0] ?? null;
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
      const result = await db.prepare(sql).bind(...bindParams(params)).run();
      assertD1Success(result, "execute");
      return { changes: Number(result.meta?.changes ?? 0) };
    },
    async batch(statements: SqlStatement[]): Promise<{ changes: number }> {
      if (!statements.length) {
        console.error("sql_adapter.batch_skipped", "no statements");
        return { changes: 0 };
      }
      const results = await db.batch(statements.map((statement) => db.prepare(statement.sql).bind(...bindParams(statement.params ?? []))));
      if (!Array.isArray(results) || results.length !== statements.length) {
        throw new Error("D1 batch failed: unexpected result length");
      }
      let changes = 0;
      for (const result of results) {
        assertD1Success(result, "batch");
        changes += Number(result.meta?.changes ?? 0);
      }
      return { changes };
    },
  };
}

export function createSqlAdapterFromSqlDatabase(db: SqlDatabase): SqlAdapter {
  return {
    async query<T = SqlRow>(sql: string, params: unknown[] = []): Promise<T[]> {
      return db.all<T>(sql, bindParams(params));
    },
    async queryOne<T = SqlRow>(sql: string, params: unknown[] = []): Promise<T | null> {
      return db.first<T>(sql, bindParams(params));
    },
    async execute(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
      return db.run(sql, bindParams(params));
    },
    async batch(statements: SqlStatement[]): Promise<{ changes: number }> {
      if (!statements.length) {
        console.error("sql_adapter.batch_skipped", "no statements");
        return { changes: 0 };
      }
      await db.batch(statements.map((statement) => ({ sql: statement.sql, params: bindParams(statement.params ?? []) })));
      return { changes: statements.length };
    },
  };
}

export function createSqlDatabaseFromAdapter(sql: SqlAdapter): SqlDatabase {
  return {
    async all<T = SqlRow>(query: string, params: unknown[] = []): Promise<T[]> {
      return sql.query<T>(query, params);
    },
    async first<T = SqlRow>(query: string, params: unknown[] = []): Promise<T | null> {
      return sql.queryOne<T>(query, params);
    },
    async run(query: string, params: unknown[] = []): Promise<{ changes: number }> {
      return sql.execute(query, params);
    },
    async exec(query: string): Promise<void> {
      await sql.execute(query);
    },
    async batch(statements: SqlStatement[]): Promise<void> {
      await sql.batch(statements);
    },
  };
}
