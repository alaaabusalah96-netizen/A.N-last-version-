import { DbExecutor } from '../db/index.js';
import { POSTED_COLLECTION_ALLOCATIONS_SQL } from './collectionAllocationSql.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { ArAgingReport, ArAgingItem, ArCustomerAgingSummary } from './salesTypes.js';
import { ValidationError } from '../http/errors.js';
import { resolveArAccountId } from '../accounting/arAccountResolver.js';
import { resolveCompanyToday, toCalendarDate } from '../lib/calendarDate.js';

export class ArAgingService {
  async getAgingReport(companyId: string, customExecutor?: DbExecutor, asOfDate?: string): Promise<ArAgingReport> {
    if (!companyId) throw new ValidationError('companyId is required');

    const run = async (executor: DbExecutor) => {
      // Refuse before reading anything when receivables cannot be identified: a zero report reads as
      // "nothing is owed", which is a wrong answer, not an empty one.
      const arAccountId = await resolveArAccountId(companyId, executor, 'تقرير أعمار الذمم');
      const companyToday = await resolveCompanyToday(companyId, executor);
      // تاريخ القطع المشترك: كل مبلغ بيتقيّد بتاريخ ترحيل قيده (entry_date) مش تاريخ المستند.
      // غياب التاريخ = تاريخ الشركة النهاردة، مش «بلا حد».
      const cutOff = asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : companyToday;
      // The party layer follows the LEDGER, not the document dates: an invoice's balance is what its
      // posted entries on the customer control account say (the posting and, when it was cancelled, the
      // entry that reverses it), minus the posted collections and returns allocated to it. A reversed
      // invoice therefore nets to zero and a return left on it shows as a real credit row instead of
      // disappearing from the party layer.
      const sql = `
        WITH ar_acct AS (
          -- Resolved once, in code, by the same resolver every sales posting path uses: the configured
          -- account, then the conventional 1200 / عملاء account, then refuse. Resolving it here with a
          -- COALESCE made a missing account NULL, every join miss, and the report quietly show zero
          -- receivables with nothing on screen explaining why.
          SELECT $3::uuid AS id
        ), ledger_lines AS (
          -- The invoice's ledger chain is three separate joins, not one three-way OR: the posting
          -- itself, the entry it reverses, and the entry that reverses it. Each arm can use
          -- idx_journal_entries_company_reversed_by (migration 124); as one OR the planner had no
          -- index for the reversal side and scanned every pair of entries (measured on the perf
          -- dataset: 5,998,000 pairs discarded by the join filter, 1,581 ms per run, 26 ms once
          -- the index exists). UNION (not UNION ALL) keeps the OR's set semantics: a line reached
          -- by two arms is still counted once.
          SELECT si.id AS invoice_id, l.id AS line_id
            FROM sales_invoices si
            JOIN journal_entries e1 ON e1.id = si.journal_entry_id AND e1.company_id = si.company_id
            JOIN journal_entries e2 ON e2.id = e1.id AND e2.company_id = si.company_id AND e2.status = 'posted'
            JOIN journal_lines l ON l.entry_id = e2.id AND l.company_id = e2.company_id
            JOIN ar_acct a ON a.id = l.account_id
           WHERE si.company_id = $1 AND e2.entry_date <= $2::date
          UNION
          SELECT si.id, l.id
            FROM sales_invoices si
            JOIN journal_entries e1 ON e1.id = si.journal_entry_id AND e1.company_id = si.company_id
            JOIN journal_entries e2 ON e2.id = e1.reversed_by_entry_id AND e2.company_id = si.company_id AND e2.status = 'posted'
            JOIN journal_lines l ON l.entry_id = e2.id AND l.company_id = e2.company_id
            JOIN ar_acct a ON a.id = l.account_id
           WHERE si.company_id = $1 AND e2.entry_date <= $2::date
          UNION
          SELECT si.id, l.id
            FROM sales_invoices si
            JOIN journal_entries e1 ON e1.id = si.journal_entry_id AND e1.company_id = si.company_id
            JOIN journal_entries e2 ON e2.reversed_by_entry_id = e1.id AND e2.company_id = si.company_id AND e2.status = 'posted'
            JOIN journal_lines l ON l.entry_id = e2.id AND l.company_id = e2.company_id
            JOIN ar_acct a ON a.id = l.account_id
           WHERE si.company_id = $1 AND e2.entry_date <= $2::date
        ), ledger AS (
          SELECT ll.invoice_id, SUM(l.debit - l.credit) AS net
            FROM ledger_lines ll
            JOIN journal_lines l ON l.id = ll.line_id
           GROUP BY ll.invoice_id
        ), notes AS (
          SELECT an.sales_invoice_id AS invoice_id,
                 SUM(CASE WHEN an.direction = 'increase' THEN an.total_amount ELSE -an.total_amount END) AS total
            FROM adjustment_notes an
            JOIN journal_entries ne ON ne.id = an.journal_entry_id AND ne.company_id = $1
           WHERE an.company_id = $1 AND an.status = 'posted' AND an.party_type = 'customer'
             AND ne.entry_date <= $2::date
           GROUP BY an.sales_invoice_id
        )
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
          ROUND((led.net + COALESCE(n.total, 0) - COALESCE(col.total, 0) - COALESCE(ret.total, 0))::numeric, 2) as "remainingOpenAmount",
          GREATEST(0, ($2::date - COALESCE(i.due_date, i.invoice_date)))::int as "agingDays"
        FROM sales_invoices i
        INNER JOIN sales_customers c ON c.id = i.customer_id AND c.company_id = i.company_id
        LEFT JOIN ledger led ON led.invoice_id = i.id
        LEFT JOIN (
          SELECT alloc.invoice_id, SUM(alloc.amount) as total
          FROM ${POSTED_COLLECTION_ALLOCATIONS_SQL} alloc
          JOIN sales_collections ac ON ac.id = alloc.collection_id AND ac.company_id = $1
          LEFT JOIN journal_entries ae ON ae.id = ac.journal_entry_id AND ae.company_id = $1
          WHERE ae.id IS NOT NULL AND ae.entry_date <= $2::date
          GROUP BY alloc.invoice_id
        ) col ON col.invoice_id = i.id
        LEFT JOIN (
          SELECT sr.invoice_id, SUM(sr.total_amount) as total
          FROM sales_returns sr
          LEFT JOIN journal_entries se ON se.id = sr.journal_entry_id AND se.company_id = $1
          WHERE sr.company_id = $1 AND sr.status = 'posted'
            AND se.id IS NOT NULL AND se.entry_date <= $2::date
          GROUP BY sr.invoice_id
        ) ret ON ret.invoice_id = i.id
        LEFT JOIN notes n ON n.invoice_id = i.id
        WHERE i.company_id = $1 AND i.status = 'posted'
          AND led.net IS NOT NULL
          AND ROUND((led.net + COALESCE(n.total, 0) - COALESCE(col.total, 0) - COALESCE(ret.total, 0))::numeric, 2) <> 0
        UNION ALL
        SELECT
          sr.id as "invoiceId",
          sr.return_no as "invoiceNo",
          sr.return_date::text as "invoiceDate",
          NULL::text as "dueDate",
          sr.customer_id as "customerId",
          c.code as "customerCode",
          c.name_ar as "customerNameAr",
          sr.total_amount as "invoiceTotal",
          0 as "collectedAmount",
          0 as "returnedAmount",
          ROUND((0 - sr.total_amount)::numeric, 2) as "remainingOpenAmount",
          GREATEST(0, ($2::date - sr.return_date))::int as "agingDays"
        FROM sales_returns sr
        INNER JOIN sales_customers c ON c.id = sr.customer_id AND c.company_id = sr.company_id
        LEFT JOIN journal_entries se ON se.id = sr.journal_entry_id AND se.company_id = $1
        LEFT JOIN ledger led ON led.invoice_id = sr.invoice_id
        WHERE sr.company_id = $1 AND sr.status = 'posted'
          AND se.entry_date <= $2::date
          AND led.invoice_id IS NULL
        UNION ALL
        SELECT
          an.id as "invoiceId",
          an.note_no as "invoiceNo",
          an.note_date::text as "invoiceDate",
          NULL::text as "dueDate",
          an.customer_id as "customerId",
          c.code as "customerCode",
          c.name_ar as "customerNameAr",
          an.total_amount as "invoiceTotal",
          0 as "collectedAmount",
          0 as "returnedAmount",
          ROUND((CASE WHEN an.direction = 'increase' THEN an.total_amount ELSE -an.total_amount END)::numeric, 2) as "remainingOpenAmount",
          GREATEST(0, ($2::date - an.note_date))::int as "agingDays"
        FROM adjustment_notes an
        INNER JOIN sales_customers c ON c.id = an.customer_id AND c.company_id = an.company_id
        LEFT JOIN journal_entries ne ON ne.id = an.journal_entry_id AND ne.company_id = $1
        LEFT JOIN ledger led ON led.invoice_id = an.sales_invoice_id
        WHERE an.company_id = $1 AND an.status = 'posted' AND an.party_type = 'customer'
          AND ne.entry_date <= $2::date
          AND led.invoice_id IS NULL
        ORDER BY "agingDays" DESC, "invoiceDate" ASC
      `;

      const res = await executor.query<any>(sql, [companyId, cutOff, arAccountId]);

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
