import { DbExecutor } from '../db/types.js';
import { POSTED_PAYMENT_ALLOCATIONS_SQL, postedPaymentAllocationsSql, creditAppliedNetSql, creditRefundedSql, creditNotedSql } from './paymentAllocationSql.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { MONEY_SCALE, fromMinorUnits, toMinorUnits } from '../lib/numeric.js';
import {
  diffCalendarDays,
  resolveCompanyToday,
  toCalendarDate,
} from '../lib/calendarDate.js';

export interface ApOpenItemRow {
  invoiceId: string;
  companyId: string;
  supplierId: string;
  supplierCode: string;
  supplierNameAr: string;
  supplierInvoiceNo: string;
  invoiceNo: string | null;
  invoiceDate: string;
  dueDate: string | null;
  invoiceTotal: number;
  creditedReturnTotal: number;
  paidPaymentTotal: number;
  remainingOpenAmount: number;
  supplierCreditAmount: number;
  /** Remaining balance with its sign: negative when the supplier owes us (paid more than the invoice net of returns). */
  signedBalance: number;
  /** Supplier credit received from other invoices minus credit given to them (migration 099). */
  creditAppliedNet: number;
  /** Supplier credit the supplier refunded back as cash (migration 111); consumes the credit balance. */
  creditRefundedTotal: number;
  paymentStatus: 'open' | 'partial' | 'paid';
  agingDays: number;
}

export function computeApOpenAmounts(
  invoiceTotalRaw: unknown,
  creditedReturnTotalRaw: unknown,
  paidPaymentTotalRaw: unknown,
  creditAppliedNetRaw: unknown = 0,
  creditRefundedRaw: unknown = 0
): {
  invoiceTotal: number;
  creditedReturnTotal: number;
  paidPaymentTotal: number;
  remainingOpenAmount: number;
  supplierCreditAmount: number;
  signedBalance: number;
  creditAppliedNet: number;
  creditRefundedTotal: number;
  paymentStatus: 'open' | 'partial' | 'paid';
} {
  const invUnits = toMinorUnits(invoiceTotalRaw, MONEY_SCALE);
  const retUnits = toMinorUnits(creditedReturnTotalRaw, MONEY_SCALE);
  const payUnits = toMinorUnits(paidPaymentTotalRaw, MONEY_SCALE);
  const appliedUnits = toMinorUnits(creditAppliedNetRaw, MONEY_SCALE);
  const refundedUnits = toMinorUnits(creditRefundedRaw, MONEY_SCALE);
  const openUnits = invUnits - retUnits - payUnits - appliedUnits + refundedUnits;

  const invoiceTotal = Number(fromMinorUnits(invUnits, MONEY_SCALE));
  const creditedReturnTotal = Number(fromMinorUnits(retUnits, MONEY_SCALE));
  const paidPaymentTotal = Number(fromMinorUnits(payUnits, MONEY_SCALE));
  const remainingOpenAmount =
    openUnits > BigInt(0) ? Number(fromMinorUnits(openUnits, MONEY_SCALE)) : 0;

  const supplierCreditAmount =
    openUnits < BigInt(0) ? Number(fromMinorUnits(-openUnits, MONEY_SCALE)) : 0;

  const signedBalance = Number(fromMinorUnits(openUnits, MONEY_SCALE));

  let paymentStatus: 'open' | 'partial' | 'paid' = 'open';
  if (remainingOpenAmount <= 0) {
    paymentStatus = 'paid';
  } else if (paidPaymentTotal > 0 || creditedReturnTotal > 0) {
    paymentStatus = 'partial';
  }

  return {
    invoiceTotal,
    creditedReturnTotal,
    paidPaymentTotal,
    remainingOpenAmount,
    supplierCreditAmount,
    signedBalance,
    creditAppliedNet: Number(fromMinorUnits(appliedUnits, MONEY_SCALE)),
    creditRefundedTotal: Number(fromMinorUnits(refundedUnits, MONEY_SCALE)),
    paymentStatus,
  };
}

