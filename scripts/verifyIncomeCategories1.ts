import { check, blocked, summary } from './lib/testkit.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultJournalService } from '../src/server/accounting/journalService.js';
import { defaultReportsService } from '../src/server/accounting/reportsService.js';
import { defaultPlCategoryService as pl } from '../src/server/accounting/plCategoryService.js';

async function rejects(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e: any) { return String(e?.message || e); }
}
async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Income categories test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `t_ic1_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const mkCo = async (n: string) => (await new CompanyRepository().create({ code: `${n}_${sfx}`, nameAr: 'شركة تصنيف ' + n, createdBy: actor })).id;
  const cid = await mkCo('A'); const other = await mkCo('B');
  const a = (co: string, c: string, n: string, t: any) => defaultAccountService.createAccount(co, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const acc = { cash: await a(cid, '1010', 'نقدية', 'asset'), rev: await a(cid, '4100', 'مبيعات', 'revenue'), opx: await a(cid, '5100', 'مصروف تشغيل', 'expense'), fin: await a(cid, '5700', 'فوائد قرض', 'expense'), tax: await a(cid, '5800', 'ضريبة دخل', 'expense'), inv: await a(cid, '4500', 'إيراد استثمار', 'revenue'), eq: await a(cid, '3100', 'رأس مال', 'equity') };
  const otherRev = await a(other, '4100', 'مبيعات', 'revenue');
  await defaultPeriodService.createPeriod(cid, { code: 'FY-2026', startDate: '2026-01-01', endDate: '2026-12-31' }, actor);
  const post = async (lines: any[]) => { const d = await defaultJournalService.createDraftEntry(cid, { entryDate: '2026-03-01', memo: 'اختبار', lines } as any, actor, true); await defaultJournalService.postEntry(cid, d.id, actor, true); };
  await post([{ accountId: acc.cash, debit: 10000, credit: 0 }, { accountId: acc.rev, debit: 0, credit: 10000 }]);
  await post([{ accountId: acc.opx, debit: 3000, credit: 0 }, { accountId: acc.cash, debit: 0, credit: 3000 }]);
  await post([{ accountId: acc.fin, debit: 500, credit: 0 }, { accountId: acc.cash, debit: 0, credit: 500 }]);
  await post([{ accountId: acc.tax, debit: 700, credit: 0 }, { accountId: acc.cash, debit: 0, credit: 700 }]);
  await post([{ accountId: acc.cash, debit: 200, credit: 0 }, { accountId: acc.inv, debit: 0, credit: 200 }]);
  const r0 = await defaultReportsService.getIncomeStatement(cid, {});
  await check('IC-1 before any mapping: net 6000 and everything in operating', r0.netIncome === '6000.00' && r0.categories.operating === '6000.00', JSON.stringify([r0.netIncome, r0.categories, r0.unclassifiedAccounts]));
  await check('IC-2 unclassified count = number of income/expense accounts with postings (5)', r0.unclassifiedAccounts === 5, String(r0.unclassifiedAccounts));
  await pl.set(cid, acc.fin, 'financing', actor); await pl.set(cid, acc.tax, 'income_taxes', actor); await pl.set(cid, acc.inv, 'investing', actor);
  const r1 = await defaultReportsService.getIncomeStatement(cid, {});
  await check('IC-3 net income unchanged by mapping (6000.00)', r1.netIncome === r0.netIncome && r1.totalRevenue === r0.totalRevenue && r1.totalExpenses === r0.totalExpenses, JSON.stringify([r1.netIncome, r1.totalRevenue, r1.totalExpenses]));
  await check('IC-4 categories: operating 7000, investing 200, financing -500, taxes -700', r1.categories.operating === '7000.00' && r1.categories.investing === '200.00' && r1.categories.financing === '-500.00' && r1.categories.incomeTaxes === '-700.00', JSON.stringify(r1.categories));
  await check('IC-5 operating profit 7000, profit before financing and income taxes 7200', r1.operatingProfit === '7000.00' && r1.profitBeforeFinancingAndIncomeTaxes === '7200.00', JSON.stringify([r1.operatingProfit, r1.profitBeforeFinancingAndIncomeTaxes]));
  await check('IC-6 subtotals reconcile: pbfit + financing + taxes = net income', r1.profitBeforeFinancingAndIncomeTaxes === '7200.00' && (7200 - 500 - 700).toFixed(2) === r1.netIncome);
  await check('IC-7 unclassified now 2 (sales, operating expense)', r1.unclassifiedAccounts === 2, String(r1.unclassifiedAccounts));
  await check('IC-8 balance accounts cannot be classified', !!(await rejects(() => pl.set(cid, acc.cash, 'operating', actor))));
  await check('IC-9 invalid category refused', !!(await rejects(() => pl.set(cid, acc.fin, 'other', actor))));
  await check('IC-10 another company account refused (no cross-tenant mapping)', !!(await rejects(() => pl.set(cid, otherRev, 'operating', actor))));
  await pl.set(cid, acc.fin, null, actor);
  const r2 = await defaultReportsService.getIncomeStatement(cid, {});
  await check('IC-11 clearing returns the account to operating, net unchanged', r2.categories.financing === '0.00' && r2.netIncome === '6000.00' && r2.unclassifiedAccounts === 3, JSON.stringify([r2.categories, r2.unclassifiedAccounts]));
  const list = await pl.list(cid);
  await check('IC-12 list shows only income/expense accounts with category', list.length === 5 && list.find((x: any) => x.accountId === acc.tax)?.category === 'income_taxes');
  const cross = await withTenantTransaction(other, async (tx) => (await tx.query<any>(`SELECT count(*)::int n FROM account_pl_categories`)).rows[0].n);
  await check('IC-13 tenant isolation: the other company sees no mappings', cross === 0, String(cross));
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
