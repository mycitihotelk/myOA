-- MyCiti Operations App (MyOA) — Unified D1 SQLite Schema
-- Operational shift, attendance, OT, leave, rooms, maintenance, linen, L&F, sync & audit.
-- Zero demo/seed data in production migrations. Operational hours only.
PRAGMA foreign_keys = ON;

-- ============================================================================
-- 1. Core Identity, Auth, Sessions, Invites, Password Resets, Departments
-- ============================================================================

CREATE TABLE IF NOT EXISTS departments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,
  staff_code TEXT UNIQUE,
  name TEXT NOT NULL,
  mobile TEXT UNIQUE,
  email TEXT UNIQUE,
  role TEXT NOT NULL CHECK(role IN ('superuser','admin','hm','hr','hod','supervisor','staff')),
  department TEXT NOT NULL DEFAULT '' CHECK(department IN ('','Housekeeping','Front Office','Maintenance','Management','HR','Accounts')),
  extra_view_depts_json TEXT NOT NULL DEFAULT '[]',
  can_act_as_hm INTEGER NOT NULL DEFAULT 0 CHECK(can_act_as_hm IN (0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  pending INTEGER NOT NULL DEFAULT 0 CHECK(pending IN (0,1)),
  account_ready INTEGER NOT NULL DEFAULT 0 CHECK(account_ready IN (0,1)),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK(must_change_password IN (0,1)),
  anywhere INTEGER NOT NULL DEFAULT 0 CHECK(anywhere IN (0,1)),
  foreigner INTEGER NOT NULL DEFAULT 0 CHECK(foreigner IN (0,1)),
  default_shift_code TEXT NOT NULL DEFAULT '',
  pattern TEXT NOT NULL DEFAULT 'WWWWWRO',
  attendance_starts_from TEXT,
  resign_date TEXT,
  birthday_mmdd TEXT,
  ph_in_lieu_eligible INTEGER NOT NULL DEFAULT 0 CHECK(ph_in_lieu_eligible IN (0,1)),
  al_entitlement REAL NOT NULL DEFAULT 8,
  mc_entitlement REAL NOT NULL DEFAULT 14,
  hosp_entitlement REAL NOT NULL DEFAULT 60,
  el_entitlement REAL NOT NULL DEFAULT 0,
  password_hash TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_department ON users(department);
CREATE INDEX IF NOT EXISTS idx_users_mobile ON users(mobile);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_uid ON sessions(uid);

CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  mobile TEXT NOT NULL,
  invited_by TEXT NOT NULL REFERENCES users(uid),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','cancelled','expired')),
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invites_uid ON invites(uid);

CREATE TABLE IF NOT EXISTS password_resets (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(uid),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','used','expired','cancelled')),
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_password_resets_uid ON password_resets(uid);

-- ============================================================================
-- 2. Settings, Shifts, Rosters (Draft & Published), Month Locks (27th-26th)
-- ============================================================================

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_by TEXT REFERENCES users(uid),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shifts (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  department TEXT NOT NULL DEFAULT '' CHECK(department IN ('','Housekeeping','Front Office','Maintenance','Management','HR','Accounts')),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  break_minutes INTEGER NOT NULL DEFAULT 60 CHECK(break_minutes >= 0),
  overnight INTEGER NOT NULL DEFAULT 0 CHECK(overnight IN (0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rosters (
  id TEXT PRIMARY KEY,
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
  UNIQUE(uid, year_month)
);

CREATE INDEX IF NOT EXISTS idx_rosters_month ON rosters(year_month);
CREATE INDEX IF NOT EXISTS idx_rosters_dept ON rosters(department, year_month);

CREATE TABLE IF NOT EXISTS month_locks (
  period_key TEXT PRIMARY KEY,
  cycle_start TEXT NOT NULL,
  cycle_end TEXT NOT NULL,
  locked_by TEXT NOT NULL REFERENCES users(uid),
  locked_at TEXT NOT NULL
);

-- ============================================================================
-- 3. Attendance Daily Ledger, Clock Failures, Missed Clock-In Reminders
-- ============================================================================

CREATE TABLE IF NOT EXISTS attendance_daily_ledger (
  id TEXT PRIMARY KEY,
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
  UNIQUE(uid, work_date)
);

CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance_daily_ledger(work_date);
CREATE INDEX IF NOT EXISTS idx_attendance_uid_date ON attendance_daily_ledger(uid, work_date);

CREATE TABLE IF NOT EXISTS clock_failures (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(uid),
  action TEXT NOT NULL CHECK(action IN ('in','out','ot_in','ot_out')),
  attempted_at TEXT NOT NULL,
  lat REAL,
  lng REAL,
  accuracy_m REAL,
  distance_m INTEGER,
  reason_code TEXT NOT NULL,
  reason_message TEXT NOT NULL,
  flags_json TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_clock_failures_uid ON clock_failures(uid, attempted_at);

CREATE TABLE IF NOT EXISTS missed_clock_in_reminders (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(uid),
  work_date TEXT NOT NULL,
  shift_code TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  UNIQUE(uid, work_date)
);

-- ============================================================================
-- 4. Overtime Requests, Clock Times & Emergency OT
-- ============================================================================

CREATE TABLE IF NOT EXISTS ot_requests (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(uid),
  department TEXT NOT NULL DEFAULT '' CHECK(department IN ('','Housekeeping','Front Office','Maintenance','Management','HR','Accounts')),
  work_date TEXT NOT NULL,
  day_type TEXT NOT NULL CHECK(day_type IN ('W','R','PH')),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  requested_minutes INTEGER NOT NULL CHECK(requested_minutes > 0),
  approved_minutes INTEGER NOT NULL DEFAULT 0,
  verified_minutes INTEGER NOT NULL DEFAULT 0,
  multiplier REAL NOT NULL CHECK(multiplier IN (1.5, 2.0, 3.0)),
  source TEXT NOT NULL DEFAULT 'staff' CHECK(source IN ('staff','hod','hm','emergency')),
  is_emergency INTEGER NOT NULL DEFAULT 0 CHECK(is_emergency IN (0,1)),
  replaces_uid TEXT REFERENCES users(uid),
  status TEXT NOT NULL DEFAULT 'pending_hod' CHECK(status IN ('pending_hod','pending_hm','approved','auto_approved','rejected','cancelled')),
  created_by TEXT NOT NULL REFERENCES users(uid),
  hod_by TEXT REFERENCES users(uid),
  hod_at TEXT,
  hm_by TEXT REFERENCES users(uid),
  hm_at TEXT,
  auto_approve_due_at TEXT,
  auto_approved_at TEXT,
  hm_reviewed_at TEXT,
  hm_review_decision TEXT CHECK(hm_review_decision IN ('confirmed','rejected') OR hm_review_decision IS NULL),
  hm_review_reason TEXT,
  ot_clock_in_at TEXT,
  ot_clock_in_time TEXT,
  ot_clock_out_at TEXT,
  ot_clock_out_time TEXT,
  ot_flags_json TEXT NOT NULL DEFAULT '[]',
  needs_post_midnight_end_time INTEGER NOT NULL DEFAULT 0 CHECK(needs_post_midnight_end_time IN (0,1)),
  emergency_end_time_reason TEXT,
  auto_closed INTEGER NOT NULL DEFAULT 0 CHECK(auto_closed IN (0,1)),
  cancel_reason TEXT,
  reason TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ot_uid_date ON ot_requests(uid, work_date);
CREATE INDEX IF NOT EXISTS idx_ot_status ON ot_requests(status);

-- ============================================================================
-- 5. EA 1955 Leave Requests
-- ============================================================================

CREATE TABLE IF NOT EXISTS leave_requests (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(uid),
  department TEXT NOT NULL DEFAULT '' CHECK(department IN ('','Housekeeping','Front Office','Maintenance','Management','HR','Accounts')),
  leave_type TEXT NOT NULL CHECK(leave_type IN ('AL','MC','HOSP','EL','UL','ML','PL','CL','PH_LIEU')),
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
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_leave_uid ON leave_requests(uid, start_date);

-- ============================================================================
-- 6. Notifications & Announcements (incl. 9:00 AM Birthday Announcements)
-- ============================================================================

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notifications_uid ON notifications(uid, created_at);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  audience TEXT NOT NULL DEFAULT 'all',
  kind TEXT NOT NULL DEFAULT 'general' CHECK(kind IN ('general','birthday')),
  text TEXT NOT NULL,
  sender_uid TEXT REFERENCES users(uid),
  sender_name TEXT NOT NULL,
  event_date TEXT,
  closed INTEGER NOT NULL DEFAULT 0 CHECK(closed IN (0,1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS announcement_receipts (
  announcement_id TEXT NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  ack_at TEXT NOT NULL,
  PRIMARY KEY (announcement_id, uid)
);

-- ============================================================================
-- 7. Hotel Operations: 135 Rooms, HK Tasks, Guest Requests, Maintenance, Linen, L&F
-- ============================================================================

CREATE TABLE IF NOT EXISTS rooms (
  room_number TEXT PRIMARY KEY,
  floor INTEGER NOT NULL CHECK(floor BETWEEN 1 AND 8),
  room_type TEXT NOT NULL CHECK(room_type IN ('Standard','Superior','Deluxe','Family','Suite')),
  occupancy_status TEXT NOT NULL DEFAULT 'vacant' CHECK(occupancy_status IN ('vacant','occupied','due_in','due_out','stayover')),
  cleanliness_status TEXT NOT NULL DEFAULT 'clean' CHECK(cleanliness_status IN ('clean','dirty','in_progress')),
  inspection_status TEXT NOT NULL DEFAULT 'inspected' CHECK(inspection_status IN ('pending','inspected','redo')),
  block_status TEXT NOT NULL DEFAULT 'none' CHECK(block_status IN ('none','dnd','refused','ooo','oos')),
  maintenance_status TEXT NOT NULL DEFAULT 'ok' CHECK(maintenance_status IN ('ok','open_fault','blocked')),
  ezee_room_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rooms_floor ON rooms(floor);
CREATE INDEX IF NOT EXISTS idx_rooms_type ON rooms(room_type);

CREATE TABLE IF NOT EXISTS housekeeping_tasks (
  id TEXT PRIMARY KEY,
  room_number TEXT NOT NULL REFERENCES rooms(room_number),
  task_type TEXT NOT NULL CHECK(task_type IN ('checkout','stayover','deep_clean','inspection','turndown')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','claimed','in_progress','completed','inspected','redo')),
  claimed_by TEXT REFERENCES users(uid),
  claimed_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  inspected_by TEXT REFERENCES users(uid),
  inspected_at TEXT,
  photo_r2_key TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS guest_requests (
  id TEXT PRIMARY KEY,
  room_number TEXT NOT NULL REFERENCES rooms(room_number),
  category TEXT NOT NULL,
  details TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','assigned','completed','cancelled')),
  assigned_to TEXT REFERENCES users(uid),
  created_by TEXT NOT NULL REFERENCES users(uid),
  completed_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS maintenance_tickets (
  id TEXT PRIMARY KEY,
  room_number TEXT REFERENCES rooms(room_number),
  area TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high','urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','resolved','closed')),
  blocks_room INTEGER NOT NULL DEFAULT 0 CHECK(blocks_room IN (0,1)),
  reported_by TEXT NOT NULL REFERENCES users(uid),
  assigned_to TEXT REFERENCES users(uid),
  resolved_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS maintenance_inventory (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'pcs',
  quantity INTEGER NOT NULL DEFAULT 0 CHECK(quantity >= 0),
  min_stock INTEGER NOT NULL DEFAULT 0 CHECK(min_stock >= 0),
  location TEXT NOT NULL DEFAULT '',
  updated_by TEXT REFERENCES users(uid),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS maintenance_purchase_requests (
  id TEXT PRIMARY KEY,
  inventory_id TEXT REFERENCES maintenance_inventory(id),
  item_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  estimated_cost REAL NOT NULL DEFAULT 0,
  vendor_name TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','ordered','received')),
  requested_by TEXT NOT NULL REFERENCES users(uid),
  approved_by TEXT REFERENCES users(uid),
  approved_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS linen_ledger (
  id TEXT PRIMARY KEY,
  item_code TEXT NOT NULL,
  movement_type TEXT NOT NULL CHECK(movement_type IN ('issue_room','return_store','send_vendor','receive_vendor','damaged','discard')),
  room_number TEXT REFERENCES rooms(room_number),
  quantity INTEGER NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(uid),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS linen_vendor_batches (
  id TEXT PRIMARY KEY,
  vendor_name TEXT NOT NULL,
  manifest_no TEXT NOT NULL UNIQUE,
  sent_date TEXT NOT NULL,
  sent_items_json TEXT NOT NULL,
  sent_total INTEGER NOT NULL CHECK(sent_total >= 0),
  returned_items_json TEXT NOT NULL DEFAULT '{}',
  returned_total INTEGER NOT NULL DEFAULT 0 CHECK(returned_total >= 0),
  variance_total INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'sent' CHECK(status IN ('sent','partial_return','returned','disputed','invoiced')),
  signed_by_staff TEXT REFERENCES users(uid),
  signed_by_vendor TEXT NOT NULL DEFAULT '',
  claim_amount REAL NOT NULL DEFAULT 0,
  claim_notes TEXT NOT NULL DEFAULT '',
  invoice_no TEXT,
  invoice_amount REAL,
  invoice_matched INTEGER NOT NULL DEFAULT 0 CHECK(invoice_matched IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lost_and_found (
  id TEXT PRIMARY KEY,
  room_number TEXT REFERENCES rooms(room_number),
  item_description TEXT NOT NULL,
  found_by TEXT NOT NULL REFERENCES users(uid),
  found_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'stored' CHECK(status IN ('stored','claimed','disposed')),
  claimant_name TEXT,
  claimant_id_full TEXT,
  handover_photo_r2_key TEXT,
  authorized_by TEXT REFERENCES users(uid),
  claimed_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ============================================================================
-- 8. Offline Sync Queue, Immutable SHA-256 Audit Log, eZee PMS Reconciliation
-- ============================================================================

CREATE TABLE IF NOT EXISTS sync_queue (
  client_op_id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES users(uid),
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  expected_version INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('committed','conflict','rejected')),
  conflict_reason TEXT,
  server_version INTEGER,
  processed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  at TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL UNIQUE
);

CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_update
BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_delete
BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is immutable');
END;

CREATE TABLE IF NOT EXISTS ezee_reconciliation_queue (
  id TEXT PRIMARY KEY,
  sync_batch_id TEXT NOT NULL,
  synced_at TEXT NOT NULL,
  pms_room_no TEXT NOT NULL,
  pms_room_type TEXT NOT NULL,
  pms_occupancy TEXT NOT NULL,
  diff_type TEXT NOT NULL CHECK(diff_type IN ('unknown_room','unknown_room_type','occupancy_mismatch','arrival_update','departure_update','stayover_update')),
  details_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','applied','ignored')),
  resolved_by TEXT REFERENCES users(uid),
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_ezee_recon_batch ON ezee_reconciliation_queue(sync_batch_id);
CREATE INDEX IF NOT EXISTS idx_ezee_recon_status ON ezee_reconciliation_queue(status);

-- ============================================================================
-- 9. Attachments (MC Proof & Operational Uploads)
-- ============================================================================

CREATE TABLE IF NOT EXISTS attachments (
  key TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'MC',
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  data_base64 TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attachments_uid ON attachments(uid);

-- GR-89: Malaysia National Holidays stored in myoa-db.
CREATE TABLE IF NOT EXISTS national_holidays (
  date TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'National',
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pms_room_state (
  room_number TEXT PRIMARY KEY REFERENCES rooms(room_number),
  occupancy TEXT NOT NULL,
  stay_kind TEXT NOT NULL DEFAULT '',
  reservation_no TEXT NOT NULL DEFAULT '',
  guest_name TEXT NOT NULL DEFAULT '',
  check_in TEXT NOT NULL DEFAULT '',
  check_out TEXT NOT NULL DEFAULT '',
  departed_key TEXT NOT NULL DEFAULT '',
  cleanliness_key TEXT NOT NULL DEFAULT '',
  pms_block TEXT NOT NULL DEFAULT 'none',
  details_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hk_workflow_state (
  id TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS room_block_requests (
  id TEXT PRIMARY KEY,
  room_number TEXT NOT NULL REFERENCES rooms(room_number),
  action TEXT NOT NULL CHECK(action IN ('block','unblock')),
  reason TEXT NOT NULL,
  requested_by_uid TEXT NOT NULL,
  requested_by_name TEXT NOT NULL,
  requested_by_department TEXT NOT NULL DEFAULT '',
  photo_data TEXT,
  status TEXT NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','done_in_pms')),
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_room_block_requests_created ON room_block_requests(created_at);

CREATE TABLE IF NOT EXISTS pci_requests (
  id TEXT PRIMARY KEY,
  room_number TEXT NOT NULL REFERENCES rooms(room_number),
  status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','in_progress','completed')),
  requested_by_uid TEXT NOT NULL,
  requested_by_name TEXT NOT NULL,
  inspector_uid TEXT,
  inspector_name TEXT,
  outcome TEXT CHECK(outcome IS NULL OR outcome IN ('all_ok','damaged')),
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pci_requests_status ON pci_requests(status);
