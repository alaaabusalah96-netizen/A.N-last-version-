-- 121: invoice adjustment notes (Egyptian e-invoice naming: increase = "اشعار اضافة", decrease = "اشعار خصم").
-- The table stores direction and party; the Arabic label is derived in the application.
-- A posted note is immutable: correction is a new opposite note.
CREATE TABLE IF NOT EXISTS public.adjustment_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  note_no VARCHAR(50) NULL,
  direction VARCHAR(10) NOT NULL CHECK (direction IN ('increase', 'decrease')),
  party_type VARCHAR(10) NOT NULL CHECK (party_type IN ('customer', 'supplier')),
  customer_id UUID NULL,
  supplier_id UUID NULL,
  sales_invoice_id UUID NULL,
  supplier_invoice_id UUID NULL,
  note_date DATE NOT NULL DEFAULT CURRENT_DATE,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  net_amount NUMERIC(15, 2) NOT NULL CHECK (net_amount >= 0),
  tax_amount NUMERIC(15, 2) NOT NULL DEFAULT 0.00 CHECK (tax_amount >= 0),
  total_amount NUMERIC(15, 2) NOT NULL CHECK (total_amount > 0),
  status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled')),
  journal_entry_id UUID NULL,
  posted_at TIMESTAMPTZ NULL,
  posted_by UUID NULL REFERENCES public.platform_users(id) ON DELETE SET NULL,
  created_by UUID NULL REFERENCES public.platform_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_adjustment_notes_company_id UNIQUE (company_id, id),
  CONSTRAINT chk_adjustment_notes_total CHECK (total_amount = net_amount + tax_amount),
  CONSTRAINT chk_adjustment_notes_party CHECK (
    (party_type = 'customer' AND customer_id IS NOT NULL AND supplier_id IS NULL
       AND sales_invoice_id IS NOT NULL AND supplier_invoice_id IS NULL)
    OR
    (party_type = 'supplier' AND supplier_id IS NOT NULL AND customer_id IS NULL
       AND supplier_invoice_id IS NOT NULL AND sales_invoice_id IS NULL)
  ),
  CONSTRAINT fk_adjustment_notes_customer FOREIGN KEY (customer_id, company_id)
    REFERENCES public.sales_customers (id, company_id) ON DELETE RESTRICT,
  CONSTRAINT fk_adjustment_notes_supplier FOREIGN KEY (supplier_id, company_id)
    REFERENCES public.purch_suppliers (id, company_id) ON DELETE RESTRICT,
  CONSTRAINT fk_adjustment_notes_sales_invoice FOREIGN KEY (sales_invoice_id, company_id)
    REFERENCES public.sales_invoices (id, company_id) ON DELETE RESTRICT,
  CONSTRAINT fk_adjustment_notes_supplier_invoice FOREIGN KEY (supplier_invoice_id, company_id)
    REFERENCES public.purch_supplier_invoices (id, company_id) ON DELETE RESTRICT,
  CONSTRAINT fk_adjustment_notes_journal_entry FOREIGN KEY (journal_entry_id, company_id)
    REFERENCES public.journal_entries (id, company_id) ON DELETE SET NULL (journal_entry_id)
);

CREATE INDEX IF NOT EXISTS idx_adjustment_notes_company ON public.adjustment_notes (company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_adjustment_notes_sales_invoice ON public.adjustment_notes (company_id, sales_invoice_id);
CREATE INDEX IF NOT EXISTS idx_adjustment_notes_supplier_invoice ON public.adjustment_notes (company_id, supplier_invoice_id);

CREATE OR REPLACE FUNCTION public.trg_fn_adjustment_notes_posted_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN
      RAISE EXCEPTION 'CANNOT_DELETE_POSTED_ADJUSTMENT_NOTE: posted adjustment note % cannot be deleted.', OLD.id;
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'posted' THEN
    RAISE EXCEPTION 'CANNOT_MODIFY_POSTED_ADJUSTMENT_NOTE: posted adjustment note % cannot be changed.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_adjustment_notes_posted_guard ON public.adjustment_notes;
CREATE TRIGGER trg_adjustment_notes_posted_guard
  BEFORE UPDATE OR DELETE ON public.adjustment_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_adjustment_notes_posted_guard();

ALTER TABLE public.adjustment_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.adjustment_notes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS adjustment_notes_tenant_isolation ON public.adjustment_notes;
CREATE POLICY adjustment_notes_tenant_isolation ON public.adjustment_notes
  TO an_app
  USING (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.adjustment_notes TO an_app;
REVOKE ALL ON public.adjustment_notes FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.trg_fn_adjustment_notes_posted_guard() FROM PUBLIC, anon, authenticated;
