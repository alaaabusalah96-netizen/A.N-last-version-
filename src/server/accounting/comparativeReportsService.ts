import { ValidationError } from '../http/errors.js';
import { toMinorUnits, fromMinorUnits } from '../lib/numeric.js';
import { defaultReportsService, StatementSectionRow } from './reportsService.js';

export interface ComparativeRow { accountId: string; accountCode: string; accountNameAr: string; current: string; prior: string; change: string }
export interface ComparativeSection { rows: ComparativeRow[]; totalCurrent: string; totalPrior: string; totalChange: string }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayMs = 86400000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const ms = (d: string) => Date.parse(d + 'T00:00:00Z');
const need = (v: unknown, f: string): string => { if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(ms(v))) throw new ValidationError(`${f}: صيغة التاريخ غير صحيحة (المتوقع YYYY-MM-DD)`); return v; };

/** Same account in two periods side by side. Amounts come from the same report functions as the single-period statements, so a comparative column always equals the separately run report. */
export class ComparativeReportsService {
  private merge(cur: StatementSectionRow[], pri: StatementSectionRow[]): ComparativeSection {
    const map = new Map<string, ComparativeRow>();
    const put = (r: StatementSectionRow, which: 'current' | 'prior') => {
      const e = map.get(r.accountId) || { accountId: r.accountId, accountCode: r.accountCode, accountNameAr: r.accountNameAr, current: '0.00', prior: '0.00', change: '0.00' };
      e[which] = r.amount; map.set(r.accountId, e);
    };
    cur.forEach((r) => put(r, 'current')); pri.forEach((r) => put(r, 'prior'));
    let tc = BigInt(0), tp = BigInt(0);
    const rows = [...map.values()].sort((a, b) => (a.accountCode < b.accountCode ? -1 : 1)).map((e) => {
      const c = toMinorUnits(e.current, 2), p = toMinorUnits(e.prior, 2); tc += c; tp += p;
      return { ...e, change: fromMinorUnits(c - p, 2) };
    });
    return { rows, totalCurrent: fromMinorUnits(tc, 2), totalPrior: fromMinorUnits(tp, 2), totalChange: fromMinorUnits(tc - tp, 2) };
  }

  /** Prior period defaults to the same number of calendar months before (when the period is whole months), otherwise the same number of days ending the day before it starts. */
  async incomeStatement(companyId: string, o: { fromDate?: string; toDate?: string; compareFromDate?: string; compareToDate?: string }) {
    const from = need(o.fromDate, 'fromDate'), to = need(o.toDate, 'toDate');
    if (from > to) throw new ValidationError('تاريخ البداية بعد تاريخ النهاية');
    let pf = o.compareFromDate, pt = o.compareToDate, basis = 'custom';
    if (!pf && !pt) {
      const df = new Date(ms(from)), dt = new Date(ms(to));
      const monthEnd = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate() === dt.getUTCDate();
      if (df.getUTCDate() === 1 && monthEnd) {
        // whole calendar months: the prior period is the same number of calendar months immediately before
        const n = (dt.getUTCFullYear() - df.getUTCFullYear()) * 12 + dt.getUTCMonth() - df.getUTCMonth() + 1;
        pf = new Date(Date.UTC(df.getUTCFullYear(), df.getUTCMonth() - n, 1)).toISOString().slice(0, 10);
        pt = iso(ms(from) - dayMs); basis = 'previous_calendar_months';
      }
    }
    if (!pf && !pt) { const days = Math.round((ms(to) - ms(from)) / dayMs) + 1; pt = iso(ms(from) - dayMs); pf = iso(ms(from) - days * dayMs); basis = 'same_length_before'; }
    pf = need(pf, 'compareFromDate'); pt = need(pt, 'compareToDate');
    if (pf > pt) throw new ValidationError('بداية فترة المقارنة بعد نهايتها');
    const [cur, pri] = [await defaultReportsService.getIncomeStatement(companyId, { fromDate: from, toDate: to }), await defaultReportsService.getIncomeStatement(companyId, { fromDate: pf, toDate: pt })];
    const revenue = this.merge(cur.revenue, pri.revenue), expenses = this.merge(cur.expenses, pri.expenses);
    const net = (a: string, b: string) => fromMinorUnits(toMinorUnits(a, 2) - toMinorUnits(b, 2), 2);
    return {
      current: { fromDate: from, toDate: to }, prior: { fromDate: pf, toDate: pt }, priorBasis: basis, revenue, expenses,
      netIncome: { current: cur.netIncome, prior: pri.netIncome, change: net(cur.netIncome, pri.netIncome) },
    };
  }

  /** Prior date defaults to the same day one year earlier. */
  async balanceSheet(companyId: string, o: { asOfDate?: string; compareAsOfDate?: string }) {
    const asOf = need(o.asOfDate, 'asOfDate');
    let basis = 'custom'; let prior = o.compareAsOfDate;
    if (!prior) { const d = new Date(ms(asOf)); d.setUTCFullYear(d.getUTCFullYear() - 1); prior = d.toISOString().slice(0, 10); basis = 'one_year_before'; }
    prior = need(prior, 'compareAsOfDate');
    if (prior >= asOf) throw new ValidationError('تاريخ المقارنة يجب أن يسبق تاريخ القائمة');
    const [cur, pri] = [await defaultReportsService.getBalanceSheet(companyId, { asOfDate: asOf }), await defaultReportsService.getBalanceSheet(companyId, { asOfDate: prior })];
    return {
      asOfDate: asOf, priorAsOfDate: prior, priorBasis: basis,
      assets: this.merge(cur.assets, pri.assets), liabilities: this.merge(cur.liabilities, pri.liabilities), equity: this.merge(cur.equity, pri.equity),
    };
  }
}
export const defaultComparativeReportsService = new ComparativeReportsService();
