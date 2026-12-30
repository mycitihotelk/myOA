-- Wave 1 Codex Hardening: audit chain uniqueness, independent restore log,
-- login throttling, durable PMS checkout events, sync metadata, notification reads, and indexes.

-- M019: Prevent audit hash-chain forks at the database level across concurrent Workers.
-- Live audit_log already contains one historical fork (seq 387/388, 2026-12-28 19:36 MYT, both pointing at seq 386),
-- and audit_log is immutable, so a UNIQUE index cannot be built without rewriting history. This BEFORE INSERT
-- trigger enforces the same rule for every new row (rejecting any prev_hash already used) while leaving history intact.
CREATE INDEX IF NOT EXISTS idx_audit_log_prev_hash ON audit_log(prev_hash);

CREATE TRIGGER IF NOT EXISTS trg_audit_log_prev_hash_unique
BEFORE INSERT ON audit_log
WHEN EXISTS (SELECT 1 FROM audit_log WHERE prev_hash = NEW.prev_hash)
 AND NOT (
   -- Permit restoring only the two exact historical entries that formed the pre-0010 fork.
   NEW.prev_hash = '46c72756b1ef2f0c8c7841e35dce390d3ac6bf12affc870b1f663b865e855406'
   AND (
     (NEW.id = 'b5c26ad7-f032-4031-a3cb-0f4b2e28a08b' AND NEW.entry_hash = 'd55268c96cfacd36c79981faceb04b6c15db1042e927a12ac25b8ab71bd2eb19')
     OR
     (NEW.id = '26e6401f-60ca-43a3-9346-684ec27136fe' AND NEW.entry_hash = '12ac56e9b9265786dae336b6c7eb03c67139c29e5d7043cd905dc95c41cc59ba')
   )
 )
BEGIN
  SELECT RAISE(ABORT, 'UNIQUE constraint failed: audit_log.prev_hash');
END;

-- M002: Independent backup restoration audit trail (never wiped by backup restore)
CREATE TABLE IF NOT EXISTS audit_restore_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  backup_created_at TEXT NOT NULL,
  backup_checksum TEXT NOT NULL,
  restored_tables INTEGER NOT NULL,
  restored_rows INTEGER NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TRIGGER IF NOT EXISTS trg_audit_restore_log_no_update
BEFORE UPDATE ON audit_restore_log
BEGIN
  SELECT RAISE(ABORT, 'audit_restore_log is immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_restore_log_no_delete
BEFORE DELETE ON audit_restore_log
BEGIN
  SELECT RAISE(ABORT, 'audit_restore_log is immutable');
END;

-- M098: Application-level login throttling
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  window_start TEXT NOT NULL,
  locked_until TEXT,
  updated_at TEXT NOT NULL
);

-- M003 / M090: Durable PMS checkout events & deferred checkout tracking
CREATE TABLE IF NOT EXISTS pms_checkout_events (
  id TEXT PRIMARY KEY,
  room_number TEXT NOT NULL REFERENCES rooms(room_number),
  departed_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','dispatched','deferred','completed','superseded')),
  task_id TEXT,
  reason TEXT NOT NULL DEFAULT '',
  detected_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(room_number, departed_key)
);
CREATE INDEX IF NOT EXISTS idx_pms_checkout_events_status ON pms_checkout_events(status, room_number);

-- M040 / M265 / M132: PMS sync ordering, freshness & forecast revision metadata
CREATE TABLE IF NOT EXISTS pms_sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- M157: Persist read state for derived notifications
CREATE TABLE IF NOT EXISTS notification_reads (
  uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  notification_id TEXT NOT NULL,
  read_at TEXT NOT NULL,
  PRIMARY KEY (uid, notification_id)
);

-- M155 / M152 / M240: Performance & cleanup indexes
CREATE INDEX IF NOT EXISTS idx_hk_tasks_room_created ON housekeeping_tasks(room_number, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_hk_tasks_active_room ON housekeeping_tasks(room_number, status);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_ot_requests_uid_date ON ot_requests(uid, work_date);
CREATE INDEX IF NOT EXISTS idx_leave_requests_uid_dates ON leave_requests(uid, start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_attendance_date_uid ON attendance_daily_ledger(work_date, uid);
