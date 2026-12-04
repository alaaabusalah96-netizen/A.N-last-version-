-- ==============================================================================
-- Migration 132: tenant isolation for intercompany transfers (RLS)
--
-- WHY: migration 086 created group_transfers and group_transfer_lines with a policy of
-- `USING (true) WITH CHECK (true)` for the an_app role. That is no isolation at all: any company
-- session could read and write the transfers of every company group in the database. The only
-- protection today is the WHERE clause inside groupTransferService, which is one forgotten filter
-- away from a cross-tenant read. company_intercompany_accounts in the same migration is already
-- isolated by app.current_tenant_id; these two tables were left open.
--
-- RULE: a company may READ a transfer when it is either party (sender or receiver - the receiver
-- must see what is coming), and may WRITE only when it is the sender (only the sender ships).
-- A group-wide report is not served by an open policy: it needs a SECURITY DEFINER function with
-- an explicit grant, so that the widening is a named, reviewable capability.
--
-- CI WARNING: the live checks in scripts/verifyGroupTransferRls1.ts run against the CI Postgres
-- instance. They prove the policy text and pg_policies state, not behaviour at production data
-- volume. Treat them as policy proof, not as a production-scale isolation test.
--
-- ROLLBACK (restores exactly what 086 created; run in this order):
--   DROP POLICY IF EXISTS group_transfer_lines_tenant_isolation ON group_transfer_lines;
--   ALTER TABLE group_transfer_lines NO FORCE ROW LEVEL SECURITY;
--   CREATE POLICY group_transfer_lines_app_policy ON group_transfer_lines TO an_app USING (true) WITH CHECK (true);
--   DROP POLICY IF EXISTS group_transfers_tenant_isolation ON group_transfers;
--   ALTER TABLE group_transfers NO FORCE ROW LEVEL SECURITY;
--   CREATE POLICY group_transfers_app_policy ON group_transfers TO an_app USING (true) WITH CHECK (true);
--   DELETE FROM schema_migrations WHERE version LIKE '132%';
-- ==============================================================================

-- group_transfers: read for either party, write for the sender only.
DROP POLICY IF EXISTS group_transfers_app_policy ON group_transfers;
DROP POLICY IF EXISTS group_transfers_tenant_isolation ON group_transfers;
CREATE POLICY group_transfers_tenant_isolation ON group_transfers
  TO an_app
  USING (
    from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    OR to_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  )
  WITH CHECK (
    from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );
ALTER TABLE group_transfers FORCE ROW LEVEL SECURITY;

-- group_transfer_lines: same rule, inherited from the parent transfer.
DROP POLICY IF EXISTS group_transfer_lines_app_policy ON group_transfer_lines;
DROP POLICY IF EXISTS group_transfer_lines_tenant_isolation ON group_transfer_lines;
CREATE POLICY group_transfer_lines_tenant_isolation ON group_transfer_lines
  TO an_app
  USING (
    EXISTS (
      SELECT 1 FROM group_transfers t
       WHERE t.id = group_transfer_lines.transfer_id
         AND (t.from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
              OR t.to_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM group_transfers t
       WHERE t.id = group_transfer_lines.transfer_id
         AND t.from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    )
  );
ALTER TABLE group_transfer_lines FORCE ROW LEVEL SECURITY;
