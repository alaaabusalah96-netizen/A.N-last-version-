import { check, blocked, summary } from './lib/testkit.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultFixedAssetService as svc } from '../src/server/assets/fixedAssetService.js';

async function rejects(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e: any) { return String(e?.message || e); }
}

// Reversal of an impairment loss (IAS 36 para 110-121). Straight line 12000 over 12 months.
// Months 1-3 posted: accumulated 3000, carrying 9000. Loss at 31 March: recoverable 6000 => loss 3000; review from April, 6 months left.
// Without the impairment the carrying amount at 30 April would be 12000 - 4000 = 8000.
async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Impairment reversal test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `t_fa6_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `R_${sfx}`, nameAr: 'شركة رد اضمحلال', createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const acc = { asset: await a('1210', 'آلات', 'asset'), accum: await a('1219', 'مجمع', 'asset'), exp: await a('5310', 'مصروف', 'expense'), imp: await a('5910', 'خسارة اضمحلال', 'expense'), gain: await a('4910', 'إيراد رد اضمحلال', 'revenue') };
  await defaultPeriodService.createPeriod(cid, { code: 'FY-2026', startDate: '2026-01-01', endDate: '2026-12-31' }, actor);
  const C = await svc.createClass(cid, { code: 'MCH', nameAr: 'آلات', assetAccountId: acc.asset, accumDeprAccountId: acc.accum, deprExpenseAccountId: acc.exp }, actor);
  const G = await svc.createClass(cid, { code: 'GOODWILL', nameAr: 'شهرة', assetAccountId: acc.asset, accumDeprAccountId: acc.accum, deprExpenseAccountId: acc.exp }, actor);
  const mk = (no: string, cls = C.id, o: any = {}) => svc.createAsset(cid, { assetNo: no, nameAr: no, classId: cls, acquisitionDate: '2026-01-01', inServiceDate: '2026-01-01', cost: 12000, salvageValue: 0, usefulLifeMonths: 12, method: 'straight_line', startConvention: 'in_service_month', ...o }, actor);
  const A = await mk('A'); const B = await mk('B'); const W = await mk('W', G.id); const E = await mk('E');
  for (const pe of ['2026-01-31', '2026-02-28', '2026-03-31']) await svc.postRun(cid, pe, actor, true);
  const imp = { testDate: '2026-03-31', recoverableAmount: 6000, basis: 'قيمة الاستخدام حسب تقرير الإدارة', lossAccountId: acc.imp, effectiveMonth: '2026-04-01', remainingLifeMonths: 6, salvageValue: 0, method: 'straight_line' };
  await svc.recordImpairment(cid, A.id, imp, actor, true);
  await svc.recordImpairment(cid, W.id, imp, actor, true);
  await svc.recordImpairment(cid, E.id, imp, actor, true);
  await svc.postRun(cid, '2026-04-30', actor, true); // A: 1000 -> accumulated 4000, impaired 3000, carrying 5000
  const rv = { testDate: '2026-04-30', recoverableAmount: 7000, basis: 'ارتفاع القيمة العادلة بعد تغيّر سعر السوق للآلة', gainAccountId: acc.gain, effectiveMonth: '2026-05-01', remainingLifeMonths: 5, salvageValue: 0, method: 'straight_line' };
  const go = (id: string, o: any = {}) => svc.reverseImpairment(cid, id, { ...rv, ...o }, actor, true);
  await check('RV-1 asset with no impairment loss cannot be reversed', !!(await rejects(() => go(B.id))));
  await check('RV-2 missing basis refused', !!(await rejects(() => go(A.id, { basis: '' }))));
  await check('RV-3 passing of time alone refused', !!(await rejects(() => go(A.id, { basis: 'مرور الوقت' }))));
  await check('RV-4 gain account of the wrong type (expense) refused', !!(await rejects(() => go(A.id, { gainAccountId: acc.imp }))));
  await check('RV-5 recoverable amount not above carrying (5000) refused', !!(await rejects(() => go(A.id, { recoverableAmount: 5000 }))));
  await check('RV-6 goodwill class refused', /الشهرة/.test((await rejects(() => go(W.id))) || ''));
  await check('RV-7 effective month inside a posted month refused', !!(await rejects(() => go(A.id, { effectiveMonth: '2026-04-01' }))));
  const before = (await svc.listAssets(cid)).find((x: any) => x.id === A.id)!;
  const r = await go(A.id);
  // cap = 12000 - 4000 (original schedule to April) = 8000; recoverable 7000 is below the cap, so the reversal is 7000 - 5000 = 2000.
  await check('RV-8 reversal 2000: carrying 5000 -> recoverable 7000, below the cap 8000, not capped', r.carryingBefore === 5000 && r.capCarrying === 8000 && r.amount === 2000 && r.capped === false, JSON.stringify(r));
  const jl = await withTenantTransaction(cid, async (tx) => (await tx.query<any>(`SELECT sum(CASE WHEN account_id = $1 THEN debit ELSE 0 END)::float8 acc_dr, sum(CASE WHEN account_id = $2 THEN credit ELSE 0 END)::float8 gain_cr, sum(debit)::float8 d, sum(credit)::float8 c FROM journal_lines WHERE entry_id = $3`, [acc.accum, acc.gain, r.journalEntryId])).rows[0]);
  await check('RV-9 journal: debit accumulated impairment 2000, credit reversal income 2000, balanced', jl.acc_dr === 2000 && jl.gain_cr === 2000 && jl.d === jl.c, JSON.stringify(jl));
  const after = (await svc.listAssets(cid)).find((x: any) => x.id === A.id)!;
  await check('RV-10 net impairment falls from 3000 to 1000 and accumulated depreciation is unchanged', after.impaired === 1000 && after.accumulated === before.accumulated, JSON.stringify([after.impaired, after.accumulated]));
  const pv = await svc.preview(cid, '2026-05-31');
  await check('RV-11 depreciation after the reversal is on the revised carrying amount: 7000 / 5 = 1400', pv.lines.find((l: any) => l.assetNo === 'A')?.amount === 1400, JSON.stringify(pv.lines.map((l: any) => [l.assetNo, l.amount])));
  await check('RV-12 a second reversal at the same carrying amount is refused (no new estimate)', !!(await rejects(() => go(A.id, { testDate: '2026-04-30', effectiveMonth: '2026-06-01', recoverableAmount: 7000 }))));
  const re = await go(E.id, { recoverableAmount: 20000 });
  await check('RV-16 recoverable far above the cap: the reversal stops at the cap (carrying 5000 -> 8000, amount 3000, capped)', re.amount === 3000 && re.capped === true && re.capCarrying === 8000, JSON.stringify(re));
  const e2 = (await svc.listAssets(cid)).find((x: any) => x.id === E.id)!;
  await check('RV-17 carrying amount after the capped reversal equals the no-impairment carrying amount 8000', Math.round((e2.cost - e2.accumulated - e2.impaired) * 100) === 800000, JSON.stringify([e2.accumulated, e2.impaired]));
  for (const pe of ['2026-05-31', '2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30']) await svc.postRun(cid, pe, actor, true);
  const fin = (await svc.listAssets(cid)).find((x: any) => x.id === A.id)!;
  await check('RV-13 asset ends at exactly zero carrying amount at the end of the revised life', fin.status === 'fully_depreciated' && Math.round((fin.cost - fin.accumulated - fin.impaired) * 100) === 0, JSON.stringify([fin.status, fin.accumulated, fin.impaired]));
  const list = await svc.listImpairmentReversals(cid);
  await check('RV-14 reversals list shows the row with the cap', list.length === 2 && list.some((x: any) => x.assetNo === 'A' && x.capCarrying === 8000 && x.amount === 2000), JSON.stringify(list));
  await check('RV-15 the reversal log is append-only (DELETE refused)', !!(await rejects(() => withTenantTransaction(cid, async (tx) => { await tx.query(`DELETE FROM fixed_asset_impairment_reversals`); }))));
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
