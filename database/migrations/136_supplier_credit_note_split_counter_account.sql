-- ==============================================================================
-- Migration 136: a split supplier credit note has no single counter account
--
-- WHY: migration 112 made purch_supplier_credit_notes.counter_account_id NOT NULL, and migration 123 added
-- the split path (the note is shared between inventory and cost of sales, so it has two accounts and no
-- single counter account). The split path inserts NULL there, so issuing a split note fails at the INSERT
-- and rolls back. On the live database no split note has ever been stored. This lets the column be NULL
-- only for a split note; a manual note must still name its counter account.
--
-- SAFE: DROP NOT NULL is metadata only. The CHECK is validated against the existing rows (a read), it
-- changes none of them. No UPDATE, no DELETE, no DROP of data. Re-runnable.
--
-- ROLLBACK (only valid while no split note with a NULL counter account exists):
--   ALTER TABLE purch_supplier_credit_notes DROP CONSTRAINT IF EXISTS purch_scn_counter_or_split_chk;
--   ALTER TABLE purch_supplier_credit_notes ALTER COLUMN counter_account_id SET NOT NULL;
--   DELETE FROM schema_migrations WHERE version LIKE '136%';
-- ==============================================================================

ALTER TABLE purch_supplier_credit_notes ALTER COLUMN counter_account_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'purch_scn_counter_or_split_chk'
       AND conrelid = 'purch_supplier_credit_notes'::regclass
  ) THEN
    ALTER TABLE purch_supplier_credit_notes
      ADD CONSTRAINT purch_scn_counter_or_split_chk
      CHECK (counter_account_id IS NOT NULL OR split_price_difference IS TRUE);
  END IF;
END $$;
