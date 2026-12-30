-- Add Superuser impersonation tracking to sessions
ALTER TABLE sessions ADD COLUMN impersonator_uid TEXT REFERENCES users(uid);
