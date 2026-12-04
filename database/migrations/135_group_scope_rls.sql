-- 135: one RLS policy per command for company groups, company memberships and the accounting catalog.
--
-- WHY
-- 010, 085 and 087 gave these tables a single open policy for every command
-- (`CREATE POLICY ... TO an_app USING (true) WITH CHECK (true)`). That is no isolation at all: any
-- company session could insert, update or delete another company's group rows, its group membership
-- rows and its company membership rows, and could rewrite the accounting catalog.
--
-- WHAT
-- One policy per command, so no policy can widen another command (the lesson from 132/133):
--   company_groups         SELECT stays open - group metadata is not company financial data and the
--                          service lists groups on a non-tenant connection (a platform admin lists
--                          every group, a group user lists theirs). INSERT is the verified platform
--                          admin who creates the group; UPDATE and DELETE are bound to the group the
--                          server verified for this transaction.
--   company_group_members  SELECT stays open - the service resolves a company's group and a group's
--                          companies. INSERT/UPDATE/DELETE require the row's own group_id to equal
--                          app.current_group_id, so a delete cannot reach another group's rows.
--   company_group_users    the same rule.
--   company_memberships    SELECT stays open - sign-in resolves a user's companies before any tenant
--                          is known. INSERT/UPDATE/DELETE are limited to app.current_tenant_id, the
--                          company the session is already scoped to.
--   accounting_frameworks  SELECT stays open (public catalog). Writes are the verified platform admin.
--   accounting_policies    the same rule.
--
-- The two flags are transaction-local (`set_config(..., true)`) and are set by the server only after it
-- verified the actor in code:
--   app.current_group_id       the group whose rows this transaction may write
--   app.current_admin_user_id  the acting platform admin; app_is_platform_admin() re-reads the role in
--                              platform_users, so a stale or forged flag cannot write the catalog.
-- Every open SELECT names the code path that needs it, right above its CREATE POLICY: an open read
-- with no written reason is the thing this migration exists to stop.
-- No table, column, index or row is touched and no existing row changes value.
--
-- ROLLBACK
--   DROP POLICY IF EXISTS company_groups_app_select ON company_groups;
--   DROP POLICY IF EXISTS company_groups_app_insert ON company_groups;
--   DROP POLICY IF EXISTS company_groups_app_update ON company_groups;
--   DROP POLICY IF EXISTS company_groups_app_delete ON company_groups;
--   DROP POLICY IF EXISTS company_group_members_app_select ON company_group_members;
--   DROP POLICY IF EXISTS company_group_members_app_insert ON company_group_members;
--   DROP POLICY IF EXISTS company_group_members_app_update ON company_group_members;
--   DROP POLICY IF EXISTS company_group_members_app_delete ON company_group_members;
--   DROP POLICY IF EXISTS company_group_users_app_select ON company_group_users;
--   DROP POLICY IF EXISTS company_group_users_app_insert ON company_group_users;
--   DROP POLICY IF EXISTS company_group_users_app_update ON company_group_users;
--   DROP POLICY IF EXISTS company_group_users_app_delete ON company_group_users;
--   DROP POLICY IF EXISTS company_memberships_app_select ON company_memberships;
--   DROP POLICY IF EXISTS company_memberships_app_insert ON company_memberships;
--   DROP POLICY IF EXISTS company_memberships_app_update ON company_memberships;
--   DROP POLICY IF EXISTS company_memberships_app_delete ON company_memberships;
--   DROP POLICY IF EXISTS accounting_frameworks_app_select ON accounting_frameworks;
--   DROP POLICY IF EXISTS accounting_frameworks_app_insert ON accounting_frameworks;
--   DROP POLICY IF EXISTS accounting_frameworks_app_update ON accounting_frameworks;
--   DROP POLICY IF EXISTS accounting_frameworks_app_delete ON accounting_frameworks;
--   DROP POLICY IF EXISTS accounting_policies_app_select ON accounting_policies;
--   DROP POLICY IF EXISTS accounting_policies_app_insert ON accounting_policies;
--   DROP POLICY IF EXISTS accounting_policies_app_update ON accounting_policies;
--   DROP POLICY IF EXISTS accounting_policies_app_delete ON accounting_policies;
--   DROP FUNCTION IF EXISTS app_is_platform_admin();
--   DROP FUNCTION IF EXISTS app_current_group();
--   then re-run the policy block of 010 (company_memberships_app_policy), 085 (the three group
--   tables) and 087 (the two catalog tables) to restore their single open policy.
--
-- VERIFICATION
-- scripts/verifyRlsPolicyScope1.ts reads pg_policies for the six tables on a real database, prints the
-- actual USING / WITH CHECK text, and runs a positive and a negative write test per table. It is
-- registered in the foundation battery, so it runs in CI on every push; a static check of this file
-- alone is not accepted as proof.
-- ==============================================================================

