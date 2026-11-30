-- ==============================================================================
-- Migration 104: org unit (branch) on sales and purchasing documents (additive)
-- Each document may carry an org unit. Its automatic journal entry inherits it (explicit unit, else the
-- warehouse's unit, else the originating document's unit). NULL = old behaviour. No existing row is modified.
-- Rollback: ALTER TABLE <table> DROP COLUMN IF EXISTS org_unit_id; for sales_delivery_notes, sales_invoices,
--   sales_collections, sales_returns, purch_grn, purch_supplier_invoices, purch_returns, purch_supplier_payments;
--   delete the 104 row from schema_migrations.
-- ==============================================================================
ALTER TABLE sales_delivery_notes ADD COLUMN IF NOT EXISTS org_unit_id UUID NULL REFERENCES org_units(id) ON DELETE RESTRICT;
ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS org_unit_id UUID NULL REFERENCES org_units(id) ON DELETE RESTRICT;
ALTER TABLE sales_collections ADD COLUMN IF NOT EXISTS org_unit_id UUID NULL REFERENCES org_units(id) ON DELETE RESTRICT;
ALTER TABLE sales_returns ADD COLUMN IF NOT EXISTS org_unit_id UUID NULL REFERENCES org_units(id) ON DELETE RESTRICT;
ALTER TABLE purch_grn ADD COLUMN IF NOT EXISTS org_unit_id UUID NULL REFERENCES org_units(id) ON DELETE RESTRICT;
ALTER TABLE purch_supplier_invoices ADD COLUMN IF NOT EXISTS org_unit_id UUID NULL REFERENCES org_units(id) ON DELETE RESTRICT;
ALTER TABLE purch_returns ADD COLUMN IF NOT EXISTS org_unit_id UUID NULL REFERENCES org_units(id) ON DELETE RESTRICT;
ALTER TABLE purch_supplier_payments ADD COLUMN IF NOT EXISTS org_unit_id UUID NULL REFERENCES org_units(id) ON DELETE RESTRICT;
