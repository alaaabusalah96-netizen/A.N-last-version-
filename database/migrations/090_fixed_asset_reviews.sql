-- ==============================================================================
-- Migration 090: Fixed assets step C4a-2 (additive)
-- fixed_assets.rate_basis: how a declining-balance annual rate applies. 'annual_effective' means book value falls by exactly
--   the rate over 12 months; 'nominal_monthly' means rate / 12 each month. Existing rows get 'nominal_monthly' so no
--   existing result changes. New rows must state it.
-- fixed_asset_reviews: history log of reviews of useful life, residual value and method. Prospective only (IAS 16 para 51,
--   IAS 8 para 36-38). Rows are never updated or deleted by the application.
-- Rollback: DROP TABLE fixed_asset_reviews; DROP FUNCTION fixed_asset_reviews_guard(); ALTER TABLE fixed_assets DROP COLUMN rate_basis; delete the 090 row from schema_migrations.
-- ==============================================================================
ALTER TABLE fixed_assets ADD COLUMN IF NOT EXISTS rate_basis VARCHAR(20) NOT NULL DEFAULT 'nominal_monthly'
  CHECK (rate_basis IN ('annual_effective', 'nominal_monthly'));

CREATE TABLE IF NOT EXISTS fixed_asset_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES fixed_assets(id) ON DELETE RESTRICT,
  effective_month DATE NOT NULL CHECK (effective_month = date_trunc('month', effective_month)::date),
  reason TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  opening_accumulated NUMERIC(15,2) NOT NULL CHECK (opening_accumulated >= 0),
  remaining_life_months INTEGER NOT NULL CHECK (remaining_life_months > 0 AND remaining_life_months <= 1200),
  salvage_value NUMERIC(15,2) NOT NULL CHECK (salvage_value >= 0),
  method VARCHAR(30) NOT NULL CHECK (method IN ('straight_line', 'declining_balance')),
  declining_rate NUMERIC(7,4) NULL CHECK (declining_rate IS NULL OR (declining_rate > 0 AND declining_rate <= 1)),
  rate_basis VARCHAR(20) NOT NULL CHECK (rate_basis IN ('annual_effective', 'nominal_monthly')),
  prev_remaining_life_months INTEGER NULL,
  prev_salvage_value NUMERIC(15,2) NULL,
  prev_method VARCHAR(30) NULL,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fixed_asset_reviews UNIQUE (asset_id, effective_month),
  CONSTRAINT ck_fixed_asset_reviews_rate CHECK ((method = 'declining_balance') = (declining_rate IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_fixed_asset_reviews_asset ON fixed_asset_reviews(company_id, asset_id);

CREATE OR REPLACE FUNCTION fixed_asset_reviews_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'سجل مراجعات الأصول لا يُعدَّل ولا يُحذف';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_fixed_asset_reviews_append_only ON fixed_asset_reviews;
CREATE TRIGGER trg_fixed_asset_reviews_append_only BEFORE UPDATE OR DELETE ON fixed_asset_reviews
  FOR EACH ROW EXECUTE FUNCTION fixed_asset_reviews_guard();

DO $$
DECLARE t TEXT := 'fixed_asset_reviews';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;
