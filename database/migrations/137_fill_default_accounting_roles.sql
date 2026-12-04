-- ==============================================================================
-- Migration 137: fill empty accounting roles in company_settings from the company's own default accounts
--
-- WHY: companies created before the default-chart seeding (or with a hand-built chart) have NULL account
-- roles in company_settings (inventory, AP, COGS, VAT payable, ...). Every posting path then fails with
-- "role not set" even though the company already owns the conventional account (1400, 2100, 5200, ...).
--
-- SAFE: touches only a role that is NULL, never one already set. A role is filled only with an account of
-- the same company that has the conventional code and is active and postable; otherwise it stays NULL.
-- No account is created, no company without a settings row gets one, nothing is deleted. Re-runnable
-- (a second run finds nothing NULL to fill).
--
-- ROLLBACK: the filled values cannot be told apart from values a user set later, so the reverse is a
-- targeted one: for the company ids listed by the run (see the verification SELECT in the report), set
-- the same columns back to NULL, e.g.
--   UPDATE company_settings SET inventory_account_id = NULL WHERE company_id = '<id>';
--   DELETE FROM schema_migrations WHERE version LIKE '137%';
-- ==============================================================================

DO $$
DECLARE
  m RECORD;
BEGIN
  FOR m IN
    SELECT * FROM (VALUES
      ('inventory_account_id',              '1400'),
      ('purchases_clearing_account_id',     '2150'),
      ('custody_receivable_account_id',     '1300'),
      ('accounts_payable_account_id',       '2100'),
      ('accounts_receivable_account_id',    '1200'),
      ('sales_revenue_account_id',          '4100'),
      ('inventory_adjustment_account_id',   '5300'),
      ('opening_balance_equity_account_id', '3300'),
      ('vat_payable_account_id',            '2200'),
      ('vat_input_account_id',              '1500'),
      ('cogs_account_id',                   '5200'),
      ('sales_returns_account_id',          '4200'),
      ('operating_expense_account_id',      '5100')
    ) AS t(col, code)
  LOOP
    EXECUTE format(
      'UPDATE company_settings cs SET %1$I = a.id
         FROM accounts a
        WHERE cs.%1$I IS NULL
          AND a.company_id = cs.company_id
          AND a.code = %2$L
          AND a.is_active = true
          AND a.is_postable = true',
      m.col, m.code);
  END LOOP;
END $$;
