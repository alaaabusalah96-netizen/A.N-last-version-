-- ==============================================================================
-- Migration 088: Standards engine step M0 (additive)
-- 1) journal_entries records the accounting framework in force on the entry date
--    (framework_code, country_code, profile_id), filled when the draft is created. NULL = no profile existed.
--    Existing rows stay NULL; no amount, account or status of any journal changes.
-- 2) company_policy_elections: the company's own choice where a standard allows more than one treatment
--    (for example PPE cost model vs revaluation model). Append-only history with valid_from; the allowed keys and values
--    are validated in code against the standard that permits them. No election = the system keeps its current behaviour.
-- Rollback: DROP TABLE company_policy_elections;
--           ALTER TABLE journal_entries DROP COLUMN framework_code, DROP COLUMN country_code, DROP COLUMN profile_id;
--           delete the 088 row from schema_migrations.
-- ==============================================================================
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS framework_code VARCHAR(30) NULL;
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS country_code VARCHAR(2) NULL;
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS profile_id UUID NULL;

CREATE TABLE IF NOT EXISTS company_policy_elections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  election_key VARCHAR(80) NOT NULL,
  election_value VARCHAR(80) NOT NULL,
  valid_from DATE NOT NULL,
  standard_ref VARCHAR(60) NOT NULL,
  note TEXT NULL,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_company_policy_elections UNIQUE (company_id, election_key, valid_from)
);
CREATE INDEX IF NOT EXISTS idx_company_policy_elections_lookup ON company_policy_elections(company_id, election_key, valid_from DESC);

CREATE OR REPLACE FUNCTION company_policy_elections_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'company_policy_elections is append-only: % not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_company_policy_elections_append_only ON company_policy_elections;
CREATE TRIGGER trg_company_policy_elections_append_only BEFORE UPDATE OR DELETE ON company_policy_elections
  FOR EACH ROW EXECUTE FUNCTION company_policy_elections_guard();

ALTER TABLE company_policy_elections ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_policy_elections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_policy_elections_tenant_isolation ON company_policy_elections;
CREATE POLICY company_policy_elections_tenant_isolation ON company_policy_elections
  TO an_app
  USING (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON company_policy_elections TO an_app;
REVOKE ALL ON company_policy_elections FROM PUBLIC, anon, authenticated;
