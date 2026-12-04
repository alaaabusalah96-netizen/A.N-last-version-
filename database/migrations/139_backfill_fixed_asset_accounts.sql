-- ==============================================================================
-- Migration 139: add the fixed-asset default accounts to companies created before they existed
--
-- WHY: the default chart now contains 1600 (fixed assets), 1650 (accumulated depreciation) and 5400
-- (depreciation expense), but companies seeded earlier do not have them.
--
-- SAFE: additive only. For a company that already owns at least one account, each of the three codes is
-- inserted only when that company has no account with that code. Companies with no accounts are skipped
-- (they get the full chart when seeded). No UPDATE, no DELETE, no existing row is touched, no role in
-- company_settings is changed. Re-runnable: a second run finds nothing missing.
--
-- ROLLBACK: delete only accounts created by this migration that nothing references yet:
--   DELETE FROM accounts a
--    WHERE a.code IN ('1600','1650','5400')
--      AND a.name_ar IN ('الأصول الثابتة','مجمع إهلاك الأصول الثابتة','مصروف الإهلاك')
--      AND NOT EXISTS (SELECT 1 FROM journal_lines l WHERE l.account_id = a.id);
--   DELETE FROM schema_migrations WHERE version = '139_backfill_fixed_asset_accounts.sql';
-- (an account an accountant already posted to must be kept; list such rows before deleting)
-- ==============================================================================

DO $$
DECLARE
  c RECORD;
  d RECORD;
BEGIN
  FOR c IN SELECT id AS company_id FROM companies ORDER BY id LOOP
    -- accounts is row-level-secured per company: set the tenant before reading or writing it
    PERFORM set_config('app.current_tenant_id', c.company_id::text, true);
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM accounts x WHERE x.company_id = c.company_id);
    FOR d IN
      SELECT * FROM (VALUES
        ('1600', 'الأصول الثابتة',            'Fixed Assets',             'asset'),
        ('1650', 'مجمع إهلاك الأصول الثابتة', 'Accumulated Depreciation', 'asset'),
        ('5400', 'مصروف الإهلاك',             'Depreciation Expense',     'expense')
      ) AS t(code, name_ar, name_en, account_type)
    LOOP
      INSERT INTO accounts (company_id, code, name_ar, name_en, account_type, is_postable)
      SELECT c.company_id, d.code, d.name_ar, d.name_en, d.account_type, true
       WHERE NOT EXISTS (SELECT 1 FROM accounts x WHERE x.company_id = c.company_id AND x.code = d.code);
    END LOOP;
  END LOOP;
END $$;
