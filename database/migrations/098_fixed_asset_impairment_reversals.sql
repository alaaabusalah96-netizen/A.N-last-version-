-- ==============================================================================
-- Migration 098: Fixed assets, reversal of an impairment loss (additive, IAS 36 para 110-121)
-- fixed_asset_impairment_reversals: one row per reversal. The company states that the recoverable amount rose because an estimate changed
--   (not only the passing of time, para 116). The reversal is capped so the carrying amount does not exceed what it would have been, net of
--   depreciation, had no impairment been recognised (para 117). The service computes that cap from the original schedule and refuses
--   assets whose history it cannot replay (manual reviews, components, part replacements). Goodwill is never reversed (para 124): the system holds no goodwill asset.
--   Append-only. The net impairment of an asset is the sum of its losses less the sum of its reversals.
-- Rollback: DROP TABLE fixed_asset_impairment_reversals; DROP FUNCTION fixed_asset_impairment_reversals_guard(); delete the 098 row from schema_migrations.
--   Reverse each reversal journal first, and remove the review row created with it (reviews are append-only, see 093).
-- ==============================================================================
CREATE TABLE IF NOT EXISTS fixed_asset_impairment_reversals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES fixed_assets(id) ON DELETE RESTRICT,
  test_date DATE NOT NULL,
  carrying_before NUMERIC(15,2) NOT NULL CHECK (carrying_before >= 0),
  recoverable_amount NUMERIC(15,2) NOT NULL CHECK (recoverable_amount >= 0),
  cap_carrying NUMERIC(15,2) NOT NULL CHECK (cap_carrying >= 0),
  amount NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  basis TEXT NOT NULL CHECK (length(btrim(basis)) > 0),
  gain_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  review_id UUID NULL REFERENCES fixed_asset_reviews(id) ON DELETE RESTRICT,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_fixed_asset_impairment_reversals_asset ON fixed_asset_impairment_reversals(company_id, asset_id, test_date);

CREATE OR REPLACE FUNCTION fixed_asset_impairment_reversals_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'سجل رد اضمحلال الأصول لا يُعدَّل ولا يُحذف';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_fixed_asset_impairment_reversals_append_only ON fixed_asset_impairment_reversals;
CREATE TRIGGER trg_fixed_asset_impairment_reversals_append_only BEFORE UPDATE OR DELETE ON fixed_asset_impairment_reversals
  FOR EACH ROW EXECUTE FUNCTION fixed_asset_impairment_reversals_guard();

DO $$
DECLARE t TEXT := 'fixed_asset_impairment_reversals';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;
