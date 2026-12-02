-- Migration 115: pin search_path on every guard function so a temporary table can no longer shadow
-- the table a guard reads.
--
-- Why: PostgreSQL searches pg_temp FIRST for relation names unless pg_temp is named explicitly in
-- search_path. All 11 functions below carried `search_path = public` (or `pg_catalog, public`), which
-- leaves pg_temp implicitly ahead of public. Proven on the local database before this migration:
--   control : UPDATE on a line of a posted entry -> refused CANNOT_MODIFY_POSTED_LINES
--   exploit : same UPDATE after CREATE TEMP TABLE journal_entries(... 'draft') -> UPDATE 1 (debit changed)
-- Naming pg_temp explicitly, last, removes the implicit first position and closes the bypass.
--
-- Migration 018 (2026-11-28) had relaxed audit_logs_block_mutation from `pg_catalog` (set by migration
-- 010 line 131) to `public`, with no documented reason beyond "advisor compliance" and inside an
-- unrelated commit. It is restored here to pg_catalog (plus pg_temp) - the stricter original intent.
--
-- Body qualification (public.table inside the function bodies) is deliberately NOT part of this file:
-- the search_path pin is what closes the proven vector, and rewriting 11 financial guard bodies by hand
-- under a push deadline is a bigger risk than the defence-in-depth it would add. It is recorded as a
-- follow-up.

ALTER FUNCTION public.audit_logs_block_mutation() SET search_path = pg_catalog, pg_temp;
ALTER FUNCTION public.fn_guard_purch_price_variance_exceptions() SET search_path = public, pg_temp;
ALTER FUNCTION public.trg_fn_config_registry_immutability() SET search_path = public, pg_temp;
ALTER FUNCTION public.trg_fn_journal_entries_immutability() SET search_path = public, pg_temp;
ALTER FUNCTION public.trg_fn_journal_lines_immutability() SET search_path = public, pg_temp;
ALTER FUNCTION public.trg_fn_purch_return_lines_posted_guard() SET search_path = public, pg_temp;
ALTER FUNCTION public.trg_fn_purch_supplier_invoice_lines_posted_guard() SET search_path = public, pg_temp;
ALTER FUNCTION public.trg_fn_purch_supplier_invoice_qty_guard() SET search_path = public, pg_temp;
ALTER FUNCTION public.trg_fn_sales_delivery_lines_posted_guard() SET search_path = public, pg_temp;
ALTER FUNCTION public.trg_fn_sales_invoice_lines_posted_guard() SET search_path = public, pg_temp;
ALTER FUNCTION public.trg_fn_sales_return_lines_posted_guard() SET search_path = public, pg_temp;
