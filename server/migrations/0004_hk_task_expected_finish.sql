-- Persist expected finish time for housekeeping cleaning tasks (GR-81)
ALTER TABLE housekeeping_tasks ADD COLUMN expected_finish_at TEXT;
