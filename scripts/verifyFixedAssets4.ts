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
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Fixed assets components test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `t_fa4_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `K_${sfx}`, nameAr: 'شركة مكونات', createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const acc = { bld: await a('1200', 'مبانٍ', 'asset'), bldAcc: await a('1209', 'مجمع مبانٍ', 'asset'), mch: await a('1210', 'آلات', 'asset'), mchAcc: await a('1219', 'مجمع آلات', 'asset'), exp: await a('5310', 'مصروف', 'expense') };
  await defaultPeriodService.createPeriod(cid, { code: 'FY-2026', startDate: '2026-01-01', endDate: '2026-12-31' }, actor);
  const B = await svc.createClass(cid, { code: 'BLD', nameAr: 'مبانٍ', assetAccountId: acc.bld, accumDeprAccountId: acc.bldAcc, deprExpenseAccountId: acc.exp }, actor);
  const M = await svc.createClass(cid, { code: 'MCH', nameAr: 'آلات', assetAccountId: acc.mch, accumDeprAccountId: acc.mchAcc, deprExpenseAccountId: acc.exp }, actor);
  const mk = (no: string, o: any = {}) => svc.createAsset(cid, { assetNo: no, nameAr: no, classId: B.id, acquisitionDate: '2026-01-01', inServiceDate: '2026-01-01', cost: 120000, salvageValue: 0, usefulLifeMonths: 120, method: 'straight_line', startConvention: 'in_service_month', ...o }, actor);
  const P = await mk('BLD-1'); const P2 = await mk('BLD-2');
  const comp = (id: string, o: any = {}) => svc.createComponent(cid, id, { assetNo: 'BLD-1-ELV', nameAr: 'مصعد', cost: 24000, usefulLifeMonths: 60, method: 'straight_line', startConvention: 'in_service_month', ...o }, actor, true);
  await check('FC-1 cost bigger than the parent leaves refused', !!(await rejects(() => comp(P.id, { cost: 120000 }))));
  await check('FC-2 missing life refused with a plain message', !!(await rejects(() => comp(P.id, { usefulLifeMonths: undefined }))));
  await check('FC-3 component of a missing asset refused', !!(await rejects(() => comp('00000000-0000-4000-8000-000000000000'))));
  const r = await comp(P.id);
  await check('FC-4 component split: parent cost 96000, same class so no reclassification journal', r.parentCostAfter === 96000 && r.reclassJournalId === null, JSON.stringify(r));
  const r2 = await comp(P.id, { assetNo: 'BLD-1-MCH', classId: M.id, cost: 6000, usefulLifeMonths: 36 });
  await check('FC-5 component of another class posts a reclassification journal', !!r2.reclassJournalId && r2.parentCostAfter === 90000, JSON.stringify(r2));
  const jl = await withTenantTransaction(cid, async (tx) => (await tx.query<any>(`SELECT sum(CASE WHEN account_id = $1 THEN debit ELSE 0 END)::float8 mch_dr, sum(CASE WHEN account_id = $2 THEN credit ELSE 0 END)::float8 bld_cr, sum(debit)::float8 d, sum(credit)::float8 c FROM journal_lines WHERE entry_id = $3`, [acc.mch, acc.bld, r2.reclassJournalId])).rows[0]);
  await check('FC-6 reclassification journal: debit machinery 6000, credit buildings 6000, balanced', jl.mch_dr === 6000 && jl.bld_cr === 6000 && jl.d === jl.c, JSON.stringify(jl));
  const assets = await svc.listAssets(cid);
  const sum = assets.filter((x: any) => x.id === P.id || x.parentAssetId === P.id).reduce((s: number, x: any) => s + x.cost, 0);
  await check('FC-7 parent cost plus components equals the original cost 120000', Math.round(sum * 100) / 100 === 120000, String(sum));
  await check('FC-8 a component cannot be split again', !!(await rejects(() => comp(assets.find((x: any) => x.assetNo === 'BLD-1-ELV')!.id, { assetNo: 'X1', cost: 1000 }))));
  const pv = await svc.preview(cid, '2026-01-31');
  const ch = (no: string) => pv.lines.find((l: any) => l.assetNo === no)?.amount;
  await check('FC-9 each part is charged on its own life: parent 90000/120=750, lift 24000/60=400, machinery 6000/36=166.67', ch('BLD-1') === 750 && ch('BLD-1-ELV') === 400 && ch('BLD-1-MCH') === 166.67, JSON.stringify(pv.lines.map((l: any) => [l.assetNo, l.amount])));
  await check('FC-10 total of the month equals the sum of the parts (no double charge): 750+400+166.67+1000=2316.67', pv.total === 2316.67, String(pv.total));
  await svc.postRun(cid, '2026-01-31', actor, true);
  const late = await rejects(() => comp(P2.id, { assetNo: 'Y1', cost: 1000 }));
  await check('FC-11 after depreciation started the parent cannot be split (plain message)', !!late && /بدأ إهلاك/.test(late), late || '');
  const dd = await rejects(() => svc.disposeAsset(cid, P.id, { disposalDate: '2026-02-10', disposalType: 'scrap', proceeds: 0 }, actor, true));
  await check('FC-12 parent with live components cannot be disposed before them', !!dd, dd || '');
  const lst = await svc.listComponents(cid);
  await check('FC-13 components listed with carved cost and parent cost before', lst.length >= 2 && lst.some((x: any) => x.carvedCost === 24000 && x.parentCostBefore === 120000), JSON.stringify(lst.map((x: any) => [x.componentAssetNo, x.carvedCost])));
  const ro = await rejects(() => withTenantTransaction(cid, async (tx) => { await tx.query(`DELETE FROM fixed_asset_components`); }));
  await check('FC-14 component log cannot be deleted by the application role', !!ro, ro || '');
  process.exit(summary().exitCode);
}
main().finally(async () => { await closeAllExecutors(); }).catch((e) => { console.error(e); process.exit(1); });
