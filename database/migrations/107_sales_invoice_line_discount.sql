-- ==============================================================================
-- Migration 107: line discount on sales invoice lines (additive)
-- unit_price keeps the NET price after discount, so totals, GL posting and returns stay unchanged.
-- list_price (price before discount) and discount_rate (percent) are stored for display and audit.
-- Existing rows: discount_rate = 0, list_price NULL (shown as before).
-- Rollback: ALTER TABLE sales_invoice_lines DROP COLUMN IF EXISTS discount_rate; ALTER TABLE sales_invoice_lines DROP COLUMN IF EXISTS list_price; delete the 107 row from schema_migrations.
-- ==============================================================================
ALTER TABLE sales_invoice_lines ADD COLUMN IF NOT EXISTS list_price NUMERIC(15, 4) NULL;
ALTER TABLE sales_invoice_lines ADD COLUMN IF NOT EXISTS discount_rate NUMERIC(5, 2) NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_sales_invoice_lines_discount_rate') THEN
    ALTER TABLE sales_invoice_lines
      ADD CONSTRAINT chk_sales_invoice_lines_discount_rate CHECK (discount_rate >= 0 AND discount_rate <= 100);
  END IF;
END $$;
