-- 130: link a sales delivery to the journal entry that booked its cost of goods sold.
-- Item 4 (B): the delivery moves stock and valuation, but COGS used to be booked only when the
-- invoice was posted, so the ledger lagged the valuation book and a late invoice could land in a
-- closed period. The delivery now books Dr COGS / Cr Inventory on its own date and stores the
-- entry id here; the invoice reads this column so the same cost is never posted twice. A delivery
-- posted before this migration keeps NULL and the invoice still books its COGS exactly once.
-- Lock class: metadata-only ADD COLUMN (nullable, no default) - no table rewrite, brief ACCESS EXCLUSIVE.
ALTER TABLE sales_delivery_notes ADD COLUMN IF NOT EXISTS cogs_journal_entry_id UUID NULL;
