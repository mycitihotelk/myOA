-- Carry-forward leave, statutory entitlements, past-leave deletion and year-end negative leave settlements.
ALTER TABLE users ADD COLUMN al_carry_forward REAL NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN al_carry_forward_year INTEGER;

CREATE TABLE IF NOT EXISTS leave_carry_forward_requests (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  from_year INTEGER NOT NULL,
  to_year INTEGER NOT NULL,
  requested_days REAL NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_hm' CHECK(status IN ('pending_hm','approved','rejected')),
  requested_by TEXT NOT NULL,
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_leave_cf_one_pending ON leave_carry_forward_requests(uid, to_year) WHERE status = 'pending_hm';

CREATE TABLE IF NOT EXISTS leave_deletion_requests (
  id TEXT PRIMARY KEY,
  leave_id TEXT NOT NULL,
  uid TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_hm' CHECK(status IN ('pending_hm','approved','rejected')),
  requested_by TEXT NOT NULL,
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_leave_del_one_pending ON leave_deletion_requests(leave_id) WHERE status = 'pending_hm';

CREATE TABLE IF NOT EXISTS leave_year_end_settlements (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  closing_year INTEGER NOT NULL,
  option TEXT NOT NULL CHECK(option IN ('work_extra_days','salary_deduct','deduct_next_year')),
  days_settled REAL NOT NULL CHECK(days_settled > 0),
  note TEXT NOT NULL DEFAULT '',
  settled_by TEXT NOT NULL,
  settled_at TEXT NOT NULL,
  UNIQUE(uid, closing_year)
);

INSERT OR IGNORE INTO settings (key, value_json, updated_by, updated_at)
VALUES ('labor_law_leave_entitlements', '{"MC":14,"HOSP":60,"ML":98,"PL":7,"CL":3}', NULL, '2026-12-29T00:00:00.000Z');
