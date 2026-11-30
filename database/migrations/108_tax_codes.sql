-- ==============================================================================
-- Migration 108: tax codes (named VAT rates per company), additive
-- A tax code is a named rate (for example VAT14 = 14%) selected on invoice lines. The line still
-- stores its own tax_rate, so posted documents never change when a code is edited or deactivated.
-- Rollback: DROP TABLE IF EXISTS tax_codes; delete the 108 row from schema_migrations.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS tax_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code VARCHAR(30) NOT NULL,
  name_ar VARCHAR(120) NOT NULL,
  rate NUMERIC(5, 2) NOT NULL CHECK (rate >= 0 AND rate <= 100),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_tax_codes_company_code UNIQUE (company_id, code),
  CONSTRAINT uq_tax_codes_company_id UNIQUE (company_id, id)
);

CREATE INDEX IF NOT EXISTS idx_tax_codes_company ON tax_codes(company_id, code);

ALTER TABLE tax_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_codes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tax_codes_tenant_isolation ON tax_codes;
CREATE POLICY tax_codes_tenant_isolation ON tax_codes
  TO an_app
  USING (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON tax_codes TO an_app;
