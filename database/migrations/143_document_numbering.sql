-- 142: document numbering redesign (additive only)
-- 1. document_numbering_policies: per-company numbering policy with safe code fallbacks
-- 2. global gap-tolerant draft sequences (draft numbers are never reused)
-- 3. uniqueness of posted invoice numbers per company
-- 4. composite index for keyset pagination of the invoice list
-- NOTE: the migration runner wraps each migration in a transaction, so
-- CREATE INDEX CONCURRENTLY cannot be used here; both indexes are plain
-- CREATE INDEX IF NOT EXISTS (small tables, brief lock).

CREATE TABLE IF NOT EXISTS document_numbering_policies (
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  doc_type VARCHAR(50) NOT NULL,
  mode VARCHAR(20) NOT NULL DEFAULT 'gapless_posted',
  prefix VARCHAR(20) NULL,
  number_width INT NOT NULL DEFAULT 6,
  allocation_point VARCHAR(20) NOT NULL DEFAULT 'on_posting',
  fiscal_year_reset BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, doc_type)
);

ALTER TABLE document_numbering_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_numbering_policies FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS document_numbering_policies_tenant_isolation ON document_numbering_policies;
CREATE POLICY document_numbering_policies_tenant_isolation ON document_numbering_policies
  TO an_app
  USING (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON document_numbering_policies TO an_app;

-- Global draft sequences: one per draft doc type. Draft numbers are gap-tolerant
-- and never reused; the official number is still allocated at posting time.
CREATE SEQUENCE IF NOT EXISTS draft_seq_sales_invoice_draft;
CREATE SEQUENCE IF NOT EXISTS draft_seq_sales_return_draft;
CREATE SEQUENCE IF NOT EXISTS draft_seq_sales_collection_draft;

GRANT USAGE, SELECT ON SEQUENCE draft_seq_sales_invoice_draft TO an_app;
GRANT USAGE, SELECT ON SEQUENCE draft_seq_sales_return_draft TO an_app;
GRANT USAGE, SELECT ON SEQUENCE draft_seq_sales_collection_draft TO an_app;

-- Posted invoice numbers must be unique per company (drafts keep invoice_no NULL,
-- and NULLs are distinct in a unique index).
CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_invoices_company_invoice_no
  ON sales_invoices(company_id, invoice_no);

-- Posting idempotency: a client retry carrying the same key returns the already
-- posted invoice instead of an error. NULL for drafts and for key-less posts.
ALTER TABLE sales_invoices ADD COLUMN IF NOT EXISTS post_idempotency_key VARCHAR(100) NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_invoices_company_post_idem_key
  ON sales_invoices(company_id, post_idempotency_key)
  WHERE post_idempotency_key IS NOT NULL;
