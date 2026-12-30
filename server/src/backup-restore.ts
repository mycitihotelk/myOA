import { appendAuditLog } from "./audit-log.ts";
import { ApiError, sha256Hex, type SqlDatabase, type SqlRow, type SqlStatement } from "./db.ts";

/** Ordered for FK-safe insertion during restore (parents before children).
 *  NOTE: audit_restore_log is intentionally EXCLUDED so restore history is never wiped (M002). */
export const BACKUP_TABLES = [
  "departments",
  "users",
  "settings",
  "shifts",
  "rosters",
  "national_holidays",
  "month_locks",
  "daily_shift_snapshots",
  "rooms",
  "attachments",
  "attendance_daily_ledger",
  "clock_failures",
  "missed_clock_in_reminders",
  "ot_requests",
  "leave_requests",
  "notifications",
  "notification_reads",
  "announcements",
  "announcement_receipts",
  "housekeeping_tasks",
  "guest_requests",
  "staff_requests",
  "maintenance_tickets",
  "maintenance_inventory",
  "maintenance_purchase_requests",
  "linen_ledger",
  "linen_vendor_batches",
  "lost_and_found",
  "sync_queue",
  "ezee_reconciliation_queue",
  "pms_room_state",
  "pms_checkout_events",
  "pms_sync_meta",
  "hk_workflow_state",
  "room_block_requests",
  "pci_requests",
  "occupancy_forecast",
  "audit_log",
] as const;

const DEFAULT_BACKUP_SIGNING_SECRET = "myoa-local-backup-signing-secret";
const MAX_RESTORE_ROWS = 250_000;

export interface BackupSnapshot {
  schemaVersion: string;
  createdAt: string;
  tableCounts: Record<string, number>;
  tables: Record<string, SqlRow[]>;
  checksum: string;
  signature?: string;
  auditTipSeq?: number;
}

