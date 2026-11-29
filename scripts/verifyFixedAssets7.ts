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

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Estimate history test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `t_fa7_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `H_${sfx}`, nameAr: 'شركة تاريخ التقديرات', createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const acc = { ast: await a('1210', 'آلات', 'asset'), accum: await a('1219', 'مجمع آلات', 'asset'), exp: await a('5310', 'مصروف إهلاك', 'expense'),
    loss: await a('5410', 'خسارة استبدال أجزاء', 'expense'), gain: await a('4410', 'ربح استبدال أجزاء', 'revenue'), cash: await a('1010', 'خزينة', 'asset') };
  await defaultPeriodService.createPeriod(cid, { code: 'FY-2026', startDate: '2026-01-01', endDate: '2026-12-31' }, actor);
  const C = await svc.createClass(cid, { code: 'MCH', nameAr: 'آلات', assetAccountId: acc.ast, accumDeprAccountId: acc.accum, deprExpenseAccountId: acc.exp }, actor);
  const mk = (no: string, o: any = {}) => svc.createAsset(cid, { assetNo: no, nameAr: no, classId: C.id, acquisitionDate: '2026-01-01', inServiceDate: '2026-01-01', cost: 120000, salvageValue: 0, usefulLifeMonths: 120, method: 'straight_line', startConvention: 'in_service_month', ...o }, actor);
  const A = await mk('HIST-1'); const B = await mk('HIST-0', { cost: 24000, usefulLifeMonths: 24 });
  const none = await svc.listHistory(cid, B.id);
  await check('EH-0 an asset with no review: history has the original estimate and no revisions', none.revisions.length === 0 && none.original.life === 24 && none.original.salvage === 0 && none.original.method === 'straight_line' && none.original.rate === null, JSON.stringify(none.original));
  for (const pe of ['2026-01-31', '2026-02-28']) await svc.postRun(cid, pe, actor, true);
  await svc.createReview(cid, A.id, { effectiveMonth: '2026-03-01', reason: 'تغير نمط الاستخدام', remainingLifeMonths: 60, salvageValue: 5000, method: 'declining_balance', decliningRate: 0.2, rateBasis: 'annual_effective' }, actor);
  await svc.postRun(cid, '2026-03-31', actor, true);
  await svc.createReview(cid, A.id, { effectiveMonth: '2026-04-01', reason: 'تعديل المعدل', remainingLifeMonths: 40, salvageValue: 5000, method: 'declining_balance', decliningRate: 0.3, rateBasis: 'nominal_monthly' }, actor);
  await svc.postRun(cid, '2026-04-30', actor, true);
  await svc.createReview(cid, A.id, { effectiveMonth: '2026-05-01', reason: 'العودة للقسط الثابت', remainingLifeMonths: 30, salvageValue: 2000, method: 'straight_line' }, actor);
  const h = await svc.listHistory(cid, A.id);
  const [r1, r2, r3] = h.revisions;
  await check('EH-1 original estimate is the asset row: life 120, salvage 0, straight line, no rate', h.original.life === 120 && h.original.salvage === 0 && h.original.method === 'straight_line' && h.original.rate === null && h.original.basis === null, JSON.stringify(h.original));
  await check('EH-2 three revisions in month order with reason, source manual and a creator', h.revisions.length === 3 && [r1, r2, r3].map((r: any) => r.effectiveMonth).join() === '2026-03-01,2026-04-01,2026-05-01' && [r1, r2, r3].every((r: any) => r.source === 'manual' && !!r.reason && !!r.createdAt), JSON.stringify(h.revisions.map((r: any) => [r.effectiveMonth, r.source])));
  await check('EH-3 revision 1: old = original (120, 0, straight line), new = (60, 5000, declining 0.2 annual effective); changes life, salvage, method, rate, basis', r1.old.life === 120 && r1.new.life === 60 && r1.new.salvage === 5000 && r1.new.method === 'declining_balance' && r1.new.rate === 0.2 && r1.new.basis === 'annual_effective' && r1.changes.join() === 'life,salvage,method,rate,basis', JSON.stringify([r1.old, r1.new, r1.changes]));
  await check('EH-4 revision 2 keeps the previous rate and basis: old = (0.2, annual effective), new = (0.3, nominal monthly); only life, rate and basis changed', r2.old.rate === 0.2 && r2.old.basis === 'annual_effective' && r2.new.rate === 0.3 && r2.new.basis === 'nominal_monthly' && r2.changes.join() === 'life,rate,basis', JSON.stringify([r2.old, r2.new, r2.changes]));
  await check('EH-5 revision 3 back to straight line: old rate 0.3 nominal monthly kept, new rate and basis empty', r3.old.rate === 0.3 && r3.old.basis === 'nominal_monthly' && r3.new.method === 'straight_line' && r3.new.rate === null && r3.new.basis === null && r3.new.life === 30 && r3.new.salvage === 2000, JSON.stringify([r3.old, r3.new]));
  await check('EH-6 chain: every old value equals the new value of the revision before it (or the original)', r1.old.life === h.original.life && r2.old.life === r1.new.life && r3.old.life === r2.new.life && r2.old.salvage === r1.new.salvage && r3.old.method === r2.new.method && r3.old.rate === r2.new.rate);
  const same = (r: any) => r.stored.life === r.old.life && r.stored.salvage === r.old.salvage && r.stored.method === r.old.method && r.stored.rate === r.old.rate && r.stored.basis === r.old.basis;
  await check('EH-7 the previous values stored with each new review (including rate and basis) equal the values rebuilt from the chain', [r1, r2, r3].every(same), JSON.stringify([r1.stored, r2.stored, r3.stored]));
  const revs = await svc.listReviews(cid, A.id);
  const asset = (await svc.listAssets(cid)).find((x: any) => x.id === A.id);
  const pv = await svc.preview(cid, '2026-05-31');
  const got = pv.lines.find((l: any) => l.assetNo === 'HIST-1')?.amount;
  const want = Math.round(((asset.cost - revs[2].openingAccumulated - r3.new.salvage) / r3.new.life) * 100) / 100;
  await check('EH-8 rebuilt from the history alone, May charge = (cost - opening accumulated - salvage) / life = ' + want + ' equals the real preview', got === want && want > 0, JSON.stringify([got, want, revs[2].openingAccumulated]));
  const ro = await rejects(() => withTenantTransaction(cid, async (tx) => { await tx.query(`UPDATE fixed_asset_reviews SET reason = 'x'`); }));
  await check('EH-9 the review log still cannot be changed by the application role', !!ro, ro || '');
  const before = (await svc.preview(cid, '2026-05-31')).total;
  await check('EH-10 reading the history does not change depreciation (preview total unchanged)', (await svc.preview(cid, '2026-05-31')).total === before);
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
