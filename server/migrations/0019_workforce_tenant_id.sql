ALTER TABLE attendance_daily_ledger ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';
ALTER TABLE clock_failures ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';
ALTER TABLE daily_shift_snapshots ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';
ALTER TABLE rosters ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';
ALTER TABLE shifts ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';
ALTER TABLE ot_requests ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';
ALTER TABLE leave_requests ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';
ALTER TABLE leave_carry_forward_requests ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';
ALTER TABLE leave_deletion_requests ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';
ALTER TABLE leave_year_end_settlements ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';
ALTER TABLE month_locks ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';
ALTER TABLE missed_clock_in_reminders ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';

CREATE TABLE attendance_daily_ledger_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'myciti',
  uid TEXT NOT NULL REFERENCES users(uid),
  work_date TEXT NOT NULL,
  day_type TEXT NOT NULL DEFAULT 'W' CHECK(day_type IN ('W','R','PH','AL','MC','HOSP','EL','UL','NS')),
  shift_code TEXT,
  shift_start TEXT,
  shift_end TEXT,
  break_minutes INTEGER NOT NULL DEFAULT 60,
  clock_in_at TEXT,
  clock_in_time TEXT,
  clock_in_lat REAL,
  clock_in_lng REAL,
  clock_in_distance_m INTEGER,
  clock_in_accuracy_m INTEGER,
  clock_in_flags TEXT NOT NULL DEFAULT '[]',
  clock_out_at TEXT,
  clock_out_time TEXT,
  clock_out_lat REAL,
  clock_out_lng REAL,
  clock_out_distance_m INTEGER,
  clock_out_accuracy_m INTEGER,
  clock_out_flags TEXT NOT NULL DEFAULT '[]',
  gps_flagged INTEGER NOT NULL DEFAULT 0 CHECK(gps_flagged IN (0,1)),
  review_required INTEGER NOT NULL DEFAULT 0 CHECK(review_required IN (0,1)),
  auto_closed INTEGER NOT NULL DEFAULT 0 CHECK(auto_closed IN (0,1)),
  late_minutes INTEGER NOT NULL DEFAULT 0,
  early_out_minutes INTEGER NOT NULL DEFAULT 0,
  normal_shift_hours REAL NOT NULL DEFAULT 0,
  verified_ot_hours REAL NOT NULL DEFAULT 0,
  ot_multiplier REAL NOT NULL DEFAULT 1.5,
  excused INTEGER NOT NULL DEFAULT 0 CHECK(excused IN (0,1)),
  adjusted_by TEXT REFERENCES users(uid),
  adjusted_reason TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  early_out_reason TEXT,
  UNIQUE(tenant_id, uid, work_date)
);
INSERT INTO attendance_daily_ledger_new (
  id, tenant_id, uid, work_date, day_type, shift_code, shift_start, shift_end, break_minutes,
  clock_in_at, clock_in_time, clock_in_lat, clock_in_lng, clock_in_distance_m, clock_in_accuracy_m, clock_in_flags,
  clock_out_at, clock_out_time, clock_out_lat, clock_out_lng, clock_out_distance_m, clock_out_accuracy_m, clock_out_flags,
  gps_flagged, review_required, auto_closed, late_minutes, early_out_minutes, normal_shift_hours, verified_ot_hours,
  ot_multiplier, excused, adjusted_by, adjusted_reason, version, created_at, updated_at, early_out_reason
)
SELECT
  id, tenant_id, uid, work_date, day_type, shift_code, shift_start, shift_end, break_minutes,
  clock_in_at, clock_in_time, clock_in_lat, clock_in_lng, clock_in_distance_m, clock_in_accuracy_m, clock_in_flags,
  clock_out_at, clock_out_time, clock_out_lat, clock_out_lng, clock_out_distance_m, clock_out_accuracy_m, clock_out_flags,
  gps_flagged, review_required, auto_closed, late_minutes, early_out_minutes, normal_shift_hours, verified_ot_hours,
  ot_multiplier, excused, adjusted_by, adjusted_reason, version, created_at, updated_at, early_out_reason
FROM attendance_daily_ledger;
DROP TABLE attendance_daily_ledger;
ALTER TABLE attendance_daily_ledger_new RENAME TO attendance_daily_ledger;

CREATE TABLE shifts_new (
  tenant_id TEXT NOT NULL DEFAULT 'myciti',
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  department TEXT NOT NULL DEFAULT '' CHECK(department IN ('','Housekeeping','Front Office','Maintenance','Management','HR','Accounts')),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  break_minutes INTEGER NOT NULL DEFAULT 60 CHECK(break_minutes >= 0),
  overnight INTEGER NOT NULL DEFAULT 0 CHECK(overnight IN (0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, code)
);
INSERT INTO shifts_new (tenant_id, code, name, department, start_time, end_time, break_minutes, overnight, active, created_at, updated_at)
SELECT tenant_id, code, name, department, start_time, end_time, break_minutes, overnight, active, created_at, updated_at FROM shifts;
DROP TABLE shifts;
ALTER TABLE shifts_new RENAME TO shifts;

CREATE TABLE rosters_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'myciti',
  uid TEXT NOT NULL REFERENCES users(uid),
  year_month TEXT NOT NULL,
  department TEXT NOT NULL DEFAULT '' CHECK(department IN ('','Housekeeping','Front Office','Maintenance','Management','HR','Accounts')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published')),
  draft_days_json TEXT NOT NULL DEFAULT '{}',
  published_days_json TEXT NOT NULL DEFAULT '{}',
  published_by TEXT REFERENCES users(uid),
  published_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(tenant_id, uid, year_month)
);
INSERT INTO rosters_new (id, tenant_id, uid, year_month, department, status, draft_days_json, published_days_json, published_by, published_at, version, created_at, updated_at)
SELECT id, tenant_id, uid, year_month, department, status, draft_days_json, published_days_json, published_by, published_at, version, created_at, updated_at FROM rosters;
DROP TABLE rosters;
ALTER TABLE rosters_new RENAME TO rosters;

CREATE TABLE month_locks_new (
  tenant_id TEXT NOT NULL DEFAULT 'myciti',
  period_key TEXT NOT NULL,
  cycle_start TEXT NOT NULL,
  cycle_end TEXT NOT NULL,
  locked_by TEXT NOT NULL REFERENCES users(uid),
  locked_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, period_key)
);
INSERT INTO month_locks_new (tenant_id, period_key, cycle_start, cycle_end, locked_by, locked_at)
SELECT tenant_id, period_key, cycle_start, cycle_end, locked_by, locked_at FROM month_locks;
DROP TABLE month_locks;
ALTER TABLE month_locks_new RENAME TO month_locks;

