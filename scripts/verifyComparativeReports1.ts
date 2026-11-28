import { check, blocked, summary } from './lib/testkit.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultJournalService } from '../src/server/accounting/journalService.js';
import { defaultReportsService } from '../src/server/accounting/reportsService.js';
import { defaultComparativeReportsService as cmp } from '../src/server/accounting/comparativeReportsService.js';

async function rejects(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e: any) { return String(e?.message || e); }
}
async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Comparative reports test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `t_cr1_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `CR_${sfx}`, nameAr: 'شركة مقارنة', createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const acc = { cash: await a('1010', 'نقدية', 'asset'), rev: await a('4100', 'مبيعات', 'revenue'), rev2: await a('4200', 'إيراد جديد', 'revenue'), opx: await a('5100', 'مصروف', 'expense'), eq: await a('3100', 'رأس مال', 'equity') };
  await defaultPeriodService.createPeriod(cid, { code: 'FY-2026', startDate: '2026-01-01', endDate: '2026-12-31' }, actor);
  const post = async (date: string, lines: any[]) => { const d = await defaultJournalService.createDraftEntry(cid, { entryDate: date, memo: 'اختبار', lines } as any, actor, true); await defaultJournalService.postEntry(cid, d.id, actor, true); };
  await post('2026-01-10', [{ accountId: acc.cash, debit: 5000, credit: 0 }, { accountId: acc.eq, debit: 0, credit: 5000 }]);
  await post('2026-02-10', [{ accountId: acc.cash, debit: 4000, credit: 0 }, { accountId: acc.rev, debit: 0, credit: 4000 }]);
  await post('2026-02-15', [{ accountId: acc.opx, debit: 1000, credit: 0 }, { accountId: acc.cash, debit: 0, credit: 1000 }]);
  await post('2026-03-10', [{ accountId: acc.cash, debit: 6000, credit: 0 }, { accountId: acc.rev, debit: 0, credit: 6000 }]);
  await post('2026-03-12', [{ accountId: acc.cash, debit: 700, credit: 0 }, { accountId: acc.rev2, debit: 0, credit: 700 }]);
  await post('2026-03-20', [{ accountId: acc.opx, debit: 2500, credit: 0 }, { accountId: acc.cash, debit: 0, credit: 2500 }]);
  const c = await cmp.incomeStatement(cid, { fromDate: '2026-03-01', toDate: '2026-03-31' });
  const sMar = await defaultReportsService.getIncomeStatement(cid, { fromDate: '2026-03-01', toDate: '2026-03-31' });
  const sFeb = await defaultReportsService.getIncomeStatement(cid, { fromDate: '2026-02-01', toDate: '2026-02-28' });
  await check('CR-1 a whole-month period defaults to the previous calendar month: 2026-02-01 to 2026-02-28', c.prior.fromDate === '2026-02-01' && c.prior.toDate === '2026-02-28' && c.priorBasis === 'previous_calendar_months', JSON.stringify([c.prior, c.priorBasis]));
  await check('CR-2 current column equals the separately run March statement', c.netIncome.current === sMar.netIncome && c.revenue.totalCurrent === sMar.totalRevenue && c.expenses.totalCurrent === sMar.totalExpenses, JSON.stringify([c.netIncome, sMar.netIncome]));
  await check('CR-3 prior column equals the separately run February statement', c.netIncome.prior === sFeb.netIncome && c.revenue.totalPrior === sFeb.totalRevenue && c.expenses.totalPrior === sFeb.totalExpenses, JSON.stringify([c.netIncome, sFeb.netIncome]));
  await check('CR-4 net income: March 4200, February 3000, change 1200', c.netIncome.current === '4200.00' && c.netIncome.prior === '3000.00' && c.netIncome.change === '1200.00', JSON.stringify(c.netIncome));
  const nr = c.revenue.rows.find((r) => r.accountCode === '4200');
  await check('CR-5 an account active only in the current period shows prior 0.00 and change 700.00', !!nr && nr.prior === '0.00' && nr.current === '700.00' && nr.change === '700.00', JSON.stringify(nr));
  const s1 = c.revenue.rows.find((r) => r.accountCode === '4100');
  await check('CR-6 sales: 6000 vs 4000, change 2000', !!s1 && s1.current === '6000.00' && s1.prior === '4000.00' && s1.change === '2000.00', JSON.stringify(s1));
  const c2m = await cmp.incomeStatement(cid, { fromDate: '2026-02-01', toDate: '2026-03-31' });
  await check('CR-1b two whole months default to the two months before (2025-12-01 to 2026-01-31)', c2m.prior.fromDate === '2025-12-01' && c2m.prior.toDate === '2026-01-31', JSON.stringify(c2m.prior));
  const cdays = await cmp.incomeStatement(cid, { fromDate: '2026-03-10', toDate: '2026-03-19' });
  await check('CR-1c a 10-day period defaults to the 10 days before (2026-02-28 to 2026-03-09)', cdays.prior.fromDate === '2026-02-28' && cdays.prior.toDate === '2026-03-09' && cdays.priorBasis === 'same_length_before', JSON.stringify([cdays.prior, cdays.priorBasis]));
  const cu = await cmp.incomeStatement(cid, { fromDate: '2026-03-01', toDate: '2026-03-31', compareFromDate: '2026-01-01', compareToDate: '2026-01-31' });
  await check('CR-7 user-chosen prior period (January, no activity) gives prior 0.00', cu.priorBasis === 'custom' && cu.netIncome.prior === '0.00' && cu.netIncome.change === '4200.00', JSON.stringify(cu.netIncome));
  await check('CR-8 missing or reversed dates are refused', !!(await rejects(() => cmp.incomeStatement(cid, { fromDate: '2026-03-01' }))) && !!(await rejects(() => cmp.incomeStatement(cid, { fromDate: '2026-03-31', toDate: '2026-03-01' }))) && !!(await rejects(() => cmp.incomeStatement(cid, { fromDate: '2026-03-01', toDate: '2026-03-31', compareFromDate: '2026-02-28', compareToDate: '2026-02-01' }))));
  const b = await cmp.balanceSheet(cid, { asOfDate: '2026-03-31', compareAsOfDate: '2026-02-28' });
  const bMar = await defaultReportsService.getBalanceSheet(cid, { asOfDate: '2026-03-31' });
  const bFeb = await defaultReportsService.getBalanceSheet(cid, { asOfDate: '2026-02-28' });
  await check('CR-9 balance sheet columns equal the separately run reports (assets)', b.assets.totalCurrent === bMar.totalAssets && b.assets.totalPrior === bFeb.totalAssets, JSON.stringify([b.assets.totalCurrent, bMar.totalAssets, b.assets.totalPrior, bFeb.totalAssets]));
  await check('CR-10 cash: 12200 at March 31 vs 8000 at February 28 (5000+4000-1000), change 4200', b.assets.rows[0].current === '12200.00' && b.assets.rows[0].prior === '8000.00' && b.assets.rows[0].change === '4200.00', JSON.stringify(b.assets.rows[0]));
  const bd = await cmp.balanceSheet(cid, { asOfDate: '2026-03-31' });
  await check('CR-11 default prior balance sheet date is one year earlier', bd.priorAsOfDate === '2025-03-31' && bd.priorBasis === 'one_year_before', JSON.stringify([bd.priorAsOfDate, bd.priorBasis]));
  await check('CR-12 prior date not before the current date is refused', !!(await rejects(() => cmp.balanceSheet(cid, { asOfDate: '2026-03-31', compareAsOfDate: '2026-03-31' }))));
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
