-- ==============================================================================
-- Migration 105: separate account for sales returns and allowances (additive)
-- company_settings.sales_returns_account_id (NULL = old behaviour: returns debit the sales revenue account).
-- Use a revenue-type contra account (for example 4200) so year-end closing closes it together with 4100.
-- No existing row is modified.
-- Rollback: ALTER TABLE company_settings DROP CONSTRAINT IF EXISTS fk_company_settings_sales_returns_account; ALTER TABLE company_settings DROP COLUMN IF EXISTS sales_returns_account_id; delete the 105 row from schema_migrations.
-- ==============================================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'company_settings' AND column_name = 'sales_returns_account_id'
  ) THEN
    ALTER TABLE company_settings
      ADD COLUMN sales_returns_account_id UUID NULL,
      ADD CONSTRAINT fk_company_settings_sales_returns_account
        FOREIGN KEY (sales_returns_account_id, company_id)
        REFERENCES accounts(id, company_id)
        ON DELETE SET NULL;
  END IF;
END $$;
