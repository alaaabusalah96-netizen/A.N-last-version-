-- ==============================================================================
-- Migration 095: Fixed assets, replacement of a part of an asset that already depreciates (additive)
-- IAS 16 para 13 (the replaced part is derecognised, the new part is capitalised), para 68 (gain or loss in profit or loss),
-- para 70 (when the replaced part has no known cost the user states an estimate and its basis).
-- fixed_asset_part_replacements: one row per replacement. It records the cost and the share of accumulated depreciation of the
--   removed part, the proceeds, the loss or gain, the journal entry and the new part asset. Append-only.
--   after_period_end is the last month-end with posted depreciation for the asset when the replacement was recorded;
--   the share of accumulated depreciation is taken off the asset's accumulated depreciation until a later month is posted.
-- Rollback (only when no depreciation was posted after the replacement): reverse each replacement journal, restore the asset cost
--   (cost + cost_removed), delete the new part asset row, then
--   DROP TABLE fixed_asset_part_replacements; DROP FUNCTION fixed_asset_part_replacements_guard();
--   delete the 095 row from schema_migrations.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS fixed_asset_part_replacements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES fixed_assets(id) ON DELETE RESTRICT,
  new_part_asset_id UUID NOT NULL REFERENCES fixed_assets(id) ON DELETE RESTRICT,
  replacement_date DATE NOT NULL,
  after_period_end DATE NULL,
  cost_removed NUMERIC(15,2) NOT NULL CHECK (cost_removed > 0),
  accumulated_removed NUMERIC(15,2) NOT NULL CHECK (accumulated_removed >= 0),
  carrying_removed NUMERIC(15,2) NOT NULL CHECK (carrying_removed >= 0),
  allocation TEXT NOT NULL CHECK (allocation IN ('proportional', 'manual')),
  cost_basis TEXT NOT NULL CHECK (length(btrim(cost_basis)) > 0),
  proceeds NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (proceeds >= 0),
  gain_loss NUMERIC(15,2) NOT NULL,
  replacement_cost NUMERIC(15,2) NOT NULL CHECK (replacement_cost > 0),
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  note TEXT NULL,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fixed_asset_part_replacements_new UNIQUE (new_part_asset_id),
  CONSTRAINT ck_fixed_asset_part_replacements_carrying CHECK (carrying_removed = cost_removed - accumulated_removed),
  CONSTRAINT ck_fixed_asset_part_replacements_gl CHECK (gain_loss = proceeds - carrying_removed)
);
CREATE INDEX IF NOT EXISTS idx_fixed_asset_part_replacements_asset ON fixed_asset_part_replacements(company_id, asset_id);

CREATE OR REPLACE FUNCTION fixed_asset_part_replacements_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'سجل استبدال أجزاء الأصول لا يُعدَّل ولا يُحذف';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_fixed_asset_part_replacements_append_only ON fixed_asset_part_replacements;
CREATE TRIGGER trg_fixed_asset_part_replacements_append_only BEFORE UPDATE OR DELETE ON fixed_asset_part_replacements
  FOR EACH ROW EXECUTE FUNCTION fixed_asset_part_replacements_guard();

DO $$
DECLARE t TEXT := 'fixed_asset_part_replacements';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;
