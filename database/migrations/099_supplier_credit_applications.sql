-- ==============================================================================
-- Migration 099: Supplier credit applications (additive)
-- When a purchase return follows full payment, the supplier owes the company (a debit balance on that invoice).
-- purch_supplier_credit_applications moves that credit to another open invoice of the same supplier. The supplier
-- control account (accounts payable) does not change, so no journal entry is posted: only the invoice-level balances move.
-- Append-only. The service caps each application at the credit left on the source invoice and the amount open on the target.
-- Rollback: DROP TABLE purch_supplier_credit_applications; DROP FUNCTION purch_credit_application_guard(); delete the 099 row from schema_migrations.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS purch_supplier_credit_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL,
  source_invoice_id UUID NOT NULL,
  target_invoice_id UUID NOT NULL,
  application_no VARCHAR(50) NULL,
  application_date DATE NOT NULL DEFAULT CURRENT_DATE,
  amount NUMERIC(15,4) NOT NULL CHECK (amount > 0),
  memo TEXT NULL,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_purch_credit_app_distinct CHECK (source_invoice_id <> target_invoice_id),
  CONSTRAINT fk_purch_credit_app_supplier FOREIGN KEY (supplier_id, company_id) REFERENCES purch_suppliers(id, company_id) ON DELETE RESTRICT,
  CONSTRAINT fk_purch_credit_app_source FOREIGN KEY (source_invoice_id, company_id) REFERENCES purch_supplier_invoices(id, company_id) ON DELETE RESTRICT,
  CONSTRAINT fk_purch_credit_app_target FOREIGN KEY (target_invoice_id, company_id) REFERENCES purch_supplier_invoices(id, company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_purch_credit_app_source ON purch_supplier_credit_applications(company_id, source_invoice_id);
CREATE INDEX IF NOT EXISTS idx_purch_credit_app_target ON purch_supplier_credit_applications(company_id, target_invoice_id);

CREATE OR REPLACE FUNCTION purch_credit_application_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'تطبيق رصيد المورد لا يُعدَّل ولا يُحذف';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_purch_credit_app_append_only ON purch_supplier_credit_applications;
CREATE TRIGGER trg_purch_credit_app_append_only BEFORE UPDATE OR DELETE ON purch_supplier_credit_applications
  FOR EACH ROW EXECUTE FUNCTION purch_credit_application_guard();

DO $$
DECLARE t TEXT := 'purch_supplier_credit_applications';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;
