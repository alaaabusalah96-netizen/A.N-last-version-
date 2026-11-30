-- ==============================================================================
-- Migration 103: org unit (branch) on warehouses and stock documents (additive)
-- A warehouse can belong to an org unit (branch). Automatic stock journal entries inherit that unit,
-- so the trial balance and income statement can be read per branch. NULL = old behaviour (no unit).
-- No existing row is modified.
-- Rollback: ALTER TABLE inv_warehouses DROP COLUMN IF EXISTS org_unit_id; ALTER TABLE inv_stock_documents DROP COLUMN IF EXISTS org_unit_id; delete the 103 row from schema_migrations.
-- ==============================================================================
ALTER TABLE inv_warehouses ADD COLUMN IF NOT EXISTS org_unit_id UUID NULL REFERENCES org_units(id) ON DELETE RESTRICT;
ALTER TABLE inv_stock_documents ADD COLUMN IF NOT EXISTS org_unit_id UUID NULL REFERENCES org_units(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_inv_warehouses_org_unit ON inv_warehouses(company_id, org_unit_id);
