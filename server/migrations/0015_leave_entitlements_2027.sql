ALTER TABLE users ADD COLUMN gender TEXT NOT NULL DEFAULT '' CHECK(gender IN ('','female','male'));
ALTER TABLE users ADD COLUMN maternity_entitlement REAL NOT NULL DEFAULT 98;
ALTER TABLE users ADD COLUMN paternity_entitlement REAL NOT NULL DEFAULT 7;
ALTER TABLE users ADD COLUMN compassionate_entitlement REAL NOT NULL DEFAULT 3;
ALTER TABLE users ADD COLUMN marriage_entitlement REAL NOT NULL DEFAULT 3;
ALTER TABLE users ADD COLUMN al_carry_forward_confirmed INTEGER NOT NULL DEFAULT 0 CHECK(al_carry_forward_confirmed IN (0,1));

CREATE TABLE leave_requests_new (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(uid),
  department TEXT NOT NULL DEFAULT '' CHECK(department IN ('','Housekeeping','Front Office','Maintenance','Management','HR','Accounts')),
  leave_type TEXT NOT NULL CHECK(leave_type IN ('AL','MC','HOSP','EL','UL','ML','PL','CL','MRL','PH_LIEU')),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  half_day TEXT CHECK(half_day IN ('AM','PM') OR half_day IS NULL),
  days REAL NOT NULL CHECK(days > 0),
  status TEXT NOT NULL DEFAULT 'pending_hod' CHECK(status IN ('pending_hod','pending_hm','pending_hr','approved','rejected','cancelled')),
  hod_by TEXT REFERENCES users(uid),
  hod_at TEXT,
  hm_by TEXT REFERENCES users(uid),
  hm_at TEXT,
  hr_by TEXT REFERENCES users(uid),
  hr_at TEXT,
  mc_r2_key TEXT,
  reason TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  is_backdated INTEGER NOT NULL DEFAULT 0 CHECK(is_backdated IN (0,1))
);
INSERT INTO leave_requests_new (id, uid, department, leave_type, start_date, end_date, half_day, days, status, hod_by, hod_at, hm_by, hm_at, hr_by, hr_at, mc_r2_key, reason, version, created_at, updated_at, is_backdated)
SELECT id, uid, department, leave_type, start_date, end_date, half_day, days, status, hod_by, hod_at, hm_by, hm_at, hr_by, hr_at, mc_r2_key, reason, version, created_at, updated_at, 0 FROM leave_requests;
DROP TABLE leave_requests;
ALTER TABLE leave_requests_new RENAME TO leave_requests;
CREATE INDEX IF NOT EXISTS idx_leave_uid ON leave_requests(uid, start_date);

UPDATE users
SET attendance_starts_from = '2026-12-17'
WHERE staff_code = '0037' AND (attendance_starts_from IS NULL OR attendance_starts_from = '');

UPDATE users
SET
  al_entitlement = CASE WHEN attendance_starts_from IS NOT NULL AND attendance_starts_from != '' AND attendance_starts_from <= '2022-01-01' THEN 18 ELSE 14 END,
  mc_entitlement = 14,
  hosp_entitlement = 60,
  maternity_entitlement = 98,
  paternity_entitlement = 7,
  compassionate_entitlement = 3,
  marriage_entitlement = 3,
  al_carry_forward = 0,
  al_carry_forward_year = 2027,
  al_carry_forward_confirmed = 0
WHERE staff_code IS NOT NULL AND staff_code != '';

UPDATE users
SET al_carry_forward_confirmed = 0
WHERE staff_code IS NULL;
