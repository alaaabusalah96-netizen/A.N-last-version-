-- ==============================================================================
-- Migration 094: Design C step C1, profit or loss category per account (additive)
-- account_pl_categories: the company maps an income or expense account to an IFRS 18 statement of profit or loss category
--   (operating, investing, financing, income_taxes; IFRS 18 para 47, read on ifrs.org; effective for periods beginning on or after 1 January 2027,
--   Egypt adoption NOT VERIFIED). An account with no row stays in operating and the income statement reports how many are unclassified.
--   No defaults are seeded: the mapping is entered from the screen only. The mapping never changes a posted amount or the net result.
-- Rollback: DROP TABLE account_pl_categories; and delete the 094 row from schema_migrations. No journal data is touched.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS account_pl_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  category VARCHAR(20) NOT NULL CHECK (category IN ('operating','investing','financing','income_taxes')),
  updated_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_account_pl_categories UNIQUE (company_id, account_id)
);
DO $$
DECLARE t TEXT := 'account_pl_categories';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;
