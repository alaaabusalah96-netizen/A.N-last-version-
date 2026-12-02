-- Migration 120: make "no overlapping accounting periods for one company" a database guarantee.
-- Why: periodService.createPeriod rejects overlaps, but SQL backfills (116, 119) bypass it. Migration
-- 119 created a duplicate 2026-11 period for a company whose existing period had a different code,
-- because its ON CONFLICT only covers (company_id, code). The overlap had to be cleaned by hand.
-- Additive and reversible: one extension and one constraint; DROP CONSTRAINT undoes it.
-- Precondition measured on live before writing this: 0 overlapping pairs.
CREATE EXTENSION IF NOT EXISTS btree_gist;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'excl_accounting_periods_no_overlap'
       AND conrelid = 'accounting_periods'::regclass
  ) THEN
    ALTER TABLE accounting_periods
      ADD CONSTRAINT excl_accounting_periods_no_overlap
      EXCLUDE USING gist (company_id WITH =, daterange(start_date, end_date, '[]') WITH &&);
  END IF;
END $$;
