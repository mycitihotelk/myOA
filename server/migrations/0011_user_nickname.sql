-- GR-106: staff nickname imported from the Attendance app (myciti-attendance-db users.body.nickname / directory).
-- users.name stays the legal/full name; nickname is the name shown everywhere in MyOA (fallback to name when blank).
ALTER TABLE users ADD COLUMN nickname TEXT NOT NULL DEFAULT '';
