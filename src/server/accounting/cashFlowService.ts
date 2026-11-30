import { withTenantTransaction } from '../db/transactionManager.js';
import { DbExecutor } from '../db/types.js';
import { toMinorUnits, fromMinorUnits } from '../lib/numeric.js';
import { ValidationError } from '../http/errors.js';

export type CashFlowSection = 'operating' | 'investing' | 'financing';

export interface CashFlowRow { accountId: string; accountCode: string; accountNameAr: string; amount: string }
export interface CashFlowReport {
  fromDate: string;
  toDate: string;
  openingCash: string;
  operating: { rows: CashFlowRow[]; total: string };
  investing: { rows: CashFlowRow[]; total: string };
  financing: { rows: CashFlowRow[]; total: string };
  netChange: string;
  closingCash: string;
  method: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FIXED_ASSET_RE = /(أصول ثابتة|اصول ثابتة|معدات|آلات|الات|مباني|مبانى|سيارات|أثاث|اثاث|عقارات|fixed asset|equipment|machinery|vehicle|property|building)/i;
const LOAN_RE = /(قرض|قروض|تمويل|loan|financ)/i;

/** Section of the cash movement, decided by the counter account (the account on the other side of the cash line). */
export function classifyCounterAccount(a: { accountType: string; nameAr: string; nameEn?: string | null }): CashFlowSection {
  const name = `${a.nameAr || ''} ${a.nameEn || ''}`;
  if (a.accountType === 'equity') return 'financing';
  if (a.accountType === 'liability' && LOAN_RE.test(name)) return 'financing';
  if (a.accountType === 'asset' && FIXED_ASSET_RE.test(name)) return 'investing';
  return 'operating';
}

/**
 * Direct-method cash flow. Cash accounts are the GL accounts linked to cash registers and bank accounts, plus code 1100.
 * For every posted entry, each non-cash line moves cash by (credit - debit); the sum over the entry equals the change in
 * cash, so the three sections add up to the real change in the cash accounts. Transfers between two cash accounts net to zero.
 */
export class CashFlowService {
  async getReport(companyId: string, o: { fromDate?: string; toDate?: string }, customExecutor?: DbExecutor): Promise<CashFlowReport> {
    const from = o.fromDate, to = o.toDate;
    if (!from || !DATE_RE.test(from)) throw new ValidationError('تاريخ البداية مطلوب بصيغة YYYY-MM-DD');
    if (!to || !DATE_RE.test(to)) throw new ValidationError('تاريخ النهاية مطلوب بصيغة YYYY-MM-DD');
    if (from > to) throw new ValidationError('تاريخ البداية بعد تاريخ النهاية');

    const run = async (ex: DbExecutor): Promise<CashFlowReport> => {
      const cashSql = `
        SELECT a.id::text AS id FROM accounts a
         WHERE a.company_id = $1 AND (a.code = '1100'
            OR a.id IN (SELECT gl_account_id FROM cash_registers WHERE company_id = $1 AND gl_account_id IS NOT NULL)
            OR a.id IN (SELECT gl_account_id FROM fin_bank_accounts WHERE company_id = $1 AND gl_account_id IS NOT NULL))`;
      const cashIds = (await ex.query<any>(cashSql, [companyId])).rows.map((r: any) => r.id);

      const openRes = await ex.query<any>(
        `SELECT COALESCE(SUM(l.debit - l.credit), 0)::text AS bal
           FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
          WHERE e.company_id = $1 AND e.status = 'posted' AND e.entry_date < $2::date AND l.account_id = ANY($3::uuid[])`,
        [companyId, from, cashIds]
      );
      const closeRes = await ex.query<any>(
        `SELECT COALESCE(SUM(l.debit - l.credit), 0)::text AS bal
           FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
          WHERE e.company_id = $1 AND e.status = 'posted' AND e.entry_date <= $2::date AND l.account_id = ANY($3::uuid[])`,
        [companyId, to, cashIds]
      );
      const mv = await ex.query<any>(
        `SELECT a.id::text AS account_id, a.code, a.name_ar, a.name_en, a.account_type,
                SUM(l.credit - l.debit)::text AS amount
           FROM journal_lines l
           JOIN journal_entries e ON e.id = l.entry_id
           JOIN accounts a ON a.id = l.account_id
          WHERE e.company_id = $1 AND e.status = 'posted' AND e.entry_date BETWEEN $2::date AND $3::date
            AND l.account_id <> ALL($4::uuid[])
            AND EXISTS (SELECT 1 FROM journal_lines c WHERE c.entry_id = e.id AND c.account_id = ANY($4::uuid[]))
          GROUP BY a.id, a.code, a.name_ar, a.name_en, a.account_type
          ORDER BY a.code`,
        [companyId, from, to, cashIds]
      );

      const sections: Record<CashFlowSection, { rows: CashFlowRow[]; total: bigint }> = {
        operating: { rows: [], total: BigInt(0) },
        investing: { rows: [], total: BigInt(0) },
        financing: { rows: [], total: BigInt(0) },
      };
      for (const r of mv.rows) {
        const minor = toMinorUnits(String(r.amount), 2);
        if (minor === BigInt(0)) continue;
        const sec = classifyCounterAccount({ accountType: r.account_type, nameAr: r.name_ar, nameEn: r.name_en });
        sections[sec].rows.push({ accountId: r.account_id, accountCode: r.code, accountNameAr: r.name_ar, amount: fromMinorUnits(minor, 2) });
        sections[sec].total += minor;
      }
      const opening = toMinorUnits(String(openRes.rows[0]?.bal ?? '0'), 2);
      const closing = toMinorUnits(String(closeRes.rows[0]?.bal ?? '0'), 2);
      const net = sections.operating.total + sections.investing.total + sections.financing.total;
      const sec = (k: CashFlowSection) => ({ rows: sections[k].rows, total: fromMinorUnits(sections[k].total, 2) });
      return {
        fromDate: from, toDate: to,
        openingCash: fromMinorUnits(opening, 2),
        operating: sec('operating'), investing: sec('investing'), financing: sec('financing'),
        netChange: fromMinorUnits(net, 2),
        closingCash: fromMinorUnits(closing, 2),
        method: 'direct',
      };
    };
    if (customExecutor) return run(customExecutor);
    return withTenantTransaction(companyId, run);
  }
}

export const defaultCashFlowService = new CashFlowService();
