/**
 * Posted supplier payment allocations per supplier invoice. Multi-invoice payments store
 * one row per invoice in purch_supplier_payment_lines; legacy payments (no lines rows)
 * count against their header invoice. Parameter $1 must be the company id.
 */
export const POSTED_PAYMENT_ALLOCATIONS_SQL = `(
  SELECT l.invoice_id, l.amount, l.payment_id
  FROM purch_supplier_payment_lines l
  INNER JOIN purch_supplier_payments p ON p.id = l.payment_id AND p.company_id = l.company_id
  WHERE p.company_id = $1 AND p.status = 'posted'
  UNION ALL
  SELECT p.invoice_id, p.amount, p.id AS payment_id
  FROM purch_supplier_payments p
  WHERE p.company_id = $1 AND p.status = 'posted'
    AND NOT EXISTS (SELECT 1 FROM purch_supplier_payment_lines l WHERE l.company_id = p.company_id AND l.payment_id = p.id)
)`;

/**
 * Net supplier credit applied to an invoice (migration 099): credit received from another invoice of the same supplier minus credit given away.
 * Usage: replace INVOICE with the invoice id expression. Parameter $1 must be the company id.
 */
export const creditAppliedNetSql = (invoiceIdExpr: string): string => `COALESCE((
  SELECT SUM(CASE WHEN ca.target_invoice_id = ${invoiceIdExpr} THEN ca.amount ELSE -ca.amount END)
  FROM purch_supplier_credit_applications ca
  WHERE ca.company_id = $1 AND (ca.target_invoice_id = ${invoiceIdExpr} OR ca.source_invoice_id = ${invoiceIdExpr})
), 0)`;

/**
 * Supplier credit refunded back as cash (migration 111): a refund voucher consumes the credit balance of its
 * source invoice, so the invoice's signed balance moves back toward zero by the refunded total.
 * Usage: replace INVOICE with the invoice id expression. Parameter $1 must be the company id.
 */
export const creditRefundedSql = (invoiceIdExpr: string): string => `COALESCE((
  SELECT SUM(r.amount)
  FROM purch_supplier_credit_refunds r
  WHERE r.company_id = $1 AND r.source_invoice_id = ${invoiceIdExpr}
), 0)`;

/**
 * Standalone supplier credit notes (migration 112): a posted note reduces what is owed on its invoice exactly like a
 * posted return does (debit supplier control, credit the note's counter account), with no stock effect.
 * Parameter $1 must be the company id.
 */
export const creditNotedSql = (invoiceIdExpr: string): string => `COALESCE((
  SELECT SUM(n.amount)
  FROM purch_supplier_credit_notes n
  WHERE n.company_id = $1 AND n.invoice_id = ${invoiceIdExpr}
), 0)`;

