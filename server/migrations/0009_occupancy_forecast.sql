-- GR-101: live eZee PMS_NextGen occupancy & checkout forecast (today .. +69 days) for Leave Advisor and Shift Builder.
CREATE TABLE IF NOT EXISTS occupancy_forecast (
  forecast_date TEXT PRIMARY KEY,
  total_rooms INTEGER NOT NULL,
  occupied_rooms INTEGER NOT NULL,
  occupancy_pct REAL NOT NULL,
  checkouts INTEGER NOT NULL DEFAULT 0,
  arrivals INTEGER NOT NULL DEFAULT 0,
  stayovers INTEGER NOT NULL DEFAULT 0,
  load_band TEXT NOT NULL CHECK(load_band IN ('Low','Moderate','High','Peak')),
  tier TEXT NOT NULL CHECK(tier IN ('5min','hourly','daily')),
  source TEXT NOT NULL DEFAULT 'PMS_NextGen',
  updated_at TEXT NOT NULL
);
