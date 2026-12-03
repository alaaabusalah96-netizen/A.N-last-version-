-- Migration 123: record on the supplier credit note itself when its price difference was split
-- between inventory (goods still on hand) and COGS (goods already consumed).
--
-- Why: a credit note that reduces the price of invoiced goods must not be booked to a single
-- account chosen by the user; the part that belongs to goods still in stock reduces inventory and
-- the part that belongs to goods already sold reduces cost of sales. The note must carry the result
-- of that split so the screen and any later review can see it (no silent allocation).
--
-- What this file does: three ADD COLUMN IF NOT EXISTS statements (re-runnable), all NULLABLE with no DEFAULT and no NOT NULL.
--   * NULL means "this note was not split" (every note issued before this migration, and every
--     note that used the manual counter-account path);
--   * a nullable column with no default is a metadata-only change: no table rewrite, no scan;
--   * no UPDATE, no DELETE, no DROP, no ALTER COLUMN TYPE.
ALTER TABLE purch_supplier_credit_notes ADD COLUMN IF NOT EXISTS split_price_difference boolean NULL;
ALTER TABLE purch_supplier_credit_notes ADD COLUMN IF NOT EXISTS inventory_amount numeric(18,4) NULL;
ALTER TABLE purch_supplier_credit_notes ADD COLUMN IF NOT EXISTS cogs_amount numeric(18,4) NULL;
