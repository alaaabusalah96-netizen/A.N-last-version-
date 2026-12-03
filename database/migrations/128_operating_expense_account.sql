-- 128: a separate contra account for operational stock issues.
-- Issues were credited to inventory_adjustment_account_id (5300), which exists for differences.
-- Branch consumption therefore piled up in an adjustments account and was unreadable in the GL.
-- Nullable on purpose: no default and no backfill. The issue path refuses to post until it is set
-- (no silent fallback to 5300, the same defect class as 2100).
ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS operating_expense_account_id UUID NULL;
