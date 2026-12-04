-- ==============================================================================
-- Migration 134: cancelling a shipped intercompany transfer, and linking a return
--
-- WHY: migration 086 allows status ('shipped','received','received_short') only, and no service path
-- can undo a transfer that was shipped by mistake. The goods have left the sender's warehouse and a
-- receivable is booked, but the only exits are receiving into the wrong company or leaving the
-- document open forever. This adds:
--   * status 'canceled' - a shipped transfer that the sender reversed before anyone received it.
--   * canceled_by / canceled_at - who cancelled it and when (the audit row records the same, but the
--     document itself must carry the state a reader sees).
--   * reverses_transfer_id - a transfer created as the return leg of an earlier received transfer,
--     so the pair is linked instead of being two unrelated documents.
--
-- CI WARNING: the checks in scripts/verifyGroupTransferCancel1.ts run against CI Postgres. They prove
-- the constraint text and the column set, not behaviour at production data volume.
--
-- ROLLBACK (in this order):
--   ALTER TABLE group_transfers DROP CONSTRAINT IF EXISTS group_transfers_reverses_transfer_id_fkey;
--   DROP INDEX IF EXISTS idx_group_transfers_reverses;
--   ALTER TABLE group_transfers DROP COLUMN IF EXISTS reverses_transfer_id;
--   ALTER TABLE group_transfers DROP COLUMN IF EXISTS canceled_at;
--   ALTER TABLE group_transfers DROP COLUMN IF EXISTS canceled_by;
--   UPDATE group_transfers SET status = 'shipped' WHERE status = 'canceled';
--   ALTER TABLE group_transfers DROP CONSTRAINT IF EXISTS group_transfers_status_check;
--   ALTER TABLE group_transfers ADD CONSTRAINT group_transfers_status_check
--     CHECK (status IN ('shipped', 'received', 'received_short'));
--   DELETE FROM schema_migrations WHERE version LIKE '134%';
-- ==============================================================================

-- A shipped transfer may be cancelled by its sender; the status list has to admit that state.
ALTER TABLE group_transfers DROP CONSTRAINT IF EXISTS group_transfers_status_check;
ALTER TABLE group_transfers ADD CONSTRAINT group_transfers_status_check
  CHECK (status IN ('shipped', 'received', 'received_short', 'canceled'));

ALTER TABLE group_transfers ADD COLUMN IF NOT EXISTS canceled_by UUID;
ALTER TABLE group_transfers ADD COLUMN IF NOT EXISTS canceled_at TIMESTAMPTZ;

-- The return leg of a received transfer points back at the transfer it reverses. Self-referencing,
-- nullable, and restricted so a linked pair cannot be deleted out from under each other.
ALTER TABLE group_transfers ADD COLUMN IF NOT EXISTS reverses_transfer_id UUID;
ALTER TABLE group_transfers DROP CONSTRAINT IF EXISTS group_transfers_reverses_transfer_id_fkey;
ALTER TABLE group_transfers ADD CONSTRAINT group_transfers_reverses_transfer_id_fkey
  FOREIGN KEY (reverses_transfer_id) REFERENCES group_transfers(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_group_transfers_reverses ON group_transfers (reverses_transfer_id)
  WHERE reverses_transfer_id IS NOT NULL;
