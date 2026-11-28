-- ==============================================================================
-- Migration 093: Fixed assets step C4a-4, impairment loss (additive)
-- fixed_asset_impairments: one row per impairment test that found a loss. The company enters the recoverable amount (IAS 36 para 18:
--   the higher of fair value less costs of disposal and value in use); the loss is the carrying amount less the recoverable amount.
--   The loss is posted to profit or loss and credited to the class accumulated depreciation account (impairment is part of the
--   accumulated depreciation and impairment of the asset). Append-only. Reversal of an impairment loss is NOT built.
-- Rollback: DROP TABLE fixed_asset_impairments; DROP FUNCTION fixed_asset_impairments_guard(); delete the 093 row from schema_migrations.
--   Reverse each impairment journal first, and remove the review row that was created with it (reviews are append-only: reverse them
--   by a review with the previous life, or delete them in a maintenance window before any depreciation uses them).
-- ==============================================================================
CREATE TABLE IF NOT EXISTS fixed_asset_impairments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES fixed_assets(id) ON DELETE RESTRICT,
  test_date DATE NOT NULL,
  carrying_before NUMERIC(15,2) NOT NULL CHECK (carrying_before > 0),
  recoverable_amount NUMERIC(15,2) NOT NULL CHECK (recoverable_amount >= 0),
  loss NUMERIC(15,2) NOT NULL CHECK (loss > 0),
  basis TEXT NOT NULL CHECK (length(btrim(basis)) > 0),
  loss_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  review_id UUID NULL REFERENCES fixed_asset_reviews(id) ON DELETE RESTRICT,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ck_fixed_asset_impairments_loss CHECK (loss = carrying_before - recoverable_amount)
);
CREATE INDEX IF NOT EXISTS idx_fixed_asset_impairments_asset ON fixed_asset_impairments(company_id, asset_id, test_date);

CREATE OR REPLACE FUNCTION fixed_asset_impairments_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'سجل اضمحلال الأصول لا يُعدَّل ولا يُحذف';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_fixed_asset_impairments_append_only ON fixed_asset_impairments;
CREATE TRIGGER trg_fixed_asset_impairments_append_only BEFORE UPDATE OR DELETE ON fixed_asset_impairments
  FOR EACH ROW EXECUTE FUNCTION fixed_asset_impairments_guard();

DO $$
DECLARE t TEXT := 'fixed_asset_impairments';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;
