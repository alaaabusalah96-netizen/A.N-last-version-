-- 146: remove the company-wide stock document advisory lock (additive)
-- inv_stock_documents already has UNIQUE (company_id, doc_no) (migration 066), so a
-- numbering race surfaces as a unique violation instead of a duplicate. The counter is
-- seeded from existing numbers so allocation continues where COUNT()+1 left off.
INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
SELECT d.company_id,
       'stock_document:' || d.doc_type,
       CASE d.doc_type WHEN 'receipt' THEN 'SR' WHEN 'issue' THEN 'SI' WHEN 'adjustment' THEN 'SA' ELSE 'ST' END,
       MAX(NULLIF(regexp_replace(d.doc_no, '^[A-Z]+-', ''), '')::bigint) + 1,
       now()
FROM inv_stock_documents d
WHERE d.doc_no ~ '^[A-Z]+-[0-9]+$'
GROUP BY d.company_id, d.doc_type
ON CONFLICT (company_id, doc_type) DO NOTHING;
