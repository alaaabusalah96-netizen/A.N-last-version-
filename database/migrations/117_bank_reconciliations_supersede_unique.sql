-- Migration 117: bank reconciliation duplicates — supersede instead of delete, then enforce uniqueness.
--
-- Why: fin_bank_reconciliations had no uniqueness on (company_id, bank_account_id, statement_end_date)
-- and completeReconciliation inserted with status='completed' straight away, so the same bank account and
-- statement date could be approved more than once. Live dev data already holds such a pair
-- (BNK-B2 / 2026-12-02). Two approved reconciliations for one period make the reconciliation register
-- ambiguous: which one is "the" reconciliation of that statement?
--
-- Policy (agreed): no DELETE anywhere. The oldest row (created_at, then id) stays 'completed'; every
-- later completed row for the same key becomes 'superseded' and points at the kept row through
-- superseded_by. Statement lines that were linked to a superseded row are re-pointed to the kept row so
-- no line is left without its reconciliation. A partial unique index then makes new duplicates impossible
-- for status='completed'.
--
-- Idempotent: superseded rows are no longer 'completed', so a second run finds nothing to supersede; the
-- index uses IF NOT EXISTS; the constraint is dropped and re-added with the same definition.
-- Reversible: set status back to 'completed', clear superseded_by, drop the index.

-- 1. Column that records which row replaced this one.
ALTER TABLE fin_bank_reconciliations
  ADD COLUMN IF NOT EXISTS superseded_by UUID NULL REFERENCES fin_bank_reconciliations(id) ON DELETE SET NULL;

-- 2. The status CHECK must accept the new state.
ALTER TABLE fin_bank_reconciliations DROP CONSTRAINT IF EXISTS fin_bank_reconciliations_status_check;
ALTER TABLE fin_bank_reconciliations
  ADD CONSTRAINT fin_bank_reconciliations_status_check
  CHECK (status IN ('draft', 'completed', 'superseded'));

-- 3. Keep the oldest completed row per key; mark the rest superseded.
WITH ranked AS (
  SELECT id,
         first_value(id) OVER (
           PARTITION BY company_id, bank_account_id, statement_end_date
           ORDER BY created_at ASC, id ASC
         ) AS keep_id,
         row_number() OVER (
           PARTITION BY company_id, bank_account_id, statement_end_date
           ORDER BY created_at ASC, id ASC
         ) AS rn
    FROM fin_bank_reconciliations
   WHERE status = 'completed'
)
UPDATE fin_bank_reconciliations r
   SET status = 'superseded',
       superseded_by = k.keep_id
  FROM ranked k
 WHERE r.id = k.id
   AND k.rn > 1;

-- 4. Move the statement lines of every superseded row onto the kept row.
UPDATE fin_bank_statement_lines l
   SET reconciliation_id = r.superseded_by
  FROM fin_bank_reconciliations r
 WHERE l.reconciliation_id = r.id
   AND r.status = 'superseded'
   AND r.superseded_by IS NOT NULL;

-- 5. Uniqueness for the live state only: one completed reconciliation per account and statement date.
CREATE UNIQUE INDEX IF NOT EXISTS uq_fin_bank_reconciliations_completed_period
  ON fin_bank_reconciliations (company_id, bank_account_id, statement_end_date)
  WHERE status = 'completed';

-- 6. Record what was superseded: NOTICE in the server log plus one audit_logs row (the migration record).
DO $$
DECLARE
  superseded_count INTEGER;
  company_codes TEXT;
BEGIN
  SELECT count(*), string_agg(DISTINCT c.code, ', ' ORDER BY c.code)
    INTO superseded_count, company_codes
    FROM fin_bank_reconciliations r
    JOIN companies c ON c.id = r.company_id
   WHERE r.status = 'superseded';

  RAISE NOTICE 'Migration 117: superseded % bank reconciliation row(s); companies: %',
    superseded_count, COALESCE(company_codes, '-');

  IF superseded_count > 0 THEN
    INSERT INTO audit_logs (action, entity_type, metadata)
    VALUES (
      'migration.bank_reconciliations_superseded',
      'fin_bank_reconciliations',
      jsonb_build_object(
        'migration', '117',
        'superseded_count', superseded_count,
        'companies', COALESCE(company_codes, '')
      )
    );
  END IF;
END $$;
