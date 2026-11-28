-- ==============================================================================
-- Migration 091: Fixed assets step C4a-2b, disposal and sale (additive)
-- fixed_assets.status gains 'disposed'.
-- fixed_asset_disposals: one row per disposed asset (UNIQUE asset_id), with the carrying amount at disposal, the proceeds,
--   the gain or loss and the journal entry that derecognised the asset. Append-only (a wrong disposal is reversed by a
--   reversing journal entry, never by deleting the row).
-- Rollback: DROP TABLE fixed_asset_disposals; DROP FUNCTION fixed_asset_disposals_guard();
--           restore the status check without 'disposed' (only possible when no asset is 'disposed');
--           delete the 091 row from schema_migrations. Reverse the disposal journals first.
-- ==============================================================================
ALTER TABLE fixed_assets DROP CONSTRAINT IF EXISTS fixed_assets_status_check;
ALTER TABLE fixed_assets ADD CONSTRAINT fixed_assets_status_check CHECK (status IN ('active', 'fully_depreciated', 'disposed'));

CREATE TABLE IF NOT EXISTS fixed_asset_disposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES fixed_assets(id) ON DELETE RESTRICT,
  disposal_date DATE NOT NULL,
  disposal_type VARCHAR(20) NOT NULL CHECK (disposal_type IN ('sale', 'scrap', 'donation')),
  proceeds NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (proceeds >= 0),
  cost NUMERIC(15,2) NOT NULL CHECK (cost > 0),
  accumulated_depreciation NUMERIC(15,2) NOT NULL CHECK (accumulated_depreciation >= 0),
  carrying_amount NUMERIC(15,2) NOT NULL,
  gain_loss NUMERIC(15,2) NOT NULL,
  proceeds_account_id UUID NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  gain_loss_account_id UUID NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  note TEXT NULL,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fixed_asset_disposals_asset UNIQUE (asset_id),
  CONSTRAINT ck_fixed_asset_disposals_proceeds CHECK ((proceeds > 0) = (proceeds_account_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_fixed_asset_disposals_company ON fixed_asset_disposals(company_id, disposal_date);

CREATE OR REPLACE FUNCTION fixed_asset_disposals_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'سجل استبعاد الأصول لا يُعدَّل ولا يُحذف';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_fixed_asset_disposals_append_only ON fixed_asset_disposals;
CREATE TRIGGER trg_fixed_asset_disposals_append_only BEFORE UPDATE OR DELETE ON fixed_asset_disposals
  FOR EACH ROW EXECUTE FUNCTION fixed_asset_disposals_guard();

DO $$
DECLARE t TEXT := 'fixed_asset_disposals';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;