-- Helpers ---------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_current_group() RETURNS uuid
  LANGUAGE sql
  STABLE
  SET search_path = public, pg_temp
AS $$
  SELECT NULLIF(current_setting('app.current_group_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app_is_platform_admin() RETURNS boolean
  LANGUAGE sql
  STABLE
  SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM platform_users pu
     WHERE pu.id = NULLIF(current_setting('app.current_admin_user_id', true), '')::uuid
       AND pu.role = 'platform_admin'
       AND pu.is_active
  )
$$;

-- company_groups --------------------------------------------------------------------------------
DROP POLICY IF EXISTS company_groups_app_policy ON company_groups;
DROP POLICY IF EXISTS company_groups_app_select ON company_groups;
DROP POLICY IF EXISTS company_groups_app_insert ON company_groups;
DROP POLICY IF EXISTS company_groups_app_update ON company_groups;
DROP POLICY IF EXISTS company_groups_app_delete ON company_groups;

-- Open SELECT, and why (owner: src/server/org/companyGroupService.ts):
--   listForActor() - a platform admin lists every group, a group user lists the groups they belong to;
--   get() and roleIn() - read the group row by id before the role check can run;
--   addCompany() / removeCompany() - read is_active inside the write transaction.
-- This path reads on a non-tenant connection (no app.current_tenant_id), so a tenant predicate here
-- would return zero rows and break the group screens. Follow-up is registered in the gap register:
-- restrict this read once the path becomes tenant-aware.
CREATE POLICY company_groups_app_select ON company_groups FOR SELECT TO an_app
  USING (true);

CREATE POLICY company_groups_app_insert ON company_groups FOR INSERT TO an_app
  WITH CHECK (
    created_by = NULLIF(current_setting('app.current_admin_user_id', true), '')::uuid
    AND app_is_platform_admin()
  );

CREATE POLICY company_groups_app_update ON company_groups FOR UPDATE TO an_app
  USING (id = app_current_group())
  WITH CHECK (id = app_current_group());

CREATE POLICY company_groups_app_delete ON company_groups FOR DELETE TO an_app
  USING (id = app_current_group() AND app_is_platform_admin());

-- company_group_members -------------------------------------------------------------------------
DROP POLICY IF EXISTS company_group_members_app_policy ON company_group_members;
DROP POLICY IF EXISTS company_group_members_app_select ON company_group_members;
DROP POLICY IF EXISTS company_group_members_app_insert ON company_group_members;
DROP POLICY IF EXISTS company_group_members_app_update ON company_group_members;
DROP POLICY IF EXISTS company_group_members_app_delete ON company_group_members;

-- Open SELECT, and why:
--   src/server/org/companyGroupService.ts get() - lists the companies of one group;
--   src/server/org/companyGroupService.ts addCompany() - finds which group a company already belongs to;
--   src/server/inventory/groupTransferService.ts listPartners() and ship() - resolve the group of the
--   acting company and its partner companies inside a tenant transaction.
-- Follow-up is registered in the gap register: restrict this read once the paths are tenant-aware.
CREATE POLICY company_group_members_app_select ON company_group_members FOR SELECT TO an_app
  USING (true);

CREATE POLICY company_group_members_app_insert ON company_group_members FOR INSERT TO an_app
  WITH CHECK (group_id = app_current_group());

CREATE POLICY company_group_members_app_update ON company_group_members FOR UPDATE TO an_app
  USING (group_id = app_current_group())
  WITH CHECK (group_id = app_current_group());

CREATE POLICY company_group_members_app_delete ON company_group_members FOR DELETE TO an_app
  USING (group_id = app_current_group());

-- company_group_users ---------------------------------------------------------------------------
DROP POLICY IF EXISTS company_group_users_app_policy ON company_group_users;
DROP POLICY IF EXISTS company_group_users_app_select ON company_group_users;
DROP POLICY IF EXISTS company_group_users_app_insert ON company_group_users;
DROP POLICY IF EXISTS company_group_users_app_update ON company_group_users;
DROP POLICY IF EXISTS company_group_users_app_delete ON company_group_users;

-- Open SELECT, and why (owner: src/server/org/companyGroupService.ts):
--   roleIn() - the actor's own role row, read before any role decision is made;
--   listForActor() - joins the actor's group users to the groups they may see;
--   get() - lists the users of one group for an actor already verified on that group.
-- Follow-up is registered in the gap register: restrict this read once the path is tenant-aware.
CREATE POLICY company_group_users_app_select ON company_group_users FOR SELECT TO an_app
  USING (true);

CREATE POLICY company_group_users_app_insert ON company_group_users FOR INSERT TO an_app
  WITH CHECK (group_id = app_current_group());

CREATE POLICY company_group_users_app_update ON company_group_users FOR UPDATE TO an_app
  USING (group_id = app_current_group())
  WITH CHECK (group_id = app_current_group());

CREATE POLICY company_group_users_app_delete ON company_group_users FOR DELETE TO an_app
  USING (group_id = app_current_group());

-- company_memberships ---------------------------------------------------------------------------
DROP POLICY IF EXISTS company_memberships_app_policy ON company_memberships;
DROP POLICY IF EXISTS company_memberships_app_select ON company_memberships;
DROP POLICY IF EXISTS company_memberships_app_insert ON company_memberships;
DROP POLICY IF EXISTS company_memberships_app_update ON company_memberships;
DROP POLICY IF EXISTS company_memberships_app_delete ON company_memberships;

-- Open SELECT, and why: sign-in and permission checks resolve a user's companies before any tenant
-- is known - src/server/routes/authRoutes.ts (session start) and src/server/rbac/rbacService.ts
-- (permission check) both call src/server/org/membershipRepository.ts listByUser(); getMembership()
-- and listAllByCompany() are read by the same repository. A tenant predicate here would hide the
-- memberships that decide which companies a user may even enter.
-- Follow-up is registered in the gap register: restrict this read once the path is tenant-aware.
CREATE POLICY company_memberships_app_select ON company_memberships FOR SELECT TO an_app
  USING (true);

CREATE POLICY company_memberships_app_insert ON company_memberships FOR INSERT TO an_app
  WITH CHECK (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE POLICY company_memberships_app_update ON company_memberships FOR UPDATE TO an_app
  USING (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

CREATE POLICY company_memberships_app_delete ON company_memberships FOR DELETE TO an_app
  USING (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

-- accounting catalog ----------------------------------------------------------------------------
DROP POLICY IF EXISTS accounting_frameworks_app_policy ON accounting_frameworks;
DROP POLICY IF EXISTS accounting_frameworks_app_select ON accounting_frameworks;
DROP POLICY IF EXISTS accounting_frameworks_app_insert ON accounting_frameworks;
DROP POLICY IF EXISTS accounting_frameworks_app_update ON accounting_frameworks;
DROP POLICY IF EXISTS accounting_frameworks_app_delete ON accounting_frameworks;

-- Open SELECT, and why: the catalog is public reference data and is read outside a tenant transaction -
-- src/server/standards/standardsService.ts listFrameworks(), setProfile(), createPolicyVersion(),
-- loadDataset() and resolvePolicy().
CREATE POLICY accounting_frameworks_app_select ON accounting_frameworks FOR SELECT TO an_app
  USING (true);

CREATE POLICY accounting_frameworks_app_insert ON accounting_frameworks FOR INSERT TO an_app
  WITH CHECK (app_is_platform_admin());

CREATE POLICY accounting_frameworks_app_update ON accounting_frameworks FOR UPDATE TO an_app
  USING (app_is_platform_admin())
  WITH CHECK (app_is_platform_admin());

CREATE POLICY accounting_frameworks_app_delete ON accounting_frameworks FOR DELETE TO an_app
  USING (app_is_platform_admin());

DROP POLICY IF EXISTS accounting_policies_app_policy ON accounting_policies;
DROP POLICY IF EXISTS accounting_policies_app_select ON accounting_policies;
DROP POLICY IF EXISTS accounting_policies_app_insert ON accounting_policies;
DROP POLICY IF EXISTS accounting_policies_app_update ON accounting_policies;
DROP POLICY IF EXISTS accounting_policies_app_delete ON accounting_policies;

-- Open SELECT, and why: same public catalog, read outside a tenant transaction -
-- src/server/standards/standardsService.ts listPolicies(), countPolicies(), resolvePolicy() and
-- loadDataset().
CREATE POLICY accounting_policies_app_select ON accounting_policies FOR SELECT TO an_app
  USING (true);

CREATE POLICY accounting_policies_app_insert ON accounting_policies FOR INSERT TO an_app
  WITH CHECK (app_is_platform_admin());

CREATE POLICY accounting_policies_app_update ON accounting_policies FOR UPDATE TO an_app
  USING (app_is_platform_admin())
  WITH CHECK (app_is_platform_admin());

CREATE POLICY accounting_policies_app_delete ON accounting_policies FOR DELETE TO an_app
  USING (app_is_platform_admin());
