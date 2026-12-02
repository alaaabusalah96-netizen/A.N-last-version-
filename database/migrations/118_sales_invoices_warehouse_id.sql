-- Migration 118: the warehouse a direct sales invoice ships from.
--
-- Why (QA-M3-02): posting an invoice whose lines have no delivery line posted revenue with no stock
-- movement and no COGS, because the COGS block in salesInvoiceService only runs for lines that carry a
-- deliveryLineId. Posting such an invoice now creates and posts the delivery note inside the same
-- transaction, which needs to know the warehouse. There is no silent default: the invoice must name the
-- warehouse, and the UI auto-selects it only when the company has exactly one active warehouse.
--
-- Additive only: one nullable column, one unique constraint on the parent table (required for the
-- composite tenant-safe foreign key), one composite FK and one index. No data is rewritten, no row is
-- deleted, and the column stays NULL for every historical invoice.
--
-- RLS: sales_invoices and inv_warehouses are already RLS-protected; adding a column and an FK does not
-- change their policies, and the FK compares the tenant column already present on both sides.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'uq_inv_warehouses_company_id'
       AND conrelid = 'inv_warehouses'::regclass
  ) THEN
    ALTER TABLE inv_warehouses
      ADD CONSTRAINT uq_inv_warehouses_company_id UNIQUE (company_id, id);
  END IF;
END $$;

ALTER TABLE sales_invoices
  ADD COLUMN IF NOT EXISTS warehouse_id UUID NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'fk_sales_invoices_warehouse'
       AND conrelid = 'sales_invoices'::regclass
  ) THEN
    ALTER TABLE sales_invoices
      ADD CONSTRAINT fk_sales_invoices_warehouse
      FOREIGN KEY (company_id, warehouse_id)
      REFERENCES inv_warehouses (company_id, id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sales_invoices_company_warehouse
  ON sales_invoices (company_id, warehouse_id);
