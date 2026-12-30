INSERT OR IGNORE INTO departments (id, name, active, created_at, updated_at)
VALUES
  ('Housekeeping', 'Housekeeping', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('Front Office', 'Front Office', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('Maintenance', 'Maintenance', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('Management', 'Management', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('HR', 'HR', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('Accounts', 'Accounts', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

CREATE TABLE IF NOT EXISTS staff_requests (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL,
  department_id TEXT,
  room_or_area TEXT NOT NULL,
  details TEXT NOT NULL,
  urgent INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_by TEXT,
  decision_comment TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_staff_requests_department_id ON staff_requests(department_id);
CREATE INDEX IF NOT EXISTS idx_staff_requests_requester_id ON staff_requests(requester_id);
CREATE INDEX IF NOT EXISTS idx_staff_requests_status ON staff_requests(status);
CREATE INDEX IF NOT EXISTS idx_staff_requests_created_at ON staff_requests(created_at);
