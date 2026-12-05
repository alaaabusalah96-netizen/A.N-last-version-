-- 151: counter seeds must not ignore numbers written in another format
--
-- 145 and 146 seeded the counters with MAX() over doc_no matching '^[A-Z]+-[0-9]+$' only. A document numbered
-- SR-2026-000045 (a second dash, or a prefix of a different shape) was invisible to that MAX, so a counter could
-- start BELOW a number already in use and the first new document collided with the unique index and answered 409.
-- This re-seeds from the trailing digit run of ANY format.
--
-- It only ever raises a counter: the UPDATE is limited to rows where the stored counter is still behind, so a
-- counter that is already ahead is left exactly as it is.
--
-- What this seed reads is the TRAILING run of digits. That is the counter for every numbering format the platform
-- produces (SINV-000015, SR-2026-000045, JE-000123). A format that puts a non-counter segment last
-- (for example INV-000045-2026) would be read as 2026 and overstate the counter: it would skip numbers, never
-- reuse one. Understating is what causes a 409; overstating only leaves a gap.

WITH used AS (
  SELECT d.company_id,
         'sales_document:' || d.doc_type AS doc_type,
         MAX(NULLIF(substring(d.doc_no from '([0-9]+)$'), '')::bigint) AS max_used
    FROM sales_documents d
   WHERE d.doc_no ~ '[0-9]+$'
   GROUP BY d.company_id, d.doc_type
  UNION ALL
  SELECT s.company_id,
         'stock_document:' || s.doc_type,
         MAX(NULLIF(substring(s.doc_no from '([0-9]+)$'), '')::bigint)
    FROM inv_stock_documents s
   WHERE s.doc_no ~ '[0-9]+$'
   GROUP BY s.company_id, s.doc_type
  UNION ALL
  SELECT i.company_id,
         'sales_invoice',
         MAX(NULLIF(substring(i.invoice_no from '([0-9]+)$'), '')::bigint)
    FROM sales_invoices i
   WHERE i.invoice_no ~ '[0-9]+$'
   GROUP BY i.company_id
  UNION ALL
  SELECT j.company_id,
         'journal_entry',
         MAX(NULLIF(substring(j.entry_no from '([0-9]+)$'), '')::bigint)
    FROM journal_entries j
   WHERE j.entry_no ~ '[0-9]+$'
   GROUP BY j.company_id
  UNION ALL
  SELECT g.company_id,
         'goods_receipt',
         MAX(NULLIF(substring(g.grn_no from '([0-9]+)$'), '')::bigint)
    FROM purch_grn g
   WHERE g.grn_no ~ '[0-9]+$'
   GROUP BY g.company_id
)
UPDATE accounting_sequences a
   SET next_value = u.max_used + 1,
       updated_at = now()
  FROM used u
 WHERE a.company_id = u.company_id
   AND a.doc_type = u.doc_type
   AND u.max_used IS NOT NULL
   AND a.next_value <= u.max_used;

-- A company/type that has documents but no counter row at all still needs one, or the allocator starts at 1.
INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
SELECT d.company_id,
       'sales_document:' || d.doc_type,
       CASE d.doc_type WHEN 'quotation' THEN 'QUO' ELSE 'SO' END,
       MAX(NULLIF(substring(d.doc_no from '([0-9]+)$'), '')::bigint) + 1,
       now()
  FROM sales_documents d
 WHERE d.doc_no ~ '[0-9]+$'
 GROUP BY d.company_id, d.doc_type
ON CONFLICT (company_id, doc_type) DO NOTHING;

INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
SELECT s.company_id,
       'stock_document:' || s.doc_type,
       CASE s.doc_type WHEN 'receipt' THEN 'SR' WHEN 'issue' THEN 'SI' WHEN 'adjustment' THEN 'SA' ELSE 'ST' END,
       MAX(NULLIF(substring(s.doc_no from '([0-9]+)$'), '')::bigint) + 1,
       now()
  FROM inv_stock_documents s
 WHERE s.doc_no ~ '[0-9]+$'
 GROUP BY s.company_id, s.doc_type
ON CONFLICT (company_id, doc_type) DO NOTHING;

INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
SELECT i.company_id, 'sales_invoice', 'SINV',
       MAX(NULLIF(substring(i.invoice_no from '([0-9]+)$'), '')::bigint) + 1, now()
  FROM sales_invoices i
 WHERE i.invoice_no ~ '[0-9]+$'
 GROUP BY i.company_id
ON CONFLICT (company_id, doc_type) DO NOTHING;

INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
SELECT j.company_id, 'journal_entry', 'JE',
       MAX(NULLIF(substring(j.entry_no from '([0-9]+)$'), '')::bigint) + 1, now()
  FROM journal_entries j
 WHERE j.entry_no ~ '[0-9]+$'
 GROUP BY j.company_id
ON CONFLICT (company_id, doc_type) DO NOTHING;

INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
SELECT g.company_id, 'goods_receipt', 'GRN',
       MAX(NULLIF(substring(g.grn_no from '([0-9]+)$'), '')::bigint) + 1, now()
  FROM purch_grn g
 WHERE g.grn_no ~ '[0-9]+$'
 GROUP BY g.company_id
ON CONFLICT (company_id, doc_type) DO NOTHING;
