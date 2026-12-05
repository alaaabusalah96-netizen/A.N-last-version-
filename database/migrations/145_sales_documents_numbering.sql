-- 145: remove the sales_documents advisory lock dependency (additive)
-- 1. Unique document numbers per (company, doc_type) so a race cannot create duplicates.
-- 2. Seed the atomic counter from existing numbers so allocation continues where COUNT()+1 left off.
CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_documents_company_type_no
  ON sales_documents(company_id, doc_type, doc_no);

INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
SELECT d.company_id,
       'sales_document:' || d.doc_type,
       CASE d.doc_type WHEN 'quotation' THEN 'QUO' ELSE 'SO' END,
       MAX(NULLIF(regexp_replace(d.doc_no, '^[A-Z]+-', ''), '')::bigint) + 1,
       now()
FROM sales_documents d
WHERE d.doc_no ~ '^[A-Z]+-[0-9]+$'
GROUP BY d.company_id, d.doc_type
ON CONFLICT (company_id, doc_type) DO NOTHING;
