-- ==============================================================================
-- Migration 141: narrow the open SELECT on company group tables, add FORCE RLS (finding F-01)
--
-- WHY: 135 left SELECT USING (true) on company_groups, company_group_members and company_group_users, so any
-- company session could read every group, every group's companies and every group user. The reason given
-- was that the service read on a connection with no tenant. The service now sets its verified actor before
-- reading, so the read can be scoped.
--
-- WHAT (SELECT only; INSERT/UPDATE/DELETE policies from 135 are not touched):
--   a row is readable when ANY of these holds:
--     - it belongs to the group the server verified for this transaction (app.current_group_id);
--     - the verified platform admin is acting (app.current_admin_user_id, re-checked by app_is_platform_admin());
--     - the verified actor is an active user of that active group (app.current_actor_user_id);
--     - company session: the row belongs to the current company's own group (app.current_tenant_id), which is what
--       group transfers need to find partner companies.
--   Helpers are SECURITY DEFINER with row_security off and a fixed search_path so a policy can ask "which groups
--   is this company / actor in" without recursing into its own table.
-- FORCE ROW LEVEL SECURITY is added on company_groups, company_group_users, accounting_frameworks and
-- accounting_policies (company_group_members already has it).
--
-- STAYS OPEN ON PURPOSE (each is read before any tenant or group is known, or is a public catalog):
--   company_memberships SELECT: sign-in resolves the user's companies before a tenant exists.
--   accounting_frameworks / accounting_policies SELECT: the public accounting-standards catalog, writes are admin only.
--
-- No table, column, index or row changes value. Re-runnable.
--
-- ROLLBACK:
--   DROP POLICY company_groups_app_select ON company_groups;
--   CREATE POLICY company_groups_app_select ON company_groups FOR SELECT TO an_app USING (true);
--   DROP POLICY company_group_members_app_select ON company_group_members;
--   CREATE POLICY company_group_members_app_select ON company_group_members FOR SELECT TO an_app USING (true);
--   DROP POLICY company_group_users_app_select ON company_group_users;
--   CREATE POLICY company_group_users_app_select ON company_group_users FOR SELECT TO an_app USING (true);
--   ALTER TABLE company_groups NO FORCE ROW LEVEL SECURITY;
--   ALTER TABLE company_group_users NO FORCE ROW LEVEL SECURITY;
--   ALTER TABLE accounting_frameworks NO FORCE ROW LEVEL SECURITY;
--   ALTER TABLE accounting_policies NO FORCE ROW LEVEL SECURITY;
--   DROP FUNCTION app_tenant_group_ids(); DROP FUNCTION app_actor_group_ids();
--   DELETE FROM schema_migrations WHERE version = '141_group_read_scope_rls.sql';
-- ==============================================================================

CREATE OR REPLACE FUNCTION app_tenant_group_ids() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET row_security = off
AS $$
  SELECT m.group_id FROM company_group_members m
   WHERE m.company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app_actor_group_ids() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  SET row_security = off
AS $$
  SELECT u.group_id FROM company_group_users u JOIN company_groups g ON g.id = u.group_id
   WHERE u.user_id = NULLIF(current_setting('app.current_actor_user_id', true), '')::uuid
     AND u.is_active AND g.is_active
$$;

REVOKE ALL ON FUNCTION app_tenant_group_ids() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_actor_group_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_tenant_group_ids() TO an_app;
GRANT EXECUTE ON FUNCTION app_actor_group_ids() TO an_app;

DROP POLICY IF EXISTS company_groups_app_select ON company_groups;
CREATE POLICY company_groups_app_select ON company_groups FOR SELECT TO an_app
  USING (
    id = app_current_group()
    OR app_is_platform_admin()
    OR id IN (SELECT app_actor_group_ids())
    OR id IN (SELECT app_tenant_group_ids())
  );

DROP POLICY IF EXISTS company_group_members_app_select ON company_group_members;
CREATE POLICY company_group_members_app_select ON company_group_members FOR SELECT TO an_app
  USING (
    group_id = app_current_group()
    OR app_is_platform_admin()
    OR group_id IN (SELECT app_actor_group_ids())
    OR group_id IN (SELECT app_tenant_group_ids())
  );

DROP POLICY IF EXISTS company_group_users_app_select ON company_group_users;
CREATE POLICY company_group_users_app_select ON company_group_users FOR SELECT TO an_app
  USING (
    group_id = app_current_group()
    OR app_is_platform_admin()
    OR group_id IN (SELECT app_actor_group_ids())
    OR user_id = NULLIF(current_setting('app.current_actor_user_id', true), '')::uuid
  );

ALTER TABLE company_groups FORCE ROW LEVEL SECURITY;
ALTER TABLE company_group_users FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_frameworks FORCE ROW LEVEL SECURITY;
ALTER TABLE accounting_policies FORCE ROW LEVEL SECURITY;
