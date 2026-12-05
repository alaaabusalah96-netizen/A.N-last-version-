-- 148: fleet trip/expense numbering without a company-wide advisory lock (additive)
-- Both tables already have UNIQUE (company_id, seq) and UNIQUE (company_id, trip_no/expense_no),
-- so a race now surfaces as a unique violation instead of a duplicate number.
INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
SELECT company_id, 'fleet_trip', 'TRP', MAX(seq) + 1, now() FROM fleet_trips GROUP BY company_id
ON CONFLICT (company_id, doc_type) DO NOTHING;

INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
SELECT company_id, 'fleet_expense', 'FEX', MAX(seq) + 1, now() FROM fleet_expenses GROUP BY company_id
ON CONFLICT (company_id, doc_type) DO NOTHING;
