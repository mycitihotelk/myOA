-- Live eZee PMS blocked-room details, in-app Block/Unblock requests and Pre-Checkout Inspections.
ALTER TABLE rooms ADD COLUMN is_blocked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE rooms ADD COLUMN pms_blocked_by TEXT;
ALTER TABLE rooms ADD COLUMN pms_blocked_at TEXT;
ALTER TABLE rooms ADD COLUMN pms_block_reason TEXT;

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
