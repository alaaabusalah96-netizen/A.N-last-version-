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
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Part replacement test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `t_fa6_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `R_${sfx}`, nameAr: 'شركة استبدال أجزاء', createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const acc = { ast: await a('1210', 'آلات', 'asset'), accum: await a('1219', 'مجمع آلات', 'asset'), exp: await a('5310', 'مصروف إهلاك', 'expense'),
    loss: await a('5410', 'خسارة استبدال أجزاء', 'expense'), gain: await a('4410', 'ربح استبدال أجزاء', 'revenue'), cash: await a('1010', 'خزينة', 'asset') };
  await defaultPeriodService.createPeriod(cid, { code: 'FY-2026', startDate: '2026-01-01', endDate: '2026-12-31' }, actor);
  const C = await svc.createClass(cid, { code: 'MCH', nameAr: 'آلات', assetAccountId: acc.ast, accumDeprAccountId: acc.accum, deprExpenseAccountId: acc.exp }, actor);
  const mk = (no: string, o: any = {}) => svc.createAsset(cid, { assetNo: no, nameAr: no, classId: C.id, acquisitionDate: '2026-01-01', inServiceDate: '2026-01-01', cost: 120000, salvageValue: 0, usefulLifeMonths: 120, method: 'straight_line', startConvention: 'in_service_month', ...o }, actor);
  const P = await mk('PUMP-1'); const O = await mk('OTHER-1', { cost: 60000, usefulLifeMonths: 60 });
  const REV = await mk('REV-1', { cost: 12000, usefulLifeMonths: 24 });
  await svc.postRun(cid, '2026-01-31', actor, true);
  await svc.postRun(cid, '2026-02-28', actor, true);
  const get = async (id: string) => (await svc.listAssets(cid)).find((x: any) => x.id === id);
  const before = await get(P.id);
  await check('RP-0 before: PUMP-1 cost 120000, two months charged 1000 each = accumulated 2000', before.cost === 120000 && before.accumulated === 2000, JSON.stringify([before.cost, before.accumulated]));
  const part = (o: any = {}) => ({ replacementDate: '2026-03-10', removedCost: 24000, costBasis: 'فاتورة الشراء الأصلية رقم 77', gainLossAccountId: acc.loss, newPart: { assetNo: 'PUMP-1-N1', nameAr: 'محرك جديد', cost: 30000, usefulLifeMonths: 60, method: 'straight_line', startConvention: 'in_service_month' }, ...o });
  await check('RP-1 a date inside an already depreciated month is refused', !!(await rejects(() => svc.replacePart(cid, P.id, part({ replacementDate: '2026-02-15' }), actor, true))));
  await check('RP-2 a removed cost equal to the whole asset is refused (use disposal)', !!(await rejects(() => svc.replacePart(cid, P.id, part({ removedCost: 120000 }), actor, true))));
  await check('RP-3 a missing cost basis is refused', !!(await rejects(() => svc.replacePart(cid, P.id, part({ costBasis: '  ' }), actor, true))));
  await check('RP-4 a loss without a loss account is refused', !!(await rejects(() => svc.replacePart(cid, P.id, part({ gainLossAccountId: undefined }), actor, true))));
  const r = await svc.replacePart(cid, P.id, part(), actor, true);
  await check('RP-5 proportional share: 2000 x 24000 / 120000 = 400, carrying 23600 is the loss, parent cost 96000', r.accumulatedRemoved === 400 && r.carryingRemoved === 23600 && r.gainLoss === -23600 && r.parentCostAfter === 96000 && r.allocation === 'proportional', JSON.stringify(r));
  const lines = (await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT a.code, sum(l.debit)::float8 d, sum(l.credit)::float8 c FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.entry_id = $1 GROUP BY a.code ORDER BY a.code`, [r.journalEntryId]))).rows;
  const g = (c: string) => lines.find((x: any) => x.code === c);
  await check('RP-6 journal: debit accumulated 400, debit loss 23600, credit asset 24000, balanced', g('1219')?.d === 400 && g('5410')?.d === 23600 && g('1210')?.c === 24000 && lines.reduce((s: number, x: any) => s + x.d - x.c, 0) === 0, JSON.stringify(lines));
  const after = await get(P.id);
  await check('RP-7 right after: PUMP-1 cost 96000 and accumulated 1600', after.cost === 96000 && after.accumulated === 1600, JSON.stringify([after.cost, after.accumulated]));
  const np = await get(r.newPartAssetId);
  await check('RP-8 the new part is its own asset (cost 30000) linked to the asset', np.cost === 30000 && np.parentAssetId === P.id && np.assetNo === 'PUMP-1-N1');
  const pv = await svc.preview(cid, '2026-03-31');
  const ch = (no: string) => pv.lines.find((l: any) => l.assetNo === no)?.amount;
  await check('RP-9 March: PUMP-1 96000/120 = 800, new part 30000/60 = 500, OTHER-1 60000/60 = 1000, REV-1 12000/24 = 500', ch('PUMP-1') === 800 && ch('PUMP-1-N1') === 500 && ch('OTHER-1') === 1000 && ch('REV-1') === 500, JSON.stringify(pv.lines.map((l: any) => [l.assetNo, l.amount])));
  await svc.postRun(cid, '2026-03-31', actor, true);
  const posted = await get(P.id);
  await check('RP-10 after March is posted the accumulated is 1600 + 800 = 2400 (the removal is not subtracted twice)', posted.accumulated === 2400, String(posted.accumulated));
  await check('RP-11 an asset with no replacement is untouched: OTHER-1 cost 60000, accumulated 3 x 1000', (await get(O.id)).cost === 60000 && (await get(O.id)).accumulated === 3000);
  // gain case with a sale of the old part and a manual share of the accumulated depreciation
  const r2 = await svc.replacePart(cid, O.id, { replacementDate: '2026-04-12', removedCost: 12000, accumulatedRemoved: 1000, costBasis: 'تقدير الإدارة من عرض سعر المورد', proceeds: 15000, proceedsAccountId: acc.cash, gainLossAccountId: acc.gain,
    newPart: { assetNo: 'OTHER-1-N1', nameAr: 'جزء جديد', cost: 14000, usefulLifeMonths: 48, method: 'straight_line', startConvention: 'in_service_month' } }, actor, true);
  await check('RP-12 sale of the old part: carrying 11000 (manual share 1000), proceeds 15000, gain 4000', r2.carryingRemoved === 11000 && r2.gainLoss === 4000 && r2.allocation === 'manual', JSON.stringify(r2));
  const lines2 = (await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT sum(debit)::float8 d, sum(credit)::float8 c FROM journal_lines WHERE entry_id = $1`, [r2.journalEntryId]))).rows[0];
  await check('RP-13 gain journal balanced (debit 1000 + 15000 = credit 12000 + 4000)', lines2.d === 16000 && lines2.c === 16000, JSON.stringify(lines2));
  await check('RP-14 a manual share above the asset accumulated depreciation is refused', !!(await rejects(() => svc.replacePart(cid, P.id, part({ replacementDate: '2026-04-05', accumulatedRemoved: 5000, newPart: { assetNo: 'PUMP-1-N2', nameAr: 'x', cost: 1000, usefulLifeMonths: 12, method: 'straight_line', startConvention: 'in_service_month' } }), actor, true))));
  await svc.createReview(cid, REV.id, { effectiveMonth: '2026-04-01', remainingLifeMonths: 6, salvageValue: 0, method: 'straight_line', reason: 'مراجعة العمر' }, actor);
  const rv = await rejects(() => svc.replacePart(cid, REV.id, part({ replacementDate: '2026-04-20', removedCost: 1000, newPart: { assetNo: 'REV-1-N1', nameAr: 'x', cost: 1000, usefulLifeMonths: 12, method: 'straight_line', startConvention: 'in_service_month' } }), actor, true));
  await check('RP-15 an asset with a recorded review is refused with a reason (not supported yet)', !!rv && /مراجعة/.test(rv), rv || '');
  const comp = await rejects(() => svc.replacePart(cid, r.newPartAssetId, part({ replacementDate: '2026-04-20', removedCost: 1000 }), actor, true));
  await check('RP-16 a component cannot have a part replaced', !!comp && /مكوّن/.test(comp), comp || '');
  const tb = (await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT sum(l.debit)::float8 d, sum(l.credit)::float8 c FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE e.company_id = $1 AND e.status = 'posted'`, [cid]))).rows[0];
  await check('RP-17 the trial balance of the company is balanced after depreciation runs and replacements', tb.d === tb.c && tb.d > 0, JSON.stringify(tb));
  const list = await svc.listPartReplacements(cid);
  await check('RP-18 replacements are listed with cost removed, share, loss or gain and the new part number', list.length === 2 && list.some((x: any) => x.costRemoved === 24000 && x.newPartAssetNo === 'PUMP-1-N1'), JSON.stringify(list.map((x: any) => [x.assetNo, x.costRemoved])));
  const ro = await rejects(() => withTenantTransaction(cid, async (tx) => { await tx.query(`DELETE FROM fixed_asset_part_replacements`); }));
  await check('RP-19 the replacement log cannot be deleted by the application role', !!ro, ro || '');
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
