CREATE TABLE IF NOT EXISTS test_rig_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  clock_offset_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO test_rig_state (id, clock_offset_ms, updated_at)
VALUES (1, 0, '1970-01-01T00:00:00.000Z');

CREATE TABLE IF NOT EXISTS test_rig_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  simulated_at TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  actor_nickname TEXT NOT NULL,
  slot_id TEXT,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  summary TEXT NOT NULL,
  diff_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_test_rig_events_id ON test_rig_events(id);
