-- ==============================================================================
-- Migration 092: Fixed assets step C4a-3, significant parts (components) of an asset (additive)
-- fixed_assets.parent_asset_id: a component is a normal asset row (own class, life, method, salvage) linked to its parent.
-- fixed_asset_components: one row per component (UNIQUE component_asset_id), records the cost carved out of the parent,
--   the parent cost before the split and the reclassification journal when the classes use different asset accounts.
--   Append-only. The split is allowed only before the parent has any posted depreciation.
-- Rollback: only while the components have no posted depreciation: restore each parent cost to parent_cost_before,
--   reverse the reclassification journals, delete the component asset rows, then
--   DROP TABLE fixed_asset_components; DROP FUNCTION fixed_asset_components_guard();
--   ALTER TABLE fixed_assets DROP COLUMN parent_asset_id; delete the 092 row from schema_migrations.
-- ==============================================================================
ALTER TABLE fixed_assets ADD COLUMN IF NOT EXISTS parent_asset_id UUID NULL REFERENCES fixed_assets(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_fixed_assets_parent ON fixed_assets(parent_asset_id) WHERE parent_asset_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS fixed_asset_components (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  parent_asset_id UUID NOT NULL REFERENCES fixed_assets(id) ON DELETE RESTRICT,
  component_asset_id UUID NOT NULL REFERENCES fixed_assets(id) ON DELETE RESTRICT,
  carved_cost NUMERIC(15,2) NOT NULL CHECK (carved_cost > 0),
  parent_cost_before NUMERIC(15,2) NOT NULL CHECK (parent_cost_before > 0),
  reclass_journal_id UUID NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  note TEXT NULL,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fixed_asset_components_component UNIQUE (component_asset_id),
  CONSTRAINT ck_fixed_asset_components_distinct CHECK (parent_asset_id <> component_asset_id)
);
CREATE INDEX IF NOT EXISTS idx_fixed_asset_components_parent ON fixed_asset_components(company_id, parent_asset_id);

CREATE OR REPLACE FUNCTION fixed_asset_components_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'سجل مكونات الأصول لا يُعدَّل ولا يُحذف';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_fixed_asset_components_append_only ON fixed_asset_components;
CREATE TRIGGER trg_fixed_asset_components_append_only BEFORE UPDATE OR DELETE ON fixed_asset_components
  FOR EACH ROW EXECUTE FUNCTION fixed_asset_components_guard();

DO $$
DECLARE t TEXT := 'fixed_asset_components';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;
