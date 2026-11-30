-- ==============================================================================
-- Migration 109: sales quotations and sales orders (pre-invoice documents), additive
-- No posting and no GL effect. A quotation can be converted to an order, an order to a draft invoice.
-- Rollback: DROP TABLE IF EXISTS sales_document_lines; DROP TABLE IF EXISTS sales_documents;
--           delete the 109 row from schema_migrations.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS sales_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  doc_type VARCHAR(12) NOT NULL CHECK (doc_type IN ('quotation', 'order')),
  doc_no VARCHAR(30) NOT NULL,
  customer_id UUID NOT NULL,
  doc_date DATE NOT NULL DEFAULT CURRENT_DATE,
  valid_until DATE,
  status VARCHAR(12) NOT NULL CHECK (status IN ('draft', 'converted', 'rejected', 'open', 'invoiced', 'cancelled')),
  memo TEXT,
  total_amount NUMERIC(18, 2) NOT NULL DEFAULT 0,
  source_id UUID,
  invoice_id UUID,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_sales_documents_no UNIQUE (company_id, doc_type, doc_no),
  CONSTRAINT uq_sales_documents_company_id UNIQUE (company_id, id),
  CONSTRAINT fk_sales_documents_customer FOREIGN KEY (company_id, customer_id) REFERENCES sales_customers(company_id, id)
);

CREATE TABLE IF NOT EXISTS sales_document_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  document_id UUID NOT NULL,
  line_no INTEGER NOT NULL,
  item_id UUID NOT NULL,
  qty NUMERIC(18, 4) NOT NULL CHECK (qty > 0),
  unit_price NUMERIC(18, 4) NOT NULL CHECK (unit_price >= 0),
  discount_rate NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (discount_rate >= 0 AND discount_rate <= 100),
  tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  CONSTRAINT fk_sales_document_lines_doc FOREIGN KEY (company_id, document_id) REFERENCES sales_documents(company_id, id) ON DELETE CASCADE,
  CONSTRAINT uq_sales_document_lines UNIQUE (document_id, line_no)
);

CREATE INDEX IF NOT EXISTS idx_sales_documents_company ON sales_documents(company_id, doc_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_document_lines_doc ON sales_document_lines(company_id, document_id);

ALTER TABLE sales_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_documents FORCE ROW LEVEL SECURITY;
ALTER TABLE sales_document_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_document_lines FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sales_documents_tenant_isolation ON sales_documents;
CREATE POLICY sales_documents_tenant_isolation ON sales_documents
  TO an_app
  USING (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS sales_document_lines_tenant_isolation ON sales_document_lines;
CREATE POLICY sales_document_lines_tenant_isolation ON sales_document_lines
  TO an_app
  USING (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON sales_documents TO an_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON sales_document_lines TO an_app;
