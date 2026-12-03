-- Migration 124: index the reversal link on journal_entries so a document's ledger chain is an
-- index lookup instead of a scan of every pair of entries.
--
-- Why: the AR aging party layer reads, for each invoice, the entries in its chain: the posting
-- itself, the entry it reverses, and the entry that reverses it. That chain was expressed as a
-- three-way OR on the join, and nothing indexed the reversed_by_entry_id side of it. Measured on
-- this repo's own perf dataset (7,800 entries, 2,000 invoices, 800 collections, Postgres 19):
-- 5,998,000 candidate pairs discarded by the join filter and 1,581 ms per run. With this index the
-- same query plans as index lookups and runs in 26 ms.
--
-- What this file does: one CREATE INDEX IF NOT EXISTS (re-runnable). It is partial on
-- reversed_by_entry_id IS NOT NULL because only a reversal row carries a value there; nothing is
-- rewritten, no row changes. No UPDATE, no DELETE, no DROP, no ALTER COLUMN TYPE.
CREATE INDEX IF NOT EXISTS idx_journal_entries_company_reversed_by
  ON journal_entries(company_id, reversed_by_entry_id)
  WHERE reversed_by_entry_id IS NOT NULL;
