import { DbExecutor } from '../db/index.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { NotFoundError, ValidationError } from '../http/errors.js';
import { toCalendarDate } from '../lib/calendarDate.js';

export interface CustomerStatementLine {
  date: string;
  type: 'invoice' | 'collection' | 'return' | 'adjustment_increase' | 'adjustment_decrease';
  docNo: string | null;
  debit: number;
  credit: number;
  balance: number;
}

export interface CustomerStatement {
  customerId: string;
  customerCode: string;
  customerNameAr: string;
  from: string | null;
  to: string | null;
  openingBalance: number;
  totalDebit: number;
  totalCredit: number;
  closingBalance: number;
  lines: CustomerStatementLine[];
}

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const cents = (n: number) => Math.round(n * 100) / 100;

// Posted documents only: invoices are debit, collections and returns are credit.
const MOVEMENTS_SQL = `
  SELECT 'invoice' AS type, i.invoice_date::text AS date, i.invoice_no AS doc_no, i.total_amount AS debit, 0 AS credit, i.created_at AS ord
    FROM sales_invoices i WHERE i.company_id = $1 AND i.customer_id = $2 AND i.status = 'posted'
  UNION ALL
  SELECT 'collection', c.collection_date::text, c.collection_no, 0, c.amount, c.created_at
    FROM sales_collections c WHERE c.company_id = $1 AND c.customer_id = $2 AND c.status = 'posted'
  UNION ALL
  SELECT 'return', r.return_date::text, r.return_no, 0, r.total_amount, r.created_at
    FROM sales_returns r WHERE r.company_id = $1 AND r.customer_id = $2 AND r.status = 'posted'
  UNION ALL
  -- 5c: a posted customer adjustment note is a movement in its own direction (increase = debit, decrease = credit)
  SELECT CASE WHEN an.direction = 'increase' THEN 'adjustment_increase' ELSE 'adjustment_decrease' END,
         an.note_date::text, an.note_no,
         CASE WHEN an.direction = 'increase' THEN an.total_amount ELSE 0 END,
         CASE WHEN an.direction = 'decrease' THEN an.total_amount ELSE 0 END,
         an.created_at
    FROM adjustment_notes an
   WHERE an.company_id = $1 AND an.customer_id = $2 AND an.party_type = 'customer' AND an.status = 'posted'
`;

export class CustomerStatementService {
  async getStatement(
    companyId: string,
    customerId: string,
    from?: string,
    to?: string,
    customExecutor?: DbExecutor
  ): Promise<CustomerStatement> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!customerId || !isUuid(customerId)) throw new ValidationError('معرف العميل غير صالح');
    if (from && !isDate(from)) throw new ValidationError('تاريخ البداية غير صالح');
    if (to && !isDate(to)) throw new ValidationError('تاريخ النهاية غير صالح');
    if (from && to && from > to) throw new ValidationError('تاريخ البداية بعد تاريخ النهاية');

    const run = async (ex: DbExecutor): Promise<CustomerStatement> => {
      const cust = await ex.query<any>(
        `SELECT id, code, name_ar FROM sales_customers WHERE company_id = $1 AND id = $2`,
        [companyId, customerId]
      );
      if (cust.rows.length === 0) throw new NotFoundError('العميل غير موجود');
      const res = await ex.query<any>(
        `SELECT * FROM (${MOVEMENTS_SQL}) m ORDER BY m.date ASC, m.ord ASC`,
        [companyId, customerId]
      );
      let opening = 0;
      let running = 0;
      let totalDebit = 0;
      let totalCredit = 0;
      const lines: CustomerStatementLine[] = [];
      for (const row of res.rows) {
        const date = toCalendarDate(row.date) || String(row.date);
        const debit = cents(Number(row.debit) || 0);
        const credit = cents(Number(row.credit) || 0);
        if (from && date < from) {
          opening = cents(opening + debit - credit);
          running = opening;
          continue;
        }
        if (to && date > to) continue;
        running = cents(running + debit - credit);
        totalDebit = cents(totalDebit + debit);
        totalCredit = cents(totalCredit + credit);
        lines.push({ date, type: row.type, docNo: row.doc_no || null, debit, credit, balance: running });
      }
      return {
        customerId,
        customerCode: cust.rows[0].code,
        customerNameAr: cust.rows[0].name_ar,
        from: from || null,
        to: to || null,
        openingBalance: opening,
        totalDebit,
        totalCredit,
        closingBalance: running,
        lines,
      };
    };
    if (customExecutor) return run(customExecutor);
    return withTenantTransaction(companyId, run);
  }
}

export const defaultCustomerStatementService = new CustomerStatementService();
