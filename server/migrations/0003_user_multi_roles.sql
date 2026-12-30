-- Add assignable multi-roles JSON array to users
ALTER TABLE users ADD COLUMN roles_json TEXT NOT NULL DEFAULT '[]';