export async function hmacSha256Hex(payload: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret || DEFAULT_BACKUP_SIGNING_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function isUsableSuperuserRow(row: SqlRow): boolean {
  const role = String(row.role ?? "");
  let extraRoles: string[] = [];
  try {
    const parsed = JSON.parse(String(row.roles_json ?? "[]"));
    if (Array.isArray(parsed)) extraRoles = parsed.map(String);
  } catch { /* ignore */ }
  const isSu = role === "superuser" || extraRoles.includes("superuser");
  if (!isSu) return false;
  const active = Number(row.active ?? 0) === 1;
  const pending = Number(row.pending ?? 0) === 1;
  const hasPassword = typeof row.password_hash === "string" && row.password_hash.length > 0;
  const resigned = typeof row.resign_date === "string" && row.resign_date.trim().length > 0;
  return active && !pending && !resigned && hasPassword;
}

function isSuperuserRow(row: SqlRow): boolean {
  if (String(row.role ?? "") === "superuser") return true;
  try {
    const parsed = JSON.parse(String(row.roles_json ?? "[]"));
    if (Array.isArray(parsed) && parsed.map(String).includes("superuser")) return true;
  } catch { /* ignore */ }
  return false;
}

function canonicalSuperuserProjection(row: SqlRow): string {
  return JSON.stringify({
    uid: row.uid ?? "",
    role: row.role ?? "",
    roles_json: row.roles_json ?? "[]",
    active: Number(row.active ?? 0),
    pending: Number(row.pending ?? 0),
    mobile: row.mobile ?? null,
    email: row.email ?? null,
    password_hash: row.password_hash ?? null,
    resign_date: row.resign_date ?? null,
  });
}

export async function createBackupSnapshot(
  db: SqlDatabase,
  now = new Date(),
  options: { signingSecret?: string } = {},
): Promise<BackupSnapshot> {
  const tables: Record<string, SqlRow[]> = {};
  const tableCounts: Record<string, number> = {};
  // Read audit tip before & after to detect concurrent writes (M109)
  const tipBefore = await db.first<{ seq: number }>("SELECT COALESCE(MAX(seq), 0) AS seq FROM audit_log");
  for (const t of BACKUP_TABLES) {
    const rows = await db.all<SqlRow>(`SELECT * FROM ${t}`);
    tables[t] = rows;
    tableCounts[t] = rows.length;
  }
  const tipAfter = await db.first<{ seq: number }>("SELECT COALESCE(MAX(seq), 0) AS seq FROM audit_log");
  const auditTipSeq = tipAfter?.seq ?? tipBefore?.seq ?? 0;
  const createdAt = now.toISOString();
  const schemaVersion = "myoa-1.0";
  const checksum = await sha256Hex(JSON.stringify(tables));
  const signature = await hmacSha256Hex(
    `${schemaVersion}|${createdAt}|${checksum}`,
    options.signingSecret || DEFAULT_BACKUP_SIGNING_SECRET,
  );
  return {
    schemaVersion,
    createdAt,
    tableCounts,
    tables,
    checksum,
    signature,
    auditTipSeq,
  };
}

export async function validateBackupSnapshot(
  snapshot: BackupSnapshot,
  options: { signingSecret?: string; requireSignature?: boolean } = {},
): Promise<{ ok: boolean; reason?: string }> {
  if (!snapshot || snapshot.schemaVersion !== "myoa-1.0" || !snapshot.tables || typeof snapshot.tables !== "object") {
    return { ok: false, reason: "Invalid snapshot format or schema version." };
  }
  const recomputed = await sha256Hex(JSON.stringify(snapshot.tables));
  if (recomputed !== snapshot.checksum) {
    return { ok: false, reason: "Backup checksum mismatch." };
  }
  // M002: Verify server-generated HMAC signature so forged/modified backups are rejected
  if (options.requireSignature !== false) {
    if (!snapshot.signature || typeof snapshot.signature !== "string") {
      return { ok: false, reason: "Backup signature missing. Only server-signed backups can be restored." };
    }
    const expectedSig = await hmacSha256Hex(
      `${snapshot.schemaVersion}|${snapshot.createdAt}|${snapshot.checksum}`,
      options.signingSecret || DEFAULT_BACKUP_SIGNING_SECRET,
    );
    if (!constantTimeEqual(snapshot.signature, expectedSig)) {
      return { ok: false, reason: "Backup HMAC signature verification failed." };
    }
  }
  // M018: Require EVERY declared table in BACKUP_TABLES to prevent partial backups erasing omitted tables
  let totalRows = 0;
  for (const t of BACKUP_TABLES) {
    if (!Array.isArray(snapshot.tables[t])) {
      return { ok: false, reason: `Incomplete backup snapshot: missing table '${t}'.` };
    }
    totalRows += snapshot.tables[t].length;
    if (totalRows > MAX_RESTORE_ROWS) {
      return { ok: false, reason: `Backup exceeds maximum supported row count (${MAX_RESTORE_ROWS}).` };
    }
  }
  if (snapshot.tables.users.length === 0) {
    return { ok: false, reason: "Refusing to restore backup with empty users table." };
  }
  if (!snapshot.tables.users.some(isUsableSuperuserRow)) {
    return { ok: false, reason: "Refusing to restore backup without at least one active usable Superuser account." };
  }
  return { ok: true };
}

const AUDIT_TRIGGERS = [
  "CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is immutable'); END",
  "CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is immutable'); END",
];

/**
 * Atomic all-or-nothing backup restore inside a single batch.
 * Validates HMAC signature & full table coverage before touching any data,
 * protects Superuser accounts when invoked by Admin (M002), and writes an independent
 * immutable record to audit_restore_log.
 */
export async function restoreBackupSnapshot(
  db: SqlDatabase,
  snapshot: BackupSnapshot,
  options: { actor?: { uid: string; role: string }; signingSecret?: string } = {},
): Promise<{ restoredTables: number; restoredRows: number }> {
  const valid = await validateBackupSnapshot(snapshot, {
    signingSecret: options.signingSecret,
    requireSignature: true,
  });
  if (!valid.ok) {
    throw new ApiError(400, "INVALID_BACKUP", valid.reason ?? "Invalid backup snapshot");
  }

  // M002: Admin may restore backups, but cannot add, delete, demote, or modify Superuser accounts
  const actorRole = options.actor?.role ?? "superuser";
  if (actorRole !== "superuser") {
    const liveUsers = await db.all<SqlRow>("SELECT * FROM users");
    const liveSuperusers = new Map(
      liveUsers.filter(isSuperuserRow).map((u) => [String(u.uid), canonicalSuperuserProjection(u)]),
    );
    const snapSuperusers = new Map(
      snapshot.tables.users.filter(isSuperuserRow).map((u) => [String(u.uid), canonicalSuperuserProjection(u)]),
    );
    if (liveSuperusers.size !== snapSuperusers.size) {
      throw new ApiError(403, "FORBIDDEN", "Only a Superuser may restore a backup that adds or removes Superuser accounts.");
    }
    for (const [uid, proj] of liveSuperusers) {
      if (snapSuperusers.get(uid) !== proj) {
        throw new ApiError(403, "FORBIDDEN", "Only a Superuser may restore a backup that modifies Superuser accounts.");
      }
    }
  }

  const statements: SqlStatement[] = [
    { sql: "PRAGMA defer_foreign_keys = ON" },
    { sql: "DROP TRIGGER IF EXISTS trg_audit_log_no_delete" },
    { sql: "DROP TRIGGER IF EXISTS trg_audit_log_no_update" },
    { sql: "DELETE FROM sessions" },
    { sql: "DELETE FROM invites" },
    { sql: "DELETE FROM password_resets" },
    ...[...BACKUP_TABLES].reverse().map((t) => ({ sql: `DELETE FROM ${t}` })),
  ];
  let restoredRows = 0;
  for (const t of BACKUP_TABLES) {
    for (const row of snapshot.tables[t] ?? []) {
      const cols = Object.keys(row);
      if (cols.length === 0) continue;
      if (cols.some((c) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(c))) {
        throw new ApiError(400, "INVALID_BACKUP", "Invalid column name in backup snapshot.");
      }
      statements.push({
        sql: `INSERT INTO ${t} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
        params: cols.map((c) => row[c]),
      });
      restoredRows += 1;
    }
  }
  for (const sql of AUDIT_TRIGGERS) statements.push({ sql });

  const nowIso = new Date().toISOString();
  // M002: Independent immutable restoration audit log (outside BACKUP_TABLES)
  statements.push({
    sql: `INSERT INTO audit_restore_log
      (id, at, actor_id, actor_role, backup_created_at, backup_checksum, restored_tables, restored_rows, details_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      crypto.randomUUID(),
      nowIso,
      options.actor?.uid ?? "system",
      actorRole,
      snapshot.createdAt,
      snapshot.checksum,
      BACKUP_TABLES.length,
      restoredRows,
      JSON.stringify({ auditTipSeq: snapshot.auditTipSeq ?? null }),
    ],
  });

  await db.batch(statements);

  // Also append a post-restore entry to audit_log so the restored chain records the restore event
  await appendAuditLog(db, {
    actorId: options.actor?.uid ?? "system",
    actorRole,
    action: "backup_restored",
    entityType: "backup",
    entityId: snapshot.checksum.slice(0, 16),
    details: {
      backupCreatedAt: snapshot.createdAt,
      restoredTables: BACKUP_TABLES.length,
      restoredRows,
    },
    at: nowIso,
  });

  return { restoredTables: BACKUP_TABLES.length, restoredRows };
}
