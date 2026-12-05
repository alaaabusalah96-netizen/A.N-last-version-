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
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Fixed assets disposal test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `t_fa3_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `D_${sfx}`, nameAr: 'شركة استبعاد', createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const acc = { asset: await a('1210', 'آلات', 'asset'), accum: await a('1219', 'مجمع', 'asset'), exp: await a('5310', 'مصروف', 'expense'), cash: await a('1010', 'نقدية', 'asset'), gl: await a('4900', 'ربح وخسارة استبعاد', 'revenue'), loss: await a('5900', 'خسائر استبعاد', 'expense') };
  await defaultPeriodService.createPeriod(cid, { code: 'FY-2026', startDate: '2026-01-01', endDate: '2026-12-31' }, actor);
  const C = await svc.createClass(cid, { code: 'MCH', nameAr: 'آلات', assetAccountId: acc.asset, accumDeprAccountId: acc.accum, deprExpenseAccountId: acc.exp }, actor);
  const mk = (no: string, o: any = {}) => svc.createAsset(cid, { assetNo: no, nameAr: no, classId: C.id, acquisitionDate: '2026-01-01', inServiceDate: '2026-01-01', cost: 12000, salvageValue: 0, usefulLifeMonths: 12, method: 'straight_line', startConvention: 'in_service_month', ...o }, actor);
  const A = await mk('A'); const B = await mk('B', { cost: 6000, usefulLifeMonths: 6 }); const Cc = await mk('C', { cost: 1200 });
  for (const pe of ['2026-01-31', '2026-02-28']) await svc.postRun(cid, pe, actor, true);
  const base = { disposalDate: '2026-03-15', disposalType: 'sale', proceeds: 9500, proceedsAccountId: acc.cash, gainLossAccountId: acc.gl };
  const d = (id: string, o: any = {}) => svc.disposeAsset(cid, id, { ...base, ...o }, actor, true);
  await check('FD-1 disposal before the month depreciation is posted is refused with a plain message', !!(await rejects(() => d(A.id))), '');
  await check('FD-2 disposal dated before posted depreciation is refused', !!(await rejects(() => d(A.id, { disposalDate: '2026-01-15' }))), '');
  await svc.postRun(cid, '2026-03-31', actor, true);
  await check('FD-3 disposal type missing refused', !!(await rejects(() => d(A.id, { disposalType: undefined }))));
  await check('FD-4 sale with zero proceeds refused', !!(await rejects(() => d(A.id, { proceeds: 0 }))));
  await check('FD-5 scrap with proceeds refused', !!(await rejects(() => d(A.id, { disposalType: 'scrap' }))));
  await check('FD-6 sale without a proceeds account refused', !!(await rejects(() => d(A.id, { proceedsAccountId: undefined }))));
  await check('FD-7 gain without a gain/loss account refused', !!(await rejects(() => d(A.id, { gainLossAccountId: undefined }))));
  await check('FD-8 gain account of the wrong type (asset) refused', !!(await rejects(() => d(A.id, { gainLossAccountId: acc.cash }))));
  const r = await d(A.id);
  await check('FD-9 sale posted: carrying 9000, proceeds 9500, gain 500', r.carryingAmount === 9000 && r.gainLoss === 500, JSON.stringify(r));
  const jl = await withTenantTransaction(cid, async (tx) => (await tx.query<any>(`SELECT sum(debit)::float8 d, sum(credit)::float8 c, sum(CASE WHEN account_id = $2 THEN debit ELSE 0 END)::float8 acc, sum(CASE WHEN account_id = $3 THEN credit ELSE 0 END)::float8 asset, sum(CASE WHEN account_id = $4 THEN credit ELSE 0 END)::float8 gain FROM journal_lines WHERE entry_id = $1`, [r.journalEntryId, acc.accum, acc.asset, acc.gl])).rows[0]);
  await check('FD-10 journal balanced: debit 3000 accumulated + 9500 cash = credit 12000 asset + 500 gain', jl.d === 12500 && jl.c === 12500 && jl.acc === 3000 && jl.asset === 12000 && jl.gain === 500, JSON.stringify(jl));
  await check('FD-11 asset status is disposed', (await svc.listAssets(cid)).find((x: any) => x.id === A.id)!.status === 'disposed');
  await check('FD-12 disposing the same asset twice refused', !!(await rejects(() => d(A.id))));
  const b = await d(B.id, { disposalType: 'scrap', proceeds: 0, proceedsAccountId: undefined, gainLossAccountId: acc.loss });
  await check('FD-13 scrap: carrying 3000 (6000 less accumulated 3000), loss 3000', b.carryingAmount === 3000 && b.gainLoss === -3000, JSON.stringify(b));
  await check('FD-19 a loss posted to a revenue account is refused (loss only to an expense account)', !!(await rejects(() => d(Cc.id, { proceeds: 500, gainLossAccountId: acc.gl }))));
  await check('FD-20 a gain posted to an expense account is refused (gain only to a revenue/gain account)', !!(await rejects(() => d(Cc.id, { proceeds: 5000, gainLossAccountId: acc.loss }))));
  const c = await d(Cc.id, { proceeds: 900, gainLossAccountId: undefined });
  await check('FD-14 sale exactly at carrying amount needs no gain/loss account', c.gainLoss === 0, JSON.stringify(c));
  const next = await svc.preview(cid, '2026-04-30');
  await check('FD-15 disposed assets are not depreciated in later months', next.lines.length === 0, JSON.stringify(next.lines.map((x: any) => x.assetNo)));
  await check('FD-16 three disposals listed', (await svc.listDisposals(cid)).length === 3);
  const ro = await rejects(() => withTenantTransaction(cid, async (tx) => { await tx.query(`DELETE FROM fixed_asset_disposals`); }));
  await check('FD-17 disposal log cannot be deleted by the application role', !!ro, ro || '');
  const rv = await rejects(() => svc.createReview(cid, A.id, { effectiveMonth: '2026-06-01', remainingLifeMonths: 5, salvageValue: 0, method: 'straight_line', reason: 'x' }, actor));
  await check('FD-18 a disposed asset cannot be reviewed', !!rv, rv || '');
  process.exit(summary().exitCode);
}
main().finally(async () => { await closeAllExecutors(); }).catch((e) => { console.error(e); process.exit(1); });
