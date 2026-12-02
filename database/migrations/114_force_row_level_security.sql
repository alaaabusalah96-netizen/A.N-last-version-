-- ==============================================================================
-- Migration 114: FORCE ROW LEVEL SECURITY on the seven sensitive tables
-- These seven tables have RLS enabled but not forced: the policies apply to every
-- role except the table owner. Today the owner is pgowner (a superuser, which
-- bypasses RLS regardless), and the application connects as an_app, which is
-- neither the owner nor BYPASSRLS - so the policies already apply to the app.
-- FORCE closes the remaining gap: if anyone ever runs the application, or a job,
-- with the owning role, RLS still applies.
-- Effect today: none. Superusers and BYPASSRLS roles bypass row security whether
-- or not it is forced, and the owner stays pgowner.
-- Rollback: ALTER TABLE ... NO FORCE ROW LEVEL SECURITY; for each table below.
-- No table, column or data change. No policy change.
-- ==============================================================================
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE companies FORCE ROW LEVEL SECURITY;
ALTER TABLE company_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_users FORCE ROW LEVEL SECURITY;
ALTER TABLE user_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE login_rate_events FORCE ROW LEVEL SECURITY;
ALTER TABLE schema_migrations FORCE ROW LEVEL SECURITY;
