-- ==============================================================================
-- Migration 112: Standalone supplier credit notes (additive)
-- A supplier credit note reduces what is owed on a posted supplier invoice without returning goods (price
-- adjustment, rebate, discount after invoicing): debit supplier control, credit a counter account chosen by the user.
-- It has no stock effect. The amount counts like a posted return, so it can create supplier credit that is then
-- applied to another invoice or refunded as cash (migrations 099 and 111).
-- Append-only. Rollback: DROP TABLE purch_supplier_credit_notes; DROP FUNCTION purch_credit_note_guard(); delete the 112 row from schema_migrations.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS purch_supplier_credit_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL,
  invoice_id UUID NOT NULL,
  note_no VARCHAR(50) NULL,
  note_date DATE NOT NULL DEFAULT CURRENT_DATE,
  amount NUMERIC(15,4) NOT NULL CHECK (amount > 0),
  counter_account_id UUID NOT NULL,
  reason TEXT NULL,
  journal_entry_id UUID NULL,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_purch_credit_note_supplier FOREIGN KEY (supplier_id, company_id) REFERENCES purch_suppliers(id, company_id) ON DELETE RESTRICT,
  CONSTRAINT fk_purch_credit_note_invoice FOREIGN KEY (invoice_id, company_id) REFERENCES purch_supplier_invoices(id, company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_purch_credit_note_invoice ON purch_supplier_credit_notes(company_id, invoice_id);

CREATE OR REPLACE FUNCTION purch_credit_note_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'إشعار دائن المورد لا يُعدَّل ولا يُحذف';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_purch_credit_note_append_only ON purch_supplier_credit_notes;
CREATE TRIGGER trg_purch_credit_note_append_only BEFORE UPDATE OR DELETE ON purch_supplier_credit_notes
  FOR EACH ROW EXECUTE FUNCTION purch_credit_note_guard();

DO $$
DECLARE t TEXT := 'purch_supplier_credit_notes';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;
