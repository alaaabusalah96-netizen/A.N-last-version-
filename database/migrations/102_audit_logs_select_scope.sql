-- ==============================================================================
-- Migration 102: Scope audit_logs SELECT by company (RLS hardening)
-- Before this migration an_app could read every audit row of every company
-- (audit_logs_app_select_policy USING (true)), including rows whose company_id is
-- NULL. The application has no audit read path today, so no screen depends on the
-- old behaviour; this closes the gap before any audit screen exists.
-- The INSERT policy is untouched: auditRepository.log() still writes rows with a
-- NULL company_id for platform-level events (login, password reset), and that write
-- must keep working. Rows with a NULL company_id stay readable only by the table
-- owner / platform role (postgres), which bypasses RLS.
-- No row is modified. Policy replacement only.
-- Rollback:
--   DROP POLICY IF EXISTS audit_logs_app_select_policy ON audit_logs;
--   CREATE POLICY audit_logs_app_select_policy ON audit_logs FOR SELECT TO an_app USING (true);
--   delete the 102 row from schema_migrations.
-- ==============================================================================

DROP POLICY IF EXISTS audit_logs_app_select_policy ON audit_logs;

CREATE POLICY audit_logs_app_select_policy ON audit_logs
  FOR SELECT
  TO an_app
  USING (
    company_id IS NOT NULL
    AND company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );
