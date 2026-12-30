ALTER TABLE staff_requests ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'myciti';

CREATE INDEX IF NOT EXISTS idx_staff_requests_tenant_status ON staff_requests(tenant_id, status, created_at);
