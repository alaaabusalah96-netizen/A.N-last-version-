-- ==============================================================================
-- Migration 106: sequential draft reference for sales invoices, collections and returns (additive)
-- draft_no is set when a draft is created (for example DRF-SINV-000007) and shown until the
-- real document number is assigned at posting. Existing rows keep draft_no NULL (shown as before).
-- Rollback: ALTER TABLE sales_invoices DROP COLUMN IF EXISTS draft_no; same for sales_collections and sales_returns; delete the 106 row from schema_migrations.
-- ==============================================================================
ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS draft_no VARCHAR(40) NULL;
ALTER TABLE sales_collections ADD COLUMN IF NOT EXISTS draft_no VARCHAR(40) NULL;
ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS draft_no VARCHAR(40) NULL;
