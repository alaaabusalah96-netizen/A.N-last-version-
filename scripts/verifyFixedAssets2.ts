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
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Fixed assets review test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `t_fa2_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `R_${sfx}`, nameAr: 'شركة مراجعة', createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const acc = { asset: await a('1210', 'آلات', 'asset'), accum: await a('1219', 'مجمع', 'asset'), exp: await a('5310', 'مصروف', 'expense') };
  await defaultPeriodService.createPeriod(cid, { code: 'FY-2026', startDate: '2026-01-01', endDate: '2026-12-31' }, actor);
  await defaultPeriodService.createPeriod(cid, { code: 'FY-2027', startDate: '2027-01-01', endDate: '2027-12-31' }, actor);
  const C = await svc.createClass(cid, { code: 'MCH', nameAr: 'آلات', assetAccountId: acc.asset, accumDeprAccountId: acc.accum, deprExpenseAccountId: acc.exp }, actor);
  const mk = (no: string, o: any = {}) => svc.createAsset(cid, { assetNo: no, nameAr: no, classId: C.id, acquisitionDate: '2026-01-01', inServiceDate: '2026-01-01', cost: 12000, salvageValue: 0, usefulLifeMonths: 12, method: 'straight_line', startConvention: 'in_service_month', ...o }, actor);
  const s1 = await mk('S1'); const d1 = await mk('D1', { method: 'declining_balance', decliningRate: 0.2, rateBasis: 'annual_effective', usefulLifeMonths: 120 });
  const d2 = await mk('D2', { method: 'declining_balance', decliningRate: 0.2, rateBasis: 'nominal_monthly', usefulLifeMonths: 120 });
  const ee = await rejects(() => mk('D3', { method: 'declining_balance', decliningRate: 0.2, usefulLifeMonths: 120 }));
  await check('FR-1 declining balance without a rate basis is refused in plain Arabic', !!ee && !/[A-Za-z_]{6,}/.test(ee), ee || '');
  for (const pe of ['2026-01-31', '2026-02-28', '2026-03-31']) await svc.postRun(cid, pe, actor, true);
  const rows = await svc.listAssets(cid);
  const acm = (id: string) => rows.find((r: any) => r.id === id)!.accumulated;
  const rr = await svc.listAssets(cid);
  const accAfter3 = (id: string) => rr.find((r: any) => r.id === id)!.accumulated;
  await check('FR-2 effective basis charges more than nominal on the same rate (3 months)', accAfter3(d1.id) > accAfter3(d2.id), `${accAfter3(d1.id)} vs ${accAfter3(d2.id)}`);
  await check('FR-3 straight line asset accumulated 3000 after 3 months', acm(s1.id) === 3000);
  const noReason = await rejects(() => svc.createReview(cid, s1.id, { effectiveMonth: '2026-04-01', remainingLifeMonths: 12, salvageValue: 0, method: 'straight_line', reason: '  ' }, actor));
  await check('FR-4 review without a reason refused', !!noReason, noReason || '');
  const past = await rejects(() => svc.createReview(cid, s1.id, { effectiveMonth: '2026-03-01', remainingLifeMonths: 12, salvageValue: 0, method: 'straight_line', reason: 'x' }, actor));
  await check('FR-5 review inside a posted month refused (no retroactive change)', !!past, past || '');
  const notFirst = await rejects(() => svc.createReview(cid, s1.id, { effectiveMonth: '2026-04-15', remainingLifeMonths: 12, salvageValue: 0, method: 'straight_line', reason: 'x' }, actor));
  await check('FR-6 effective month must be the first of a month', !!notFirst, notFirst || '');
  const hiSalv = await rejects(() => svc.createReview(cid, s1.id, { effectiveMonth: '2026-04-01', remainingLifeMonths: 12, salvageValue: 9000, method: 'straight_line', reason: 'x' }, actor));
  await check('FR-7 residual value not below current book value refused', !!hiSalv, hiSalv || '');
  const rv = await svc.createReview(cid, s1.id, { effectiveMonth: '2026-04-01', remainingLifeMonths: 18, salvageValue: 900, method: 'straight_line', reason: 'مراجعة سنوية: العمر أطول من المقدر' }, actor);
  await check('FR-8 review saved with the opening accumulated 3000 and previous values logged', rv.openingAccumulated === 3000 && rv.prevRemainingLifeMonths === 12 && rv.prevMethod === 'straight_line', JSON.stringify(rv));
  const pv = await svc.preview(cid, '2026-04-30');
  const l = pv.lines.find((x: any) => x.assetNo === 'S1');
  await check('FR-9 next month uses the new estimate: (12000-3000-900)/18 = 450', l && l.amount === 450, JSON.stringify(l));
  for (const pe of ['2026-04-30']) await svc.postRun(cid, pe, actor, true);
  const hist = await svc.listReviews(cid, s1.id);
  await check('FR-10 history lists the review and the posted past months were not changed', hist.length === 1 && (await svc.listAssets(cid)).find((x: any) => x.id === s1.id)!.accumulated === 3450);
  const dup = await rejects(() => svc.createReview(cid, s1.id, { effectiveMonth: '2026-05-01', remainingLifeMonths: 10, salvageValue: 0, method: 'straight_line', reason: 'x' }, actor));
  await check('FR-11 second review in a later month is accepted', dup === null);
  for (let m = 5; m <= 14; m++) { const pe = new Date(Date.UTC(2026, m, 0)).toISOString().slice(0, 10); try { await svc.postRun(cid, pe, actor, true); } catch (e) { break; } }
  const fin = (await svc.listAssets(cid)).find((x: any) => x.id === s1.id)!;
  await check('FR-12 asset ends exactly at its latest residual value (0) and closes', fin.accumulated === 12000 && fin.status === 'fully_depreciated', JSON.stringify([fin.accumulated, fin.status]));
  const ro = await rejects(() => withTenantTransaction(cid, async (tx) => { await tx.query(`UPDATE fixed_asset_reviews SET reason = 'z'`); }));
  await check('FR-13 review log cannot be edited by the application role', !!ro, ro || '');
  process.exit(summary().exitCode);
}
main().finally(async () => { await closeAllExecutors(); }).catch((e) => { console.error(e); process.exit(1); });