export class ApOpenItemsService {
  async listOpenItems(companyId: string, supplierId?: string, customExecutor?: DbExecutor, asOfDate?: string): Promise<ApOpenItemRow[]> {
    const run = async (executor: DbExecutor) => {
      // تاريخ القطع المشترك: كل مبلغ بيتقيّد بتاريخ ترحيل قيده (entry_date) — نفس أساس التحكم.
      // غياب التاريخ = تاريخ الشركة النهاردة، مش «بلا حد».
      const cutOff = asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate)
        ? asOfDate
        : await resolveCompanyToday(companyId, executor);
      const params: any[] = [companyId, supplierId || null, cutOff];
      const supplierClause = 'AND ($2::uuid IS NULL OR si.supplier_id = $2)';

      const sql = `
        SELECT
          si.id as "invoiceId",
          si.company_id as "companyId",
          si.supplier_id as "supplierId",
          s.code as "supplierCode",
          s.name_ar as "supplierNameAr",
          si.supplier_invoice_no as "supplierInvoiceNo",
          si.invoice_no as "invoiceNo",
          si.invoice_date::text as "invoiceDate",
          si.due_date::text as "dueDate",
          COALESCE(inv_totals.invoice_total, 0)::text as "invoiceTotal",
          (COALESCE(ret_totals.credited_total, 0) + ${creditNotedSql('si.id', '$3::date')})::text as "creditedReturnTotal",
          COALESCE(pay_totals.paid_total, 0)::text as "paidPaymentTotal",
          ${creditAppliedNetSql('si.id', '$3::date')}::text as "creditAppliedNet",
          ${creditRefundedSql('si.id', '$3::date')}::text as "creditRefundedTotal",
          GREATEST(
            0,
            COALESCE(inv_totals.invoice_total, 0) - COALESCE(ret_totals.credited_total, 0) - ${creditNotedSql('si.id', '$3::date')} - COALESCE(pay_totals.paid_total, 0) - ${creditAppliedNetSql('si.id', '$3::date')} + ${creditRefundedSql('si.id', '$3::date')}
          )::text as "remainingOpenAmount"
        FROM purch_supplier_invoices si
        INNER JOIN purch_suppliers s ON s.id = si.supplier_id AND s.company_id = si.company_id
        LEFT JOIN (
          SELECT invoice_id, SUM(qty * unit_cost) as invoice_total
          FROM purch_supplier_invoice_lines
          WHERE company_id = $1
          GROUP BY invoice_id
        ) inv_totals ON inv_totals.invoice_id = si.id
        LEFT JOIN (
          SELECT pr.invoice_id, SUM(prl.qty * prl.unit_cost) as credited_total
          FROM purch_return_lines prl
          INNER JOIN purch_returns pr ON pr.id = prl.return_id AND pr.company_id = prl.company_id
          LEFT JOIN journal_entries pre ON pre.id = pr.journal_entry_id AND pre.company_id = pr.company_id
          WHERE pr.company_id = $1 AND pr.status = 'posted' AND pr.invoice_id IS NOT NULL
            AND (pre.id IS NULL OR pre.entry_date <= $3::date)
          GROUP BY pr.invoice_id
        ) ret_totals ON ret_totals.invoice_id = si.id
        LEFT JOIN (
          SELECT invoice_id, SUM(amount) as paid_total
          FROM ${postedPaymentAllocationsSql('$3::date')} alloc
          GROUP BY invoice_id
        ) pay_totals ON pay_totals.invoice_id = si.id
        LEFT JOIN journal_entries sie ON sie.id = si.journal_entry_id AND sie.company_id = si.company_id
        WHERE si.company_id = $1 AND si.status = 'posted' AND (sie.id IS NULL OR sie.entry_date <= $3::date) ${supplierClause}
        ORDER BY si.invoice_date ASC, si.created_at ASC;
      `;
      const res = await executor.query<any>(sql, params);
      const rows: ApOpenItemRow[] = [];
      const companyToday = await resolveCompanyToday(companyId, executor);

      for (const r of res.rows) {
        const amounts = computeApOpenAmounts(
          r.invoiceTotal,
          r.creditedReturnTotal,
          r.paidPaymentTotal,
          r.creditAppliedNet,
          r.creditRefundedTotal
        );

        const invDateStr = toCalendarDate(r.invoiceDate);
        const dueDateStr = toCalendarDate(r.dueDate);
        const agingDays = invDateStr
          ? Math.max(0, diffCalendarDays(companyToday, invDateStr))
          : 0;

        rows.push({
          invoiceId: r.invoiceId,
          companyId: r.companyId,
          supplierId: r.supplierId,
          supplierCode: r.supplierCode,
          supplierNameAr: r.supplierNameAr,
          supplierInvoiceNo: r.supplierInvoiceNo,
          invoiceNo: r.invoiceNo || null,
          invoiceDate: invDateStr,
          dueDate: dueDateStr || null,
          invoiceTotal: amounts.invoiceTotal,
          creditedReturnTotal: amounts.creditedReturnTotal,
          paidPaymentTotal: amounts.paidPaymentTotal,
          remainingOpenAmount: amounts.remainingOpenAmount,
          supplierCreditAmount: amounts.supplierCreditAmount,
          signedBalance: amounts.signedBalance,
          creditAppliedNet: amounts.creditAppliedNet,
          creditRefundedTotal: amounts.creditRefundedTotal,
          paymentStatus: amounts.paymentStatus,
          agingDays,
        });
      }

      return rows;
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }
}

export const defaultApOpenItemsService = new ApOpenItemsService();
