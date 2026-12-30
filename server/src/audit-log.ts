import { sha256Hex, type SqlDatabase, type SqlStatement } from "./db.ts";

export const GENESIS_HASH = "0".repeat(64);
const MAX_AUDIT_RETRIES = 8;

export interface AuditLogInput {
  actorId: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  details?: Record<string, unknown>;
  at?: string;
}

export interface AuditLogRow {
  seq: number;
  id: string;
  at: string;
  actor_id: string;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id: string;
  details_json: string;
  prev_hash: string;
  entry_hash: string;
}

function canonicalPayload(entry: {
  id: string;
  at: string;
  actor_id: string;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id: string;
  details_json: string;
  prev_hash: string;
}): string {
  return JSON.stringify([
    entry.id,
    entry.at,
    entry.actor_id,
    entry.actor_role,
    entry.action,
    entry.entity_type,
    entry.entity_id,
    entry.details_json,
    entry.prev_hash,
  ]);
}

function isPrevHashCollision(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return msg.includes("UNIQUE") && (msg.includes("prev_hash") || msg.includes("idx_audit_log_prev_hash") || msg.includes("audit_log"));
}

const auditQueues = new WeakMap<SqlDatabase, Promise<unknown>>();

async function withAuditQueue<T>(db: SqlDatabase, fn: () => Promise<T>): Promise<T> {
  const prev = auditQueues.get(db) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  auditQueues.set(db, prev.then(() => next, () => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function buildAuditStatements(
  db: SqlDatabase,
  inputs: AuditLogInput[],
): Promise<{ statements: SqlStatement[]; ids: string[] }> {
  const last = await db.first<{ entry_hash: string }>(
    "SELECT entry_hash FROM audit_log ORDER BY seq DESC LIMIT 1",
  );
  let prev_hash = last?.entry_hash ?? GENESIS_HASH;
  const statements: SqlStatement[] = [];
  const ids: string[] = [];

  for (const input of inputs) {
    const id = crypto.randomUUID();
    const at = input.at ?? new Date().toISOString();
    const details_json = JSON.stringify(input.details ?? {});
    const entry_hash = await sha256Hex(
      canonicalPayload({
        id,
        at,
        actor_id: input.actorId,
        actor_role: input.actorRole,
        action: input.action,
        entity_type: input.entityType,
        entity_id: input.entityId,
        details_json,
        prev_hash,
      }),
    );
    statements.push({
      sql: `INSERT INTO audit_log
        (id, at, actor_id, actor_role, action, entity_type, entity_id, details_json, prev_hash, entry_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        id,
        at,
        input.actorId,
        input.actorRole,
        input.action,
        input.entityType,
        input.entityId,
        details_json,
        prev_hash,
        entry_hash,
      ],
    });
    ids.push(id);
    prev_hash = entry_hash;
  }
  return { statements, ids };
}

/**
 * Appends an audit entry with both in-process serialization and DB-level UNIQUE(prev_hash)
 * optimistic retry so concurrent Workers can never fork the hash chain (M019).
 */
export async function appendAuditLog(
  db: SqlDatabase,
  input: AuditLogInput,
): Promise<AuditLogRow> {
  return withAuditQueue(db, async () => {
    for (let attempt = 0; attempt < MAX_AUDIT_RETRIES; attempt++) {
      const { statements, ids } = await buildAuditStatements(db, [input]);
      try {
        await db.run(statements[0].sql, statements[0].params);
        const inserted = await db.first<AuditLogRow>(
          "SELECT * FROM audit_log WHERE id = ?",
          [ids[0]],
        );
        if (!inserted) throw new Error("Failed to read back inserted audit_log row");
        return inserted;
      } catch (err) {
        if (isPrevHashCollision(err) && attempt < MAX_AUDIT_RETRIES - 1) continue;
        throw err;
      }
    }
    throw new Error("Audit log append exceeded retry limit");
  });
}

/**
 * Commits business mutation statements and their audit entries in a single atomic DB batch (M020),
 * retrying cleanly if a concurrent Worker appended to audit_log first (M019).
 */
export async function batchWithAudit(
  db: SqlDatabase,
  statements: SqlStatement[],
  auditInputs: AuditLogInput | AuditLogInput[],
): Promise<void> {
  const list = Array.isArray(auditInputs) ? auditInputs : [auditInputs];
  return withAuditQueue(db, async () => {
    for (let attempt = 0; attempt < MAX_AUDIT_RETRIES; attempt++) {
      const { statements: auditStmts } = await buildAuditStatements(db, list);
      try {
        await db.batch([...statements, ...auditStmts]);
        return;
      } catch (err) {
        if (isPrevHashCollision(err) && attempt < MAX_AUDIT_RETRIES - 1) continue;
        throw err;
      }
    }
    throw new Error("Atomic batchWithAudit exceeded retry limit");
  });
}

export interface AuditChainVerification {
  ok: boolean;
  totalEntries: number;
  brokenAtSeq: number | null;
  reason: string | null;
}

/**
 * Verifies the audit hash chain in bounded memory pages (M111).
 */
export async function verifyAuditChain(
  db: SqlDatabase,
  options: { pageSize?: number; fromSeq?: number; toSeq?: number } = {},
): Promise<AuditChainVerification> {
  const pageSize = Math.max(50, Math.min(2000, options.pageSize ?? 500));
  const fromSeq = options.fromSeq ?? 0;
  const toSeq = options.toSeq ?? Number.MAX_SAFE_INTEGER;

  let expectedPrev = GENESIS_HASH;
  if (fromSeq > 1) {
    const prior = await db.first<{ entry_hash: string }>(
      "SELECT entry_hash FROM audit_log WHERE seq < ? ORDER BY seq DESC LIMIT 1",
      [fromSeq],
    );
    if (prior) expectedPrev = prior.entry_hash;
  }

  let cursor = fromSeq > 0 ? fromSeq - 1 : 0;
  let totalEntries = 0;

  while (true) {
    const rows = await db.all<AuditLogRow>(
      "SELECT * FROM audit_log WHERE seq > ? AND seq <= ? ORDER BY seq ASC LIMIT ?",
      [cursor, toSeq, pageSize],
    );
    if (rows.length === 0) break;

    for (const row of rows) {
      totalEntries += 1;
      if (row.prev_hash !== expectedPrev) {
        return {
          ok: false,
          totalEntries,
          brokenAtSeq: row.seq,
          reason: `prev_hash mismatch at seq ${row.seq}`,
        };
      }
      const recomputed = await sha256Hex(
        canonicalPayload({
          id: row.id,
          at: row.at,
          actor_id: row.actor_id,
          actor_role: row.actor_role,
          action: row.action,
          entity_type: row.entity_type,
          entity_id: row.entity_id,
          details_json: row.details_json,
          prev_hash: row.prev_hash,
        }),
      );
      if (recomputed !== row.entry_hash) {
        return {
          ok: false,
          totalEntries,
          brokenAtSeq: row.seq,
          reason: `entry_hash mismatch at seq ${row.seq}`,
        };
      }
      expectedPrev = row.entry_hash;
      cursor = row.seq;
    }
    if (rows.length < pageSize) break;
  }

  return {
    ok: true,
    totalEntries,
    brokenAtSeq: null,
    reason: null,
  };
}
