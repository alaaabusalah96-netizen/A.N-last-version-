-- 149: approval policy versioning without a company-wide advisory lock (additive)
-- uq_approval_policies_version UNIQUE (company_id, document_type, version) still prevents duplicates.
INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
SELECT company_id, 'approval_policy:' || document_type, NULL, MAX(version) + 1, now()
FROM approval_policies
GROUP BY company_id, document_type
ON CONFLICT (company_id, doc_type) DO NOTHING;
