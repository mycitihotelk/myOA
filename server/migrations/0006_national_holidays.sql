-- GR-89: Malaysia National Holidays stored in myoa-db (synced from the Attendance app calendars).
CREATE TABLE IF NOT EXISTS national_holidays (
  date TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'National',
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
