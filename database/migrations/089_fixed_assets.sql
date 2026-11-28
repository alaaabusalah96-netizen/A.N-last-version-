-- ==============================================================================
-- Migration 089: Fixed assets and depreciation, step C4a (additive)
-- fixed_asset_classes: a class carries its three GL accounts (asset, accumulated depreciation, depreciation expense).
--   No useful life, rate or salvage is seeded: every value is entered by the company.
-- fixed_assets: one row per asset with cost, salvage value, useful life in months, method and start convention.
-- fixed_asset_depr_runs: one posted depreciation run per company and month (UNIQUE), linked to its journal entry.
-- fixed_asset_depr_lines: the amount charged to each asset in a run, with accumulated depreciation after the run.
-- Nothing existing changes: no journal, account or setting is touched by this migration.
-- Rollback: DROP TABLE fixed_asset_depr_lines, fixed_asset_depr_runs, fixed_assets, fixed_asset_classes;
--           delete the 089 row from schema_migrations. (Posted journal entries made by a run stay and must be reversed first.)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS fixed_asset_classes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code VARCHAR(40) NOT NULL,
  name_ar VARCHAR(200) NOT NULL,
  asset_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  accum_depr_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  depr_expense_account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fixed_asset_classes_code UNIQUE (company_id, code),
  CONSTRAINT ck_fixed_asset_classes_distinct CHECK (
    asset_account_id <> accum_depr_account_id AND asset_account_id <> depr_expense_account_id AND accum_depr_account_id <> depr_expense_account_id)
);

CREATE TABLE IF NOT EXISTS fixed_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  class_id UUID NOT NULL REFERENCES fixed_asset_classes(id) ON DELETE RESTRICT,
  asset_no VARCHAR(40) NOT NULL,
  name_ar VARCHAR(250) NOT NULL,
  acquisition_date DATE NOT NULL,
  in_service_date DATE NOT NULL,
  cost NUMERIC(15,2) NOT NULL CHECK (cost > 0),
  salvage_value NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (salvage_value >= 0),
  useful_life_months INTEGER NOT NULL CHECK (useful_life_months > 0 AND useful_life_months <= 1200),
  method VARCHAR(30) NOT NULL CHECK (method IN ('straight_line', 'declining_balance')),
  declining_rate NUMERIC(7,4) NULL CHECK (declining_rate IS NULL OR (declining_rate > 0 AND declining_rate <= 1)),
  start_convention VARCHAR(30) NOT NULL CHECK (start_convention IN ('in_service_month', 'following_month', 'daily_prorata')),
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'fully_depreciated')),
  note TEXT NULL,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fixed_assets_no UNIQUE (company_id, asset_no),
  CONSTRAINT ck_fixed_assets_salvage CHECK (salvage_value < cost),
  CONSTRAINT ck_fixed_assets_service_date CHECK (in_service_date >= acquisition_date),
  CONSTRAINT ck_fixed_assets_rate CHECK ((method = 'declining_balance') = (declining_rate IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_fixed_assets_class ON fixed_assets(company_id, class_id);

CREATE TABLE IF NOT EXISTS fixed_asset_depr_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  period_end DATE NOT NULL,
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  total_amount NUMERIC(15,2) NOT NULL CHECK (total_amount > 0),
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fixed_asset_depr_runs_period UNIQUE (company_id, period_end),
  CONSTRAINT ck_fixed_asset_depr_runs_month_end CHECK (period_end = (date_trunc('month', period_end) + interval '1 month - 1 day')::date)
);

CREATE TABLE IF NOT EXISTS fixed_asset_depr_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  run_id UUID NOT NULL REFERENCES fixed_asset_depr_runs(id) ON DELETE RESTRICT,
  asset_id UUID NOT NULL REFERENCES fixed_assets(id) ON DELETE RESTRICT,
  period_end DATE NOT NULL,
  amount NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  accumulated_after NUMERIC(15,2) NOT NULL CHECK (accumulated_after > 0),
  CONSTRAINT uq_fixed_asset_depr_lines UNIQUE (asset_id, period_end)
);
CREATE INDEX IF NOT EXISTS idx_fixed_asset_depr_lines_run ON fixed_asset_depr_lines(run_id);

-- Tenant isolation (same pattern as the other tenant tables) and standard app grants.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['fixed_asset_classes', 'fixed_assets', 'fixed_asset_depr_runs', 'fixed_asset_depr_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
    EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
  END LOOP;
END $$;
