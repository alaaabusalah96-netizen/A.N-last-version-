import { DbExecutor } from '../db/index.js';
import { POSTED_COLLECTION_ALLOCATIONS_SQL } from './collectionAllocationSql.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { ArAgingReport, ArAgingItem, ArCustomerAgingSummary } from './salesTypes.js';
import { ValidationError } from '../http/errors.js';
import { resolveCompanyToday, toCalendarDate } from '../lib/calendarDate.js';

export class ArAgingService {
  async getAgingReport(companyId: string, customExecutor?: DbExecutor): Promise<ArAgingReport> {
    if (!companyId) throw new ValidationError('companyId is required');

    const run = async (executor: DbExecutor) => {
      const companyToday = await resolveCompanyToday(companyId, executor);
      const sql = `
        SELECT 
          i.id as "invoiceId",
          i.invoice_no as "invoiceNo",
          i.invoice_date::text as "invoiceDate",
          i.due_date::text as "dueDate",
          i.customer_id as "customerId",
          c.code as "customerCode",
          c.name_ar as "customerNameAr",
          i.total_amount as "invoiceTotal",
          COALESCE(col.total, 0) as "collectedAmount",
          COALESCE(ret.total, 0) as "returnedAmount",
          ROUND((i.total_amount - COALESCE(col.total, 0) - COALESCE(ret.total, 0))::numeric, 2) as "remainingOpenAmount",
          GREATEST(0, ($2::date - COALESCE(i.due_date, i.invoice_date)))::int as "agingDays"
        FROM sales_invoices i
        INNER JOIN sales_customers c ON c.id = i.customer_id AND c.company_id = i.company_id
        LEFT JOIN (
          SELECT invoice_id, SUM(amount) as total
          FROM ${POSTED_COLLECTION_ALLOCATIONS_SQL} alloc
          GROUP BY invoice_id
        ) col ON col.invoice_id = i.id
        LEFT JOIN (
          SELECT invoice_id, SUM(total_amount) as total
          FROM sales_returns
          WHERE company_id = $1 AND status = 'posted'
          GROUP BY invoice_id
        ) ret ON ret.invoice_id = i.id
        WHERE i.company_id = $1 AND i.status = 'posted'
          AND ROUND((i.total_amount - COALESCE(col.total, 0) - COALESCE(ret.total, 0))::numeric, 2) <> 0
        ORDER BY "agingDays" DESC, i.invoice_date ASC
      `;

      const res = await executor.query<any>(sql, [companyId, companyToday]);

      const items: ArAgingItem[] = [];
      const customerMap = new Map<string, ArCustomerAgingSummary>();

      let grandTotalOpen = 0;
      let grandTotal0To30 = 0;
      let grandTotal31To60 = 0;
      let grandTotal61Plus = 0;
      let grandTotalCredit = 0;

      for (const row of res.rows) {
        const signedOpen = Math.round(parseFloat(row.remainingOpenAmount || '0') * 100) / 100;
        const remainingOpen = signedOpen > 0 ? signedOpen : 0;
        const creditAmount = signedOpen < 0 ? Math.abs(signedOpen) : 0;
        const agingDays = parseInt(row.agingDays, 10) || 0;

        let bucket: '0-30' | '31-60' | '61+' | 'credit' = '0-30';
        if (creditAmount > 0) {
          bucket = 'credit';
          grandTotalCredit += creditAmount;
        } else if (agingDays > 60) {
          bucket = '61+';
          grandTotal61Plus += remainingOpen;
        } else if (agingDays > 30) {
          bucket = '31-60';
          grandTotal31To60 += remainingOpen;
        } else {
          bucket = '0-30';
          grandTotal0To30 += remainingOpen;
        }

        grandTotalOpen += remainingOpen;

        const item: ArAgingItem = {
          invoiceId: row.invoiceId,
          invoiceNo: row.invoiceNo || row.invoiceId.slice(0, 8),
          invoiceDate: toCalendarDate(row.invoiceDate),
          dueDate: row.dueDate ? (toCalendarDate(row.dueDate) || null) : null,
          customerId: row.customerId,
          customerCode: row.customerCode,
          customerNameAr: row.customerNameAr,
          invoiceTotal: parseFloat(row.invoiceTotal || '0'),
          collectedAmount: parseFloat(row.collectedAmount || '0'),
          remainingOpenAmount: remainingOpen,
          signedOpenAmount: signedOpen,
          creditAmount,
          agingDays,
          bucket,
        };
        items.push(item);

        let summary = customerMap.get(row.customerId);
        if (!summary) {
          summary = {
            customerId: row.customerId,
            customerCode: row.customerCode,
            customerNameAr: row.customerNameAr,
            totalOpenAmount: 0,
            creditBalance: 0,
            netBalance: 0,
            bucket0To30: 0,
            bucket31To60: 0,
            bucket61Plus: 0,
            invoiceCount: 0,
          };
          customerMap.set(row.customerId, summary);
        }

        summary.totalOpenAmount += remainingOpen;
        summary.creditBalance += creditAmount;
        summary.invoiceCount += 1;
        if (bucket === '0-30') summary.bucket0To30 += remainingOpen;
        else if (bucket === '31-60') summary.bucket31To60 += remainingOpen;
        else if (bucket === '61+') summary.bucket61Plus += remainingOpen;
      }

      const round2 = (n: number) => Math.round(n * 100) / 100;
      const customerSummaries = Array.from(customerMap.values()).map((c) => ({
        ...c,
        totalOpenAmount: round2(c.totalOpenAmount),
        creditBalance: round2(c.creditBalance),
        netBalance: round2(c.totalOpenAmount - c.creditBalance),
        bucket0To30: round2(c.bucket0To30),
        bucket31To60: round2(c.bucket31To60),
        bucket61Plus: round2(c.bucket61Plus),
      }));

      return {
        items,
        customerSummaries,
        grandTotalOpen: round2(grandTotalOpen),
        grandTotal0To30: round2(grandTotal0To30),
        grandTotal31To60: round2(grandTotal31To60),
        grandTotal61Plus: round2(grandTotal61Plus),
        grandTotalCredit: round2(grandTotalCredit),
        grandTotalNet: round2(grandTotalOpen - grandTotalCredit),
      };
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }
}

export const defaultArAgingService = new ArAgingService();
