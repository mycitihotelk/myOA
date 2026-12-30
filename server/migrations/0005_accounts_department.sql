-- GR-82: allow the Accounts department.
-- 0001_initial.sql already includes 'Accounts' in CHECK constraints for fresh installs;
-- ensure the Accounts department seed row exists idempotently.
INSERT OR IGNORE INTO departments (name, active, created_at)
VALUES ('Accounts', 1, '2026-01-01T00:00:00.000Z');
