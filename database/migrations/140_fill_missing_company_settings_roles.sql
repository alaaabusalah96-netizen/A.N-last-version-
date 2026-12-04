-- ==============================================================================
-- Migration 140: give every company with a chart a settings row and fill still-empty account roles
--
-- WHY: the roles audit found companies that own accounts but have no company_settings row (00001, ACCT-02,
-- YCLOSE-01) and companies whose receivable / sales revenue roles are still NULL. Migration 137 filled by
-- conventional code without checking the account type; this one checks it.
--
-- SAFE: (1) a settings row is inserted (all defaults) only for a company that has accounts and no row.
-- (2) A role that is NULL is filled only when the company owns exactly ONE active, postable account with the
-- conventional code AND the right account type; otherwise it stays NULL (reported by the audit).
-- (3) A role that is NOT NULL is never changed on any company, except on test companies (code starting
-- TEST-, QA- or LAB-) where a role pointing at an account of the wrong type is reset to NULL and then
-- filled by rule (2). Nothing is deleted, no account is created or edited. Re-runnable.
--
-- ROLLBACK (targeted, from the before/after listing of the run):
--   UPDATE company_settings SET <column> = NULL WHERE company_id = '<id>';        -- roles this run filled
--   DELETE FROM company_settings WHERE company_id = '<id>'   -- only a row this run inserted (listed in before/after)
--   UPDATE company_settings SET sales_revenue_account_id = '<old id>' WHERE company_id = '<TEST-COMPANY-2 id>';
--   DELETE FROM schema_migrations WHERE version = '140_fill_missing_company_settings_roles.sql';
-- ==============================================================================

DO $$
DECLARE
  c RECORD;
  m RECORD;
BEGIN
  FOR c IN SELECT id AS company_id, code FROM companies ORDER BY id LOOP
    PERFORM set_config('app.current_tenant_id', c.company_id::text, true);
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM accounts x WHERE x.company_id = c.company_id);

    INSERT INTO company_settings (company_id) VALUES (c.company_id) ON CONFLICT (company_id) DO NOTHING;

    FOR m IN
      SELECT * FROM (VALUES
        ('inventory_account_id',              '1400', 'asset'),
        ('purchases_clearing_account_id',     '2150', 'liability'),
        ('custody_receivable_account_id',     '1300', 'asset'),
        ('accounts_payable_account_id',       '2100', 'liability'),
        ('accounts_receivable_account_id',    '1200', 'asset'),
        ('sales_revenue_account_id',          '4100', 'revenue'),
        ('inventory_adjustment_account_id',   '5300', 'expense'),
        ('opening_balance_equity_account_id', '3300', 'equity'),
        ('vat_payable_account_id',            '2200', 'liability'),
        ('vat_input_account_id',              '1500', 'asset'),
        ('cogs_account_id',                   '5200', 'expense'),
        ('sales_returns_account_id',          '4200', 'revenue'),
        ('operating_expense_account_id',      '5100', 'expense')
      ) AS t(col, code, account_type)
    LOOP
      IF c.code LIKE 'TEST-%' OR c.code LIKE 'QA-%' OR c.code LIKE 'LAB-%' THEN
        EXECUTE format(
          'UPDATE company_settings cs SET %1$I = NULL
             FROM accounts a
            WHERE cs.company_id = %2$L AND cs.%1$I = a.id AND a.account_type <> %3$L',
          m.col, c.company_id, m.account_type);
      END IF;
      EXECUTE format(
        'UPDATE company_settings cs SET %1$I = a.id
           FROM accounts a
          WHERE cs.company_id = %2$L AND cs.%1$I IS NULL
            AND a.company_id = cs.company_id AND a.code = %3$L AND a.account_type = %4$L
            AND a.is_active = true AND a.is_postable = true
            AND (SELECT count(*) FROM accounts y WHERE y.company_id = cs.company_id AND y.code = %3$L
                   AND y.account_type = %4$L AND y.is_active = true AND y.is_postable = true) = 1',
        m.col, c.company_id, m.code, m.account_type);
    END LOOP;
  END LOOP;
END $$;
