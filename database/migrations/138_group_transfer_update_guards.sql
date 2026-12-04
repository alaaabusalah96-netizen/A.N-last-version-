-- 138: group transfers, UPDATE guards on identity and financial columns.
--
-- WHY
-- 133 gave either party an UPDATE policy over the whole row. A row policy limits WHICH rows a company
-- can update, not WHICH columns. So the sending or receiving company could rewrite from_company_id,
-- to_company_id, qty_shipped, unit_cost, total_cost, ship_journal_id, reference and the other
-- columns of a transfer, and could re-open or edit a transfer that was already received or canceled.
-- The service only ever updates a few columns in two moves: the receiver books the receipt, the
-- sender cancels a shipped transfer.
--
-- WHAT
-- Two BEFORE UPDATE triggers. A trigger cannot be undone by a table-level GRANT (provisionAppRole
-- grants UPDATE on the whole table), which is why it is used instead of column privileges.
--   group_transfers
--     identity and financial columns are immutable: id, transfer_no, group_id, from_company_id,
--       to_company_id, from_warehouse_id, price_basis, from_currency, to_currency, fx_rate, reference,
--       memo, shipped_by, shipped_at, reverses_transfer_id
--     a transfer that is not 'shipped' is final: no column can change
--     shipped -> received / received_short: only the receiving company, only the receipt columns
--     shipped -> canceled: only the sending company, only the cancel columns
--   group_transfer_lines
--     transfer_id, from_item_id, to_item_id, item_code, qty_shipped, unit_cost, total_cost and
--       ship_journal_id are immutable
--     qty_received, received_unit_cost and receive_journal_id are set once, by the receiving company,
--       while the transfer is still 'shipped'
-- Policies, columns, indexes and rows are not touched. A no-op UPDATE still passes.
--
-- ROLLBACK
--   DROP TRIGGER IF EXISTS trg_group_transfers_guard_update ON group_transfers;
--   DROP TRIGGER IF EXISTS trg_group_transfer_lines_guard_update ON group_transfer_lines;
--   DROP FUNCTION IF EXISTS public.group_transfers_guard_update();
--   DROP FUNCTION IF EXISTS public.group_transfer_lines_guard_update();
--
-- VERIFICATION
-- scripts/verifyGroupTransferUpdateGuardPg1.ts runs as the app role (non-superuser, no BYPASSRLS)
-- with both company contexts.

CREATE OR REPLACE FUNCTION public.group_transfers_guard_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  tenant uuid := NULLIF(current_setting('app.current_tenant_id', true), '')::uuid;
BEGIN
  IF (NEW.id, NEW.transfer_no, NEW.group_id, NEW.from_company_id, NEW.to_company_id, NEW.from_warehouse_id,
      NEW.price_basis, NEW.from_currency, NEW.to_currency, NEW.fx_rate, NEW.reference, NEW.memo,
      NEW.shipped_by, NEW.shipped_at, NEW.reverses_transfer_id)
     IS DISTINCT FROM
     (OLD.id, OLD.transfer_no, OLD.group_id, OLD.from_company_id, OLD.to_company_id, OLD.from_warehouse_id,
      OLD.price_basis, OLD.from_currency, OLD.to_currency, OLD.fx_rate, OLD.reference, OLD.memo,
      OLD.shipped_by, OLD.shipped_at, OLD.reverses_transfer_id) THEN
    RAISE EXCEPTION 'group_transfers: identity and financial columns are immutable' USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status <> 'shipped' THEN
    IF (NEW.status, NEW.to_warehouse_id, NEW.received_by, NEW.received_at, NEW.canceled_by, NEW.canceled_at)
       IS DISTINCT FROM
       (OLD.status, OLD.to_warehouse_id, OLD.received_by, OLD.received_at, OLD.canceled_by, OLD.canceled_at) THEN
      RAISE EXCEPTION 'group_transfers: a % transfer is final and cannot be changed', OLD.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status = 'shipped' THEN
    IF (NEW.to_warehouse_id, NEW.received_by, NEW.received_at, NEW.canceled_by, NEW.canceled_at)
       IS DISTINCT FROM
       (OLD.to_warehouse_id, OLD.received_by, OLD.received_at, OLD.canceled_by, OLD.canceled_at) THEN
      RAISE EXCEPTION 'group_transfers: receipt and cancel columns change only with the status' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status IN ('received', 'received_short') THEN
    IF tenant IS DISTINCT FROM OLD.to_company_id THEN
      RAISE EXCEPTION 'group_transfers: only the receiving company can receive a transfer' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.canceled_by, NEW.canceled_at) IS DISTINCT FROM (OLD.canceled_by, OLD.canceled_at) THEN
      RAISE EXCEPTION 'group_transfers: a receipt cannot set cancel columns' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status = 'canceled' THEN
    IF tenant IS DISTINCT FROM OLD.from_company_id THEN
      RAISE EXCEPTION 'group_transfers: only the sending company can cancel a transfer' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.to_warehouse_id, NEW.received_by, NEW.received_at) IS DISTINCT FROM (OLD.to_warehouse_id, OLD.received_by, OLD.received_at) THEN
      RAISE EXCEPTION 'group_transfers: a cancel cannot set receipt columns' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_group_transfers_guard_update ON group_transfers;
CREATE TRIGGER trg_group_transfers_guard_update
  BEFORE UPDATE ON group_transfers
  FOR EACH ROW EXECUTE FUNCTION public.group_transfers_guard_update();

CREATE OR REPLACE FUNCTION public.group_transfer_lines_guard_update() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  tenant uuid := NULLIF(current_setting('app.current_tenant_id', true), '')::uuid;
  parent_status text;
  parent_to uuid;
BEGIN
  IF (NEW.id, NEW.transfer_id, NEW.from_item_id, NEW.to_item_id, NEW.item_code, NEW.qty_shipped,
      NEW.unit_cost, NEW.total_cost, NEW.ship_journal_id)
     IS DISTINCT FROM
     (OLD.id, OLD.transfer_id, OLD.from_item_id, OLD.to_item_id, OLD.item_code, OLD.qty_shipped,
      OLD.unit_cost, OLD.total_cost, OLD.ship_journal_id) THEN
    RAISE EXCEPTION 'group_transfer_lines: identity and financial columns are immutable' USING ERRCODE = 'check_violation';
  END IF;

  IF (NEW.qty_received, NEW.received_unit_cost, NEW.receive_journal_id)
     IS DISTINCT FROM (OLD.qty_received, OLD.received_unit_cost, OLD.receive_journal_id) THEN
    SELECT t.status, t.to_company_id INTO parent_status, parent_to FROM group_transfers t WHERE t.id = OLD.transfer_id;
    IF parent_status IS DISTINCT FROM 'shipped' THEN
      RAISE EXCEPTION 'group_transfer_lines: receipt columns change only while the transfer is shipped' USING ERRCODE = 'check_violation';
    END IF;
    IF tenant IS DISTINCT FROM parent_to THEN
      RAISE EXCEPTION 'group_transfer_lines: only the receiving company can book a receipt' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.qty_received IS NOT NULL THEN
      RAISE EXCEPTION 'group_transfer_lines: the receipt of a line is set once' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_group_transfer_lines_guard_update ON group_transfer_lines;
CREATE TRIGGER trg_group_transfer_lines_guard_update
  BEFORE UPDATE ON group_transfer_lines
  FOR EACH ROW EXECUTE FUNCTION public.group_transfer_lines_guard_update();
