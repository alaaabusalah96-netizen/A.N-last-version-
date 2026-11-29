-- ==============================================================================
-- Migration 097: Inventory net realisable value (IAS 2 para 9 and 28-33), additive
-- inventory_nrv_writedowns: append-only. kind 'writedown' brings carrying cost down to NRV (loss to profit or loss, credit to a contra
--   allowance account, so cost layers and the inventory GL = cost layers check are untouched). kind 'reversal' gives back part of an earlier
--   write-down; the service caps the sum of reversals at the sum of write-downs for the same item and warehouse (never above cost).
-- Rollback: DROP TABLE inventory_nrv_writedowns; DROP FUNCTION inventory_nrv_guard(); delete the 097 row from schema_migrations.
--   Reverse each posted NRV journal entry first.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS inventory_nrv_writedowns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL REFERENCES inv_warehouses(id) ON DELETE RESTRICT,
  item_id UUID NOT NULL REFERENCES inv_items(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('writedown','reversal')),
  test_date DATE NOT NULL,
  cost_before NUMERIC(15,2) NOT NULL CHECK (cost_before >= 0),
  nrv_total NUMERIC(15,2) NOT NULL CHECK (nrv_total >= 0),
  est_selling_price NUMERIC(15,4) NULL,
  est_selling_costs NUMERIC(15,2) NULL,
  amount NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  basis TEXT NOT NULL CHECK (length(btrim(basis)) > 0),
  loss_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  allowance_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_inventory_nrv_item ON inventory_nrv_writedowns(company_id, warehouse_id, item_id, test_date);

CREATE OR REPLACE FUNCTION inventory_nrv_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'سجل تخفيض المخزون إلى صافي القيمة البيعية لا يُعدَّل ولا يُحذف';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_inventory_nrv_append_only ON inventory_nrv_writedowns;
CREATE TRIGGER trg_inventory_nrv_append_only BEFORE UPDATE OR DELETE ON inventory_nrv_writedowns
  FOR EACH ROW EXECUTE FUNCTION inventory_nrv_guard();

DO $$
DECLARE t TEXT := 'inventory_nrv_writedowns';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;
