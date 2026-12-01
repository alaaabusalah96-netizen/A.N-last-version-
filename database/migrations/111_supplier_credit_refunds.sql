-- ==============================================================================
-- Migration 111: Supplier credit refunds (additive)
-- When a supplier pays back credit held on an invoice (a return that followed full payment) as cash instead of
-- letting it be applied to another invoice, purch_supplier_credit_refunds records the refund voucher:
-- debit the cash register account, credit the supplier control account. The refunded amount consumes the credit
-- balance of the source invoice so it can neither be refunded twice nor applied to another invoice afterwards.
-- Append-only. Rollback: DROP TABLE purch_supplier_credit_refunds; DROP FUNCTION purch_credit_refund_guard(); delete the 111 row from schema_migrations.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS purch_supplier_credit_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL,
  source_invoice_id UUID NOT NULL,
  register_id UUID NOT NULL,
  refund_no VARCHAR(50) NULL,
  refund_date DATE NOT NULL DEFAULT CURRENT_DATE,
  amount NUMERIC(15,4) NOT NULL CHECK (amount > 0),
  memo TEXT NULL,
  journal_entry_id UUID NULL,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_purch_credit_refund_supplier FOREIGN KEY (supplier_id, company_id) REFERENCES purch_suppliers(id, company_id) ON DELETE RESTRICT,
  CONSTRAINT fk_purch_credit_refund_source FOREIGN KEY (source_invoice_id, company_id) REFERENCES purch_supplier_invoices(id, company_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_purch_credit_refund_source ON purch_supplier_credit_refunds(company_id, source_invoice_id);

CREATE OR REPLACE FUNCTION purch_credit_refund_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'سند استرداد رصيد المورد لا يُعدَّل ولا يُحذف';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_purch_credit_refund_append_only ON purch_supplier_credit_refunds;
CREATE TRIGGER trg_purch_credit_refund_append_only BEFORE UPDATE OR DELETE ON purch_supplier_credit_refunds
  FOR EACH ROW EXECUTE FUNCTION purch_credit_refund_guard();

DO $$
DECLARE t TEXT := 'purch_supplier_credit_refunds';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;
