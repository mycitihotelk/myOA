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
