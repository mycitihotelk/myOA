ALTER TABLE users ADD COLUMN can_claim_ot INTEGER NOT NULL DEFAULT 1 CHECK(can_claim_ot IN (0,1));

UPDATE users
SET can_claim_ot = 0
WHERE role IN ('hod', 'hm', 'hr', 'admin', 'superuser')
   OR roles_json LIKE '%"hk_hod"%'
   OR roles_json LIKE '%"fo_hod"%'
   OR roles_json LIKE '%"maint_hod"%'
   OR roles_json LIKE '%"accounts_hod"%'
   OR roles_json LIKE '%"hm"%'
   OR roles_json LIKE '%"hr"%'
   OR roles_json LIKE '%"admin"%'
   OR roles_json LIKE '%"superuser"%';

CREATE TABLE IF NOT EXISTS daily_shift_snapshots (
  uid TEXT NOT NULL REFERENCES users(uid),
  work_date TEXT NOT NULL,
  calendar_code TEXT NOT NULL,
  day_type TEXT NOT NULL,
  shift_code TEXT NOT NULL DEFAULT '',
  leave_type TEXT,
  locked_at TEXT NOT NULL,
  PRIMARY KEY (uid, work_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_shift_snapshots_date ON daily_shift_snapshots(work_date);
