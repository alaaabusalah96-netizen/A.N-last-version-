-- 126: record the counter-account actually used on a stock movement.
-- The manual-receipt defect (5210) was invisible on screen because the movement row kept no
-- reference to the account it credited; the account lived only in the journal line memo.
ALTER TABLE inv_stock_movements ADD COLUMN IF NOT EXISTS contra_account_id UUID REFERENCES accounts(id);
