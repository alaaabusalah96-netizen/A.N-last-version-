-- 133: group transfer tenant isolation, one policy per command (corrects 132).
--
-- WHY
-- 132 gave both tables a single FOR ALL policy whose WITH CHECK admitted only the sending company.
-- The receiving company is the one that completes a transfer: receive() updates group_transfers.status
-- and group_transfer_lines.qty_received from the receiver's tenant. Under a WITH CHECK limited to
-- from_company_id that update is refused, so a shipped transfer can never be received - the CI run on
-- 96c05ab failed exactly there (verifyGroupTransfers1 and verifyIntegratedCycle1).
--
-- WHAT
-- One policy per command instead of one FOR ALL policy. PostgreSQL applies only the policies that
-- match the command, so a separate INSERT policy cannot widen SELECT and an UPDATE policy cannot
-- widen INSERT:
--   SELECT - either party (the sender sees what it sent, the receiver sees what is coming)
--   UPDATE - either party (the receiver books the receipt on the same row)
--   INSERT - the sender only (a company cannot fabricate a transfer in another company's name)
--   DELETE - the sender only (same reason)
-- No table, column, index, trigger or row is touched, and no function body is redefined.
--
-- ROLLBACK
--   DROP POLICY IF EXISTS gt_select_tenant ON group_transfers;
--   DROP POLICY IF EXISTS gt_update_tenant ON group_transfers;
--   DROP POLICY IF EXISTS gt_insert_sender ON group_transfers;
--   DROP POLICY IF EXISTS gt_delete_sender ON group_transfers;
--   DROP POLICY IF EXISTS gtl_select_tenant ON group_transfer_lines;
--   DROP POLICY IF EXISTS gtl_update_tenant ON group_transfer_lines;
--   DROP POLICY IF EXISTS gtl_insert_sender ON group_transfer_lines;
--   DROP POLICY IF EXISTS gtl_delete_sender ON group_transfer_lines;
--   then re-run 132 to restore its single FOR ALL policy.
--
-- VERIFICATION
-- scripts/verifyGroupTransferRls1.ts reads pg_policies for both tables on a real database and fails
-- if any policy is an open true-expression or if the per-command split above is not the one in place.
-- It is registered in the foundation battery, so the check runs in CI on every push.
-- ==============================================================================

-- group_transfers -------------------------------------------------------------------------------
DROP POLICY IF EXISTS group_transfers_tenant_isolation ON group_transfers;

CREATE POLICY gt_select_tenant ON group_transfers TO an_app FOR SELECT
  USING (
    from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    OR to_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

CREATE POLICY gt_update_tenant ON group_transfers TO an_app FOR UPDATE
  USING (
    from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    OR to_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  )
  WITH CHECK (
    from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    OR to_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

CREATE POLICY gt_insert_sender ON group_transfers TO an_app FOR INSERT
  WITH CHECK (
    from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

CREATE POLICY gt_delete_sender ON group_transfers TO an_app FOR DELETE
  USING (
    from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

ALTER TABLE group_transfers FORCE ROW LEVEL SECURITY;

-- group_transfer_lines: the same rule, inherited from the parent transfer -----------------------
DROP POLICY IF EXISTS group_transfer_lines_tenant_isolation ON group_transfer_lines;

CREATE POLICY gtl_select_tenant ON group_transfer_lines TO an_app FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM group_transfers t
       WHERE t.id = group_transfer_lines.transfer_id
         AND (t.from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
              OR t.to_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    )
  );

CREATE POLICY gtl_update_tenant ON group_transfer_lines TO an_app FOR UPDATE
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
         AND (t.from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
              OR t.to_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
    )
  );

CREATE POLICY gtl_insert_sender ON group_transfer_lines TO an_app FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM group_transfers t
       WHERE t.id = group_transfer_lines.transfer_id
         AND t.from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    )
  );

CREATE POLICY gtl_delete_sender ON group_transfer_lines TO an_app FOR DELETE
  USING (
    EXISTS (
      SELECT 1 FROM group_transfers t
       WHERE t.id = group_transfer_lines.transfer_id
         AND t.from_company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    )
  );

ALTER TABLE group_transfer_lines FORCE ROW LEVEL SECURITY;