CREATE TABLE daily_shift_snapshots_new (
  tenant_id TEXT NOT NULL DEFAULT 'myciti',
  uid TEXT NOT NULL REFERENCES users(uid),
  work_date TEXT NOT NULL,
  calendar_code TEXT NOT NULL,
  day_type TEXT NOT NULL,
  shift_code TEXT NOT NULL DEFAULT '',
  leave_type TEXT,
  locked_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, uid, work_date)
);
INSERT INTO daily_shift_snapshots_new (tenant_id, uid, work_date, calendar_code, day_type, shift_code, leave_type, locked_at)
SELECT tenant_id, uid, work_date, calendar_code, day_type, shift_code, leave_type, locked_at FROM daily_shift_snapshots;
DROP TABLE daily_shift_snapshots;
ALTER TABLE daily_shift_snapshots_new RENAME TO daily_shift_snapshots;

CREATE TABLE missed_clock_in_reminders_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'myciti',
  uid TEXT NOT NULL REFERENCES users(uid),
  work_date TEXT NOT NULL,
  shift_code TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  UNIQUE(tenant_id, uid, work_date)
);
INSERT INTO missed_clock_in_reminders_new (id, tenant_id, uid, work_date, shift_code, sent_at)
SELECT id, tenant_id, uid, work_date, shift_code, sent_at FROM missed_clock_in_reminders;
DROP TABLE missed_clock_in_reminders;
ALTER TABLE missed_clock_in_reminders_new RENAME TO missed_clock_in_reminders;

CREATE TABLE leave_year_end_settlements_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT 'myciti',
  uid TEXT NOT NULL,
  closing_year INTEGER NOT NULL,
  option TEXT NOT NULL CHECK(option IN ('work_extra_days','salary_deduct','deduct_next_year')),
  days_settled REAL NOT NULL CHECK(days_settled > 0),
  note TEXT NOT NULL DEFAULT '',
  settled_by TEXT NOT NULL,
  settled_at TEXT NOT NULL,
  UNIQUE(tenant_id, uid, closing_year)
);
INSERT INTO leave_year_end_settlements_new (id, tenant_id, uid, closing_year, option, days_settled, note, settled_by, settled_at)
SELECT id, tenant_id, uid, closing_year, option, days_settled, note, settled_by, settled_at FROM leave_year_end_settlements;
DROP TABLE leave_year_end_settlements;
ALTER TABLE leave_year_end_settlements_new RENAME TO leave_year_end_settlements;

DROP INDEX IF EXISTS idx_leave_cf_one_pending;
DROP INDEX IF EXISTS idx_leave_del_one_pending;
CREATE UNIQUE INDEX IF NOT EXISTS idx_leave_cf_one_pending ON leave_carry_forward_requests(tenant_id, uid, to_year) WHERE status = 'pending_hm';
CREATE UNIQUE INDEX IF NOT EXISTS idx_leave_del_one_pending ON leave_deletion_requests(tenant_id, leave_id) WHERE status = 'pending_hm';

CREATE INDEX IF NOT EXISTS idx_attendance_tenant_date ON attendance_daily_ledger(tenant_id, work_date);
CREATE INDEX IF NOT EXISTS idx_attendance_tenant_uid_date ON attendance_daily_ledger(tenant_id, uid, work_date);
CREATE INDEX IF NOT EXISTS idx_clock_failures_tenant_uid ON clock_failures(tenant_id, uid, attempted_at);
CREATE INDEX IF NOT EXISTS idx_daily_shift_snapshots_tenant_date ON daily_shift_snapshots(tenant_id, work_date);
CREATE INDEX IF NOT EXISTS idx_rosters_tenant_month ON rosters(tenant_id, year_month);
CREATE INDEX IF NOT EXISTS idx_rosters_tenant_dept ON rosters(tenant_id, department, year_month);
CREATE INDEX IF NOT EXISTS idx_shifts_tenant_active ON shifts(tenant_id, active, code);
CREATE INDEX IF NOT EXISTS idx_ot_tenant_uid_date ON ot_requests(tenant_id, uid, work_date);
CREATE INDEX IF NOT EXISTS idx_ot_tenant_status ON ot_requests(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_leave_tenant_uid ON leave_requests(tenant_id, uid, start_date);
CREATE INDEX IF NOT EXISTS idx_leave_cf_tenant_status ON leave_carry_forward_requests(tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_leave_del_tenant_status ON leave_deletion_requests(tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_leave_settle_tenant_year ON leave_year_end_settlements(tenant_id, closing_year);
CREATE INDEX IF NOT EXISTS idx_month_locks_tenant_period ON month_locks(tenant_id, period_key);
CREATE INDEX IF NOT EXISTS idx_missed_clock_in_tenant_date ON missed_clock_in_reminders(tenant_id, work_date);
