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
 * نفس تخصيصات المدفوعات لكن مقيّدة بتاريخ ترحيل قيد السداد نفسه (entry_date <= cutOffSql).
 * تاريخ القطع المشترك بيمشي على تاريخ الترحيل، مش تاريخ المستند، عشان يطابق التحكم بالحرف.
 * Usage: parameter $1 must be the company id, and cutOffSql a SQL expression like `$3::date`.
 */
export const postedPaymentAllocationsSql = (cutOffSql: string): string => `(
  SELECT l.invoice_id, l.amount, l.payment_id
  FROM purch_supplier_payment_lines l
  INNER JOIN purch_supplier_payments p ON p.id = l.payment_id AND p.company_id = l.company_id
  LEFT JOIN journal_entries pe ON pe.id = p.journal_entry_id AND pe.company_id = p.company_id
  WHERE p.company_id = $1 AND p.status = 'posted' AND (pe.id IS NULL OR pe.entry_date <= ${cutOffSql})
  UNION ALL
  SELECT p.invoice_id, p.amount, p.id AS payment_id
  FROM purch_supplier_payments p
  LEFT JOIN journal_entries pe ON pe.id = p.journal_entry_id AND pe.company_id = p.company_id
  WHERE p.company_id = $1 AND p.status = 'posted' AND (pe.id IS NULL OR pe.entry_date <= ${cutOffSql})
    AND NOT EXISTS (SELECT 1 FROM purch_supplier_payment_lines l WHERE l.company_id = p.company_id AND l.payment_id = p.id)
)`;

/**
 * Net supplier credit applied to an invoice (migration 099): credit received from another invoice of the same supplier minus credit given away.
 * Usage: replace INVOICE with the invoice id expression. Parameter $1 must be the company id.
 */
export const creditAppliedNetSql = (invoiceIdExpr: string, cutOffSql?: string): string => `COALESCE((
  SELECT SUM(CASE WHEN ca.target_invoice_id = ${invoiceIdExpr} THEN ca.amount ELSE -ca.amount END)
  FROM purch_supplier_credit_applications ca
  WHERE ca.company_id = $1 AND (ca.target_invoice_id = ${invoiceIdExpr} OR ca.source_invoice_id = ${invoiceIdExpr})
    ${cutOffSql ? `AND ca.application_date <= ${cutOffSql}` : ''}
), 0)`;

/**
 * Supplier credit refunded back as cash (migration 111): a refund voucher consumes the credit balance of its
 * source invoice, so the invoice's signed balance moves back toward zero by the refunded total.
 * Usage: replace INVOICE with the invoice id expression. Parameter $1 must be the company id.
 */
export const creditRefundedSql = (invoiceIdExpr: string, cutOffSql?: string): string => `COALESCE((
  SELECT SUM(r.amount)
  FROM purch_supplier_credit_refunds r
  LEFT JOIN journal_entries rje ON rje.id = r.journal_entry_id AND rje.company_id = r.company_id
  WHERE r.company_id = $1 AND r.source_invoice_id = ${invoiceIdExpr}
    ${cutOffSql ? `AND (rje.id IS NULL OR rje.entry_date <= ${cutOffSql})` : ''}
), 0)`;

/**
 * Everything a posted note takes off (or adds to) its invoice, with no stock effect:
 *  - standalone supplier credit notes (migration 112) reduce what is owed exactly like a posted return does
 *    (debit supplier control, credit the note's counter account);
 *  - supplier adjustment notes (migration 121) move the payable in the direction of the note: a decrease note
 *    (إشعار خصم) debits supplier control and lowers what we owe, an increase note (إشعار إضافة) credits it and
 *    leaves the invoice open for the extra amount. The increase therefore enters with the opposite sign.
 * A note whose journal entry was reversed no longer moves anything: its reversal restores the payable, so the note
 * is excluded here instead of being counted and then cancelled somewhere else. Every AP consumer shares this fragment
 * (open items, aging, credit application, payment), so the party layer and the control account stay on the same rule.
 * Parameter $1 must be the company id.
 */
export const creditNotedSql = (invoiceIdExpr: string, cutOffSql?: string): string => `(COALESCE((
  SELECT SUM(n.amount)
  FROM purch_supplier_credit_notes n
  LEFT JOIN journal_entries nce ON nce.id = n.journal_entry_id AND nce.company_id = n.company_id
  WHERE n.company_id = $1 AND n.invoice_id = ${invoiceIdExpr}
    ${cutOffSql ? `AND (nce.id IS NULL OR nce.entry_date <= ${cutOffSql})` : ''}
    AND NOT EXISTS (
      SELECT 1
      FROM journal_entries nje
      JOIN journal_entries nrev
        ON nrev.id = nje.reversed_by_entry_id
       AND nrev.company_id = nje.company_id
       AND nrev.status = 'posted'
      WHERE nje.id = n.journal_entry_id
        AND nje.company_id = n.company_id
    )
), 0) + COALESCE((
  SELECT SUM(CASE WHEN an.direction = 'decrease' THEN an.total_amount ELSE -an.total_amount END)
  FROM adjustment_notes an
  LEFT JOIN journal_entries ane ON ane.id = an.journal_entry_id AND ane.company_id = an.company_id
  WHERE an.company_id = $1 AND an.status = 'posted' AND an.party_type = 'supplier'
    AND an.supplier_invoice_id = ${invoiceIdExpr}
    ${cutOffSql ? `AND (ane.id IS NULL OR ane.entry_date <= ${cutOffSql})` : ''}
    AND NOT EXISTS (
      SELECT 1
      FROM journal_entries anje
      JOIN journal_entries anrev
        ON anrev.id = anje.reversed_by_entry_id
       AND anrev.company_id = anje.company_id
       AND anrev.status = 'posted'
      WHERE anje.id = an.journal_entry_id
        AND anje.company_id = an.company_id
    )
), 0))`;

