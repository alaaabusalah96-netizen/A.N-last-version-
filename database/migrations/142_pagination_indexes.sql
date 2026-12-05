-- 142: keyset pagination indexes (additive, zero-risk)
-- The migration runner wraps each migration in a transaction, so CREATE INDEX
-- CONCURRENTLY cannot be used here; both are plain CREATE INDEX IF NOT EXISTS
-- (brief lock on a small table).
CREATE INDEX IF NOT EXISTS idx_sales_invoices_company_created_id
  ON sales_invoices(company_id, created_at DESC, id DESC);
