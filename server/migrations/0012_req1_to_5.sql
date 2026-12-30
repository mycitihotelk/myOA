-- GR-108: early clock-out reason, EOT reminder cadence, DND/Refused housekeeping task statuses.
ALTER TABLE attendance_daily_ledger ADD COLUMN early_out_reason TEXT;
ALTER TABLE ot_requests ADD COLUMN eot_last_reminder_at TEXT;

CREATE TABLE housekeeping_tasks_new (
  id TEXT PRIMARY KEY,
  room_number TEXT NOT NULL REFERENCES rooms(room_number),
  task_type TEXT NOT NULL CHECK(task_type IN ('checkout','stayover','deep_clean','inspection','turndown')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','claimed','in_progress','completed','inspected','redo','dnd','refused')),
  claimed_by TEXT REFERENCES users(uid),
  claimed_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  inspected_by TEXT REFERENCES users(uid),
  inspected_at TEXT,
  photo_r2_key TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expected_finish_at TEXT
);
INSERT INTO housekeeping_tasks_new (id, room_number, task_type, status, claimed_by, claimed_at, started_at, completed_at, inspected_by, inspected_at, photo_r2_key, version, created_at, updated_at, expected_finish_at) SELECT id, room_number, task_type, status, claimed_by, claimed_at, started_at, completed_at, inspected_by, inspected_at, photo_r2_key, version, created_at, updated_at, expected_finish_at FROM housekeeping_tasks;
DROP TABLE housekeeping_tasks;
ALTER TABLE housekeeping_tasks_new RENAME TO housekeeping_tasks;
CREATE INDEX IF NOT EXISTS idx_hk_tasks_room_created ON housekeeping_tasks(room_number, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_hk_tasks_active_room ON housekeeping_tasks(room_number, status);
