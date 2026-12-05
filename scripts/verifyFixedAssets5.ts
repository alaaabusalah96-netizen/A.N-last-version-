import { check, blocked, summary } from './lib/testkit.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultFixedAssetService as svc } from '../src/server/assets/fixedAssetService.js';
import { defaultStandardsService } from '../src/server/standards/standardsService.js';

async function rejects(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e: any) { return String(e?.message || e); }
}
const me = (d: string) => { const [y, m] = d.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Fixed assets impairment test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `t_fa5_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `I_${sfx}`, nameAr: 'شركة اضمحلال', createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const acc = { asset: await a('1210', 'آلات', 'asset'), accum: await a('1219', 'مجمع', 'asset'), exp: await a('5310', 'مصروف', 'expense'), imp: await a('5910', 'خسارة اضمحلال', 'expense'), rev: await a('4900', 'إيراد', 'revenue'), cash: await a('1010', 'نقدية', 'asset') };
  await defaultPeriodService.createPeriod(cid, { code: 'FY-2026', startDate: '2026-01-01', endDate: '2026-12-31' }, actor);
  const C = await svc.createClass(cid, { code: 'MCH', nameAr: 'آلات', assetAccountId: acc.asset, accumDeprAccountId: acc.accum, deprExpenseAccountId: acc.exp }, actor);
  const mk = (no: string, o: any = {}) => svc.createAsset(cid, { assetNo: no, nameAr: no, classId: C.id, acquisitionDate: '2026-01-01', inServiceDate: '2026-01-01', cost: 12000, salvageValue: 0, usefulLifeMonths: 12, method: 'straight_line', startConvention: 'in_service_month', ...o }, actor);
  const A = await mk('A'); const B = await mk('B');
  for (const pe of ['2026-01-31', '2026-02-28', '2026-03-31']) await svc.postRun(cid, pe, actor, true);
  const base = { testDate: '2026-03-31', recoverableAmount: 6000, basis: 'قيمة الاستخدام حسب تقرير الإدارة', lossAccountId: acc.imp, effectiveMonth: '2026-04-01', remainingLifeMonths: 6, salvageValue: 0, method: 'straight_line' };
  const im = (id: string, o: any = {}) => svc.recordImpairment(cid, id, { ...base, ...o }, actor, true);
  await check('FI-1 recoverable amount not below the carrying amount (9000) is refused: no loss', !!(await rejects(() => im(A.id, { recoverableAmount: 9000 }))));
  await check('FI-2 missing basis refused', !!(await rejects(() => im(A.id, { basis: '' }))));
  await check('FI-3 loss account of the wrong type (revenue) refused', !!(await rejects(() => im(A.id, { lossAccountId: acc.rev }))));
  await check('FI-4 effective month inside a posted month refused', !!(await rejects(() => im(A.id, { effectiveMonth: '2026-03-01' }))));
  await check('FI-5 missing remaining life refused', !!(await rejects(() => im(A.id, { remainingLifeMonths: undefined }))));
  const before = (await svc.listAssets(cid)).find((x: any) => x.id === A.id)!;
  const r = await im(A.id);
  await check('FI-6 impairment recorded: carrying 9000, recoverable 6000, loss 3000', r.carryingBefore === 9000 && r.loss === 3000, JSON.stringify(r));
  const jl = await withTenantTransaction(cid, async (tx) => (await tx.query<any>(`SELECT sum(CASE WHEN account_id = $1 THEN debit ELSE 0 END)::float8 loss_dr, sum(CASE WHEN account_id = $2 THEN credit ELSE 0 END)::float8 acc_cr, sum(debit)::float8 d, sum(credit)::float8 c FROM journal_lines WHERE entry_id = $3`, [acc.imp, acc.accum, r.journalEntryId])).rows[0]);
  await check('FI-7 journal: debit impairment expense 3000, credit accumulated 3000, balanced', jl.loss_dr === 3000 && jl.acc_cr === 3000 && jl.d === jl.c, JSON.stringify(jl));
  const after = (await svc.listAssets(cid)).find((x: any) => x.id === A.id)!;
  await check('FI-8 asset shows impaired 3000 and accumulated depreciation unchanged', after.impaired === 3000 && after.accumulated === before.accumulated, JSON.stringify([after.impaired, after.accumulated]));
  const pv = await svc.preview(cid, '2026-04-30');
  const chA = pv.lines.find((l: any) => l.assetNo === 'A')?.amount; const chB = pv.lines.find((l: any) => l.assetNo === 'B')?.amount;
  await check('FI-9 depreciation after impairment is on the revised carrying amount: (9000-3000)/6 = 1000 for A, 1000 for B unchanged', chA === 1000 && chB === 1000, JSON.stringify(pv.lines.map((l: any) => [l.assetNo, l.amount])));
  for (const pe of ['2026-04-30', '2026-05-31', '2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30']) await svc.postRun(cid, pe, actor, true);
  const fin = (await svc.listAssets(cid)).find((x: any) => x.id === A.id)!;
  await check('FI-10 asset reaches zero carrying amount exactly at the end of the revised life and becomes fully depreciated', fin.status === 'fully_depreciated' && Math.round((fin.cost - fin.accumulated - fin.impaired) * 100) === 0, JSON.stringify([fin.status, fin.accumulated, fin.impaired]));
  const E = await mk('E', { acquisitionDate: '2026-10-01', inServiceDate: '2026-10-01' });
  const early = await rejects(() => svc.recordImpairment(cid, E.id, { ...base, testDate: '2026-10-31', effectiveMonth: '2026-11-01', recoverableAmount: 6000 }, actor, true));
  await check('FI-16 test month depreciation not posted for an asset that has started depreciating: refused', !!early, early || '');
  const lst = await svc.listImpairments(cid);
  await check('FI-11 impairment listed with basis and loss', lst.length === 1 && lst[0].loss === 3000 && lst[0].basis.length > 0);
  const ro = await rejects(() => withTenantTransaction(cid, async (tx) => { await tx.query(`DELETE FROM fixed_asset_impairments`); }));
  await check('FI-12 impairment log cannot be deleted by the application role', !!ro, ro || '');
  const again = await rejects(() => im(A.id, { testDate: '2026-10-31', effectiveMonth: '2026-11-01', recoverableAmount: 1 }));
  await check('FI-13 a fully depreciated asset is not impaired again', !!again, again || '');
  const bb = await svc.recordImpairment(cid, B.id, { ...base, testDate: '2026-09-30', effectiveMonth: '2026-10-01', recoverableAmount: 600, remainingLifeMonths: 3, salvageValue: 0 }, actor, true).catch((e: any) => ({ err: String(e.message) }));
  await check('FI-14 second impairment on B after its revised schedule: carrying 3000, recoverable 600, loss 2400', (bb as any).loss === 2400 && (bb as any).carryingBefore === 3000, JSON.stringify(bb));
  await svc.postRun(cid, '2026-10-31', actor, true);
  const d = await svc.disposeAsset(cid, B.id, { disposalDate: '2026-10-15', disposalType: 'scrap', proceeds: 0, gainLossAccountId: acc.imp }, actor, true).catch((e: any) => ({ err: String(e.message) }));
  await check('FI-15 scrap after impairment: carrying = 12000 - (9000 + 200 depreciation) - 2400 impairment = 400, loss 400', (d as any).carryingAmount === 400 && (d as any).gainLoss === -400, JSON.stringify(d));
  process.exit(summary().exitCode);
}
main().finally(async () => { await closeAllExecutors(); }).catch((e) => { console.error(e); process.exit(1); });
