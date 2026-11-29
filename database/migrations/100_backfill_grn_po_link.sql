-- ==============================================================================
-- Migration 100: Backfill the purchase order link on goods receipts (additive data fix)
-- Until the route fix of Nov 30, the create-receipt route dropped poId, so receipts made from the screen kept po_id NULL
-- even when their lines carried po_line_id. This sets purch_grn.po_id only where it is NULL and every line that has a po_line_id
-- points to the SAME purchase order of the same company and supplier. Receipts without such a link are not touched.
-- Every changed receipt is logged in purch_grn_po_backfill_log so the change can be undone exactly.
-- Rollback: UPDATE purch_grn g SET po_id = NULL FROM purch_grn_po_backfill_log b WHERE b.grn_id = g.id AND g.po_id = b.po_id;
--           DROP TABLE purch_grn_po_backfill_log; delete the 100 row from schema_migrations.
-- No journal entry is touched, so the trial balance does not change.
-- ==============================================================================
CREATE TABLE IF NOT EXISTS purch_grn_po_backfill_log (
  grn_id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  po_id UUID NOT NULL,
  backfilled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
DECLARE t TEXT := 'purch_grn_po_backfill_log';
BEGIN
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
  EXECUTE format('CREATE POLICY %I ON %I TO an_app USING (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)', t || '_tenant_isolation', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO an_app', t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
END $$;

WITH candidates AS (
  SELECT g.id AS grn_id, g.company_id, MIN(pl.po_id::text)::uuid AS po_id
    FROM purch_grn g
    JOIN purch_grn_lines gl ON gl.grn_id = g.id AND gl.company_id = g.company_id
    JOIN purch_po_lines pl ON pl.id = gl.po_line_id AND pl.company_id = g.company_id
    JOIN purch_purchase_orders p ON p.id = pl.po_id AND p.company_id = g.company_id AND p.supplier_id = g.supplier_id
   WHERE g.po_id IS NULL
   GROUP BY g.id, g.company_id
  HAVING COUNT(DISTINCT pl.po_id) = 1
     AND COUNT(*) FILTER (WHERE gl.po_line_id IS NULL) = 0
), logged AS (
  INSERT INTO purch_grn_po_backfill_log (grn_id, company_id, po_id)
  SELECT grn_id, company_id, po_id FROM candidates
  ON CONFLICT (grn_id) DO NOTHING
  RETURNING grn_id, po_id
)
UPDATE purch_grn g SET po_id = l.po_id FROM logged l WHERE g.id = l.grn_id AND g.po_id IS NULL;
