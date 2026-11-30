-- ==============================================================================
-- Migration 110: integrity guards for sales quotations and orders, additive
-- Item and invoice references, valid-until check, one order per quotation, one order per invoice.
-- Rollback: ALTER TABLE sales_document_lines DROP CONSTRAINT IF EXISTS fk_sales_document_lines_item;
--           ALTER TABLE sales_documents DROP CONSTRAINT IF EXISTS fk_sales_documents_invoice;
--           ALTER TABLE sales_documents DROP CONSTRAINT IF EXISTS ck_sales_documents_valid_until;
--           DROP INDEX IF EXISTS uq_sales_documents_order_per_quotation;
--           DROP INDEX IF EXISTS uq_sales_documents_invoice;
--           delete the 110 row from schema_migrations.
-- ==============================================================================
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_sales_document_lines_item') THEN
    ALTER TABLE sales_document_lines
      ADD CONSTRAINT fk_sales_document_lines_item FOREIGN KEY (item_id, company_id)
      REFERENCES inv_items(id, company_id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_sales_documents_invoice') THEN
    ALTER TABLE sales_documents
      ADD CONSTRAINT fk_sales_documents_invoice FOREIGN KEY (company_id, invoice_id)
      REFERENCES sales_invoices(company_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_sales_documents_valid_until') THEN
    ALTER TABLE sales_documents
      ADD CONSTRAINT ck_sales_documents_valid_until CHECK (valid_until IS NULL OR valid_until >= doc_date);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_documents_order_per_quotation
  ON sales_documents (company_id, source_id) WHERE doc_type = 'order' AND source_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_sales_documents_invoice
  ON sales_documents (company_id, invoice_id) WHERE invoice_id IS NOT NULL;
