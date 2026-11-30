-- ==============================================================================
-- Migration 101: Stock document reversals (additive)
-- A stock document is reversed by posting a counter document (receipt <-> issue, adjustment up <-> down,
-- transfer back) so quantity, value and the journal entry move together (A110/A111).
-- inv_stock_document_reversals links the original document to its counter document, once only.
-- Append-only. No existing row is modified.
-- Rollback: DROP TABLE inv_stock_document_reversals; DROP FUNCTION inv_stock_doc_reversal_guard(); delete the 101 row from schema_migrations.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS inv_stock_document_reversals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  original_document_id UUID NOT NULL,
  reversal_document_id UUID NOT NULL,
  reason TEXT NOT NULL,
  created_by UUID NULL REFERENCES platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_inv_stock_doc_reversal_original UNIQUE (company_id, original_document_id),
  CONSTRAINT uq_inv_stock_doc_reversal_counter UNIQUE (company_id, reversal_document_id),
  CONSTRAINT chk_inv_stock_doc_reversal_distinct CHECK (original_document_id <> reversal_document_id),
  CONSTRAINT fk_inv_stock_doc_reversal_original FOREIGN KEY (original_document_id, company_id) REFERENCES inv_stock_documents(id, company_id) ON DELETE RESTRICT,
  CONSTRAINT fk_inv_stock_doc_reversal_counter FOREIGN KEY (reversal_document_id, company_id) REFERENCES inv_stock_documents(id, company_id) ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION inv_stock_doc_reversal_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'عكس مستند المخزون لا يُعدَّل ولا يُحذف';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_inv_stock_doc_reversal_append_only ON inv_stock_document_reversals;
CREATE TRIGGER trg_inv_stock_doc_reversal_append_only BEFORE UPDATE OR DELETE ON inv_stock_document_reversals
  FOR EACH ROW EXECUTE FUNCTION inv_stock_doc_reversal_guard();

DO $$
DECLARE t TEXT := 'inv_stock_document_reversals';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;
