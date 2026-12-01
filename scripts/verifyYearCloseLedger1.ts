import { check, blocked, summary } from './lib/testkit.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultJournalService } from '../src/server/accounting/journalService.js';
import { defaultYearCloseService } from '../src/server/accounting/yearCloseService.js';
import { TrialBalanceService } from '../src/server/accounting/trialBalanceService.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';

async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('REFUSED: NODE_ENV=test only'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) {
    blocked('DATABASE_URL missing or not loopback. Year close ledger proof is BLOCKED.');
    process.exit(summary().exitCode);
  }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `ycl_${sfx}`, passwordHash: await hashPassword('Ycl-Ledger-Pass-12345'), role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `YCL_${sfx}`, nameAr: 'إقفال سنة مالية', createdBy: actor })).id;

  const acct = async (code: string, nameAr: string, accountType: any) => (await defaultAccountService.createAccount(cid, { code, nameAr, accountType, isPostable: true }, actor)).id;
  const cash = await acct('1100', 'الصندوق', 'asset');
  const rev = await acct('4100', 'إيرادات المبيعات', 'revenue');
  const exp = await acct('5100', 'مصروفات', 'expense');
  const capital = await acct('3100', 'رأس المال', 'equity');
  // retained earnings account created the way the dialog does: a postable equity account separate from share capital
  const re = await acct('3200', 'الأرباح المبقاة', 'equity');
  await defaultPeriodService.createPeriod(cid, { code: '2020-FY', startDate: '2020-01-01', endDate: '2020-12-31' }, actor);
  const post = async (date: string, lines: Array<{ accountId: string; debit: number; credit: number }>) => {
    const d = await defaultJournalService.createDraftEntry(cid, { entryDate: date, memo: 'ycl', lines }, actor, true);
    return defaultJournalService.postEntry(cid, d.id, actor, true);
  };
  await post('2020-03-10', [{ accountId: cash, debit: 5000, credit: 0 }, { accountId: capital, debit: 0, credit: 5000 }]);
  await post('2020-06-15', [{ accountId: cash, debit: 1000, credit: 0 }, { accountId: rev, debit: 0, credit: 1000 }]);
  await post('2020-08-01', [{ accountId: exp, debit: 400, credit: 0 }, { accountId: cash, debit: 0, credit: 400 }]);
  const tb = new TrialBalanceService();
  const bal = async () => { const t = await tb.getTrialBalance(cid, { asOfDate: '2020-12-31' }, actor, true); const m: Record<string, number> = {}; for (const r of t.rows) m[r.accountCode] = r.netBalance; return { m, balanced: t.isBalanced, d: t.grandTotalDebit, c: t.grandTotalCredit }; };
  const before = await bal();
  await check('Y1: before close revenue 1000 credit, expense 400 debit, retained earnings has no balance', Math.abs(before.m['4100']) === 1000 && Math.abs(before.m['5100']) === 400 && !before.m['3200'], JSON.stringify(before.m));

  const input = { fiscalYearCode: 'FY2020', startDate: '2020-01-01', endDate: '2020-12-31', retainedEarningsAccountId: re };
  const wrongType = await defaultYearCloseService.executeYearClose(cid, { ...input, fiscalYearCode: 'FY2020X', retainedEarningsAccountId: rev }, actor, true).then(() => 'ok', (e: any) => String(e?.message || e));
  await check('Y2: a non-equity account cannot receive the result (refused, Arabic message)', wrongType !== 'ok' && /حقوق الملكية/.test(wrongType), wrongType);
  const futureYear = await defaultYearCloseService.executeYearClose(cid, { ...input, fiscalYearCode: 'FY2099', startDate: '2099-01-01', endDate: '2099-12-31', retainedEarningsAccountId: re }, actor, true).then(() => 'ok', (e: any) => String(e?.message || e));
  await check('Y3: a year that has not ended cannot be closed', futureYear !== 'ok', futureYear);
  const notClosedYet = await bal();
  await check('Y4: refused closes changed nothing', JSON.stringify(notClosedYet.m) === JSON.stringify(before.m));

  const rec = await defaultYearCloseService.executeYearClose(cid, input, actor, true);
  await check('Y5: the close record links the chosen retained earnings account and a closing entry, with revenue 1000, expenses 400, net income 600',
    rec.retainedEarningsAccountId === re && !!rec.closingJournalEntryId && Number(rec.totalRevenue) === 1000 && Number(rec.totalExpenses) === 400 && Number(rec.netIncome) === 600, JSON.stringify({ r: rec.totalRevenue, e: rec.totalExpenses, n: rec.netIncome }));
  const after = await bal();
  await check('Y6: after close revenue and expense are zero, retained earnings holds 600 credit, cash and capital unchanged, books balanced',
    !after.m['4100'] && !after.m['5100'] && after.m['3200'] !== undefined && Math.abs(after.m['3200']) === 600 && after.m['1100'] === before.m['1100'] && after.m['3100'] === before.m['3100'] && after.balanced && after.d === after.c, JSON.stringify(after));
  const closing = await withTenantTransaction(cid, async (tx) => (await tx.query<any>(
    'SELECT jl.account_id, jl.debit::float d, jl.credit::float c, je.status FROM journal_lines jl JOIN journal_entries je ON je.company_id = jl.company_id AND je.id = jl.entry_id WHERE jl.company_id = $1 AND je.id = $2', [cid, rec.closingJournalEntryId])).rows);
  const sumD = closing.reduce((a: number, r: any) => a + r.d, 0); const sumC = closing.reduce((a: number, r: any) => a + r.c, 0);
  await check('Y7: the closing entry is posted, balanced, and has a line on revenue (debit 1000), expenses (credit 400) and retained earnings (credit 600)',
    closing.length === 3 && closing.every((r: any) => r.status === 'posted') && sumD === sumC && closing.some((r: any) => r.account_id === rev && r.d === 1000) && closing.some((r: any) => r.account_id === exp && r.c === 400) && closing.some((r: any) => r.account_id === re && r.c === 600), JSON.stringify(closing));
  const second = await defaultYearCloseService.executeYearClose(cid, input, actor, true).then(() => 'ok', (e: any) => String(e?.message || e));
  await check('Y8: closing the same year again is refused (Arabic message)', second !== 'ok' && /مسبقاً/.test(second), second);
  const overlap = await defaultYearCloseService.executeYearClose(cid, { ...input, fiscalYearCode: 'FY2020B', startDate: '2020-07-01' }, actor, true).then(() => 'ok', (e: any) => String(e?.message || e));
  await check('Y9: an overlapping range under another code is refused', overlap !== 'ok', overlap);
  const afterSecond = await bal();
  const closes = await defaultYearCloseService.listYearCloses(cid);
  await check('Y10: after the refused re-closes the balances are unchanged and exactly one close record exists', JSON.stringify(afterSecond.m) === JSON.stringify(after.m) && closes.filter((c: any) => c.fiscalYearCode === 'FY2020').length === 1, `n=${closes.length}`);
  console.log('[verify:year-close-ledger] done');
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
