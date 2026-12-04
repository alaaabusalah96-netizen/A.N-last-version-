-- 131: function search_path hardening, part 2 (item 9 / بند 9).
--
-- WHY
-- A trigger or guard function that references tables by unqualified name resolves them through the
-- caller's search_path at run time. A session that can create a temporary table with a colliding name
-- can shadow the real table and change what the guard reads or writes - the exact exploit migration 115
-- closed for the ledger and purchasing guards. 115 covered 11 functions with ALTER FUNCTION; these 21
-- guard functions were left with the caller's search_path.
--
-- WHAT
-- One reversible ALTER per function, pinning the search path to `public, pg_temp` (the same value 115
-- used). No table, column, trigger, index or row is touched, and no function body is redefined.
--
-- ROLLBACK
-- Each statement has its own reverse written directly above it as a comment. Running all the reverses
-- puts every function back exactly as it was (the functions had no proconfig before this migration).
--
-- VERIFICATION
-- scripts/verifyFunctionSearchPath1.ts reads pg_proc.proconfig for every function listed here on a real
-- database and fails if any of them is missing or unhardened. It is registered in the foundation battery,
-- so the check runs in CI on every push; a static check of this file alone is not accepted as proof.
--
-- ORDERING
-- pg_temp last on purpose: PostgreSQL always searches a temporary schema first regardless of the list,
-- and naming it explicitly keeps that documented rather than implicit.

-- 1) accounting_append_only_guard - first defined in 087_accounting_standards_engine.sql
-- RESET: ALTER FUNCTION public.accounting_append_only_guard() RESET search_path;
ALTER FUNCTION public.accounting_append_only_guard() SET search_path = public, pg_temp;

-- 2) company_policy_elections_guard - first defined in 088_standards_applied_to_journals.sql
-- RESET: ALTER FUNCTION public.company_policy_elections_guard() RESET search_path;
ALTER FUNCTION public.company_policy_elections_guard() SET search_path = public, pg_temp;

-- 3) custody_vouchers_guard - first defined in 059_custody_p2a.sql
-- RESET: ALTER FUNCTION public.custody_vouchers_guard() RESET search_path;
ALTER FUNCTION public.custody_vouchers_guard() SET search_path = public, pg_temp;

-- 4) custody_voucher_lines_guard - first defined in 058_custody_vouchers.sql
-- RESET: ALTER FUNCTION public.custody_voucher_lines_guard() RESET search_path;
ALTER FUNCTION public.custody_voucher_lines_guard() SET search_path = public, pg_temp;

-- 5) custody_cash_counts_guard - first defined in 059_custody_p2a.sql
-- RESET: ALTER FUNCTION public.custody_cash_counts_guard() RESET search_path;
ALTER FUNCTION public.custody_cash_counts_guard() SET search_path = public, pg_temp;

-- 6) fixed_asset_reviews_guard - first defined in 090_fixed_asset_reviews.sql
-- RESET: ALTER FUNCTION public.fixed_asset_reviews_guard() RESET search_path;
ALTER FUNCTION public.fixed_asset_reviews_guard() SET search_path = public, pg_temp;

-- 7) fixed_asset_disposals_guard - first defined in 091_fixed_asset_disposals.sql
-- RESET: ALTER FUNCTION public.fixed_asset_disposals_guard() RESET search_path;
ALTER FUNCTION public.fixed_asset_disposals_guard() SET search_path = public, pg_temp;

-- 8) fixed_asset_components_guard - first defined in 092_fixed_asset_components.sql
-- RESET: ALTER FUNCTION public.fixed_asset_components_guard() RESET search_path;
ALTER FUNCTION public.fixed_asset_components_guard() SET search_path = public, pg_temp;

-- 9) fixed_asset_impairments_guard - first defined in 093_fixed_asset_impairments.sql
-- RESET: ALTER FUNCTION public.fixed_asset_impairments_guard() RESET search_path;
ALTER FUNCTION public.fixed_asset_impairments_guard() SET search_path = public, pg_temp;

-- 10) fixed_asset_part_replacements_guard - first defined in 095_fixed_asset_part_replacements.sql
-- RESET: ALTER FUNCTION public.fixed_asset_part_replacements_guard() RESET search_path;
ALTER FUNCTION public.fixed_asset_part_replacements_guard() SET search_path = public, pg_temp;

-- 11) fixed_asset_impairment_reversals_guard - first defined in 098_fixed_asset_impairment_reversals.sql
-- RESET: ALTER FUNCTION public.fixed_asset_impairment_reversals_guard() RESET search_path;
ALTER FUNCTION public.fixed_asset_impairment_reversals_guard() SET search_path = public, pg_temp;

-- 12) fleet_trip_stops_no_update - first defined in 073_fleet_trips.sql
-- RESET: ALTER FUNCTION public.fleet_trip_stops_no_update() RESET search_path;
ALTER FUNCTION public.fleet_trip_stops_no_update() SET search_path = public, pg_temp;

-- 13) fleet_expenses_freeze - first defined in 074_fleet_expenses.sql
-- RESET: ALTER FUNCTION public.fleet_expenses_freeze() RESET search_path;
ALTER FUNCTION public.fleet_expenses_freeze() SET search_path = public, pg_temp;

-- 14) fleet_trip_positions_immutable - first defined in 076_fleet_trip_positions_immutable.sql
-- RESET: ALTER FUNCTION public.fleet_trip_positions_immutable() RESET search_path;
ALTER FUNCTION public.fleet_trip_positions_immutable() SET search_path = public, pg_temp;

-- 15) fleet_vehicle_maintenance_guard - first defined in 077_fleet_vehicle_maintenance.sql
-- RESET: ALTER FUNCTION public.fleet_vehicle_maintenance_guard() RESET search_path;
ALTER FUNCTION public.fleet_vehicle_maintenance_guard() SET search_path = public, pg_temp;

-- 16) fleet_expense_lines_immutable - first defined in 081_fleet_expense_lines.sql
-- RESET: ALTER FUNCTION public.fleet_expense_lines_immutable() RESET search_path;
ALTER FUNCTION public.fleet_expense_lines_immutable() SET search_path = public, pg_temp;

-- 17) inventory_nrv_guard - first defined in 097_inventory_nrv_writedowns.sql
-- RESET: ALTER FUNCTION public.inventory_nrv_guard() RESET search_path;
ALTER FUNCTION public.inventory_nrv_guard() SET search_path = public, pg_temp;

-- 18) inv_stock_doc_reversal_guard - first defined in 101_stock_document_reversals.sql
-- RESET: ALTER FUNCTION public.inv_stock_doc_reversal_guard() RESET search_path;
ALTER FUNCTION public.inv_stock_doc_reversal_guard() SET search_path = public, pg_temp;

-- 19) purch_credit_application_guard - first defined in 099_supplier_credit_applications.sql
-- RESET: ALTER FUNCTION public.purch_credit_application_guard() RESET search_path;
ALTER FUNCTION public.purch_credit_application_guard() SET search_path = public, pg_temp;

-- 20) purch_credit_refund_guard - first defined in 111_supplier_credit_refunds.sql
-- RESET: ALTER FUNCTION public.purch_credit_refund_guard() RESET search_path;
ALTER FUNCTION public.purch_credit_refund_guard() SET search_path = public, pg_temp;

-- 21) purch_credit_note_guard - first defined in 112_supplier_credit_notes.sql
-- RESET: ALTER FUNCTION public.purch_credit_note_guard() RESET search_path;
ALTER FUNCTION public.purch_credit_note_guard() SET search_path = public, pg_temp;

