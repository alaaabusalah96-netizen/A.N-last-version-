import { check, blocked, summary } from './lib/testkit.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultFixedAssetService as svc } from '../src/server/assets/fixedAssetService.js';
import { defaultStandardsService } from '../src/server/standards/standardsService.js';
import { fullSchedule } from '../src/server/assets/depreciation.js';

async function rejects(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e: any) { return String(e?.message || e); }
}
const me = (d: string) => { const [y, m] = d.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Fixed assets test is BLOCKED.'); process.exit(summary().exitCode); }
  const ex = await getDefaultExecutor();
  if (!ex) { blocked('no executor'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const users = new UserRepository();
  const actor = (await users.createUser({ username: `t_fa_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const mkCompany = async (tag: string) => {
    const cid = (await new CompanyRepository().create({ code: `${tag}_${sfx}`, nameAr: `شركة ${tag}`, createdBy: actor })).id;
    const a = (c: string, n: string, t: any, p = true) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: p }, actor).then((x) => x.id);
    const acc = { asset: await a('1210', 'آلات', 'asset'), accum: await a('1219', 'مجمع إهلاك آلات', 'asset'), exp: await a('5310', 'مصروف إهلاك', 'expense'), rev: await a('4100', 'إيراد', 'revenue'), parent: await a('1200', 'أصول ثابتة', 'asset', false) };
    for (const y of [2026, 2027, 2028]) await defaultPeriodService.createPeriod(cid, { code: `FY-${y}`, startDate: `${y}-01-01`, endDate: `${y}-12-31` }, actor);
    return { cid, ...acc };
  };
  const A = await mkCompany('A'); const B = await mkCompany('B');
  const cls = (c: typeof A, o: any = {}) => svc.createClass(c.cid, { code: 'MCH', nameAr: 'آلات', assetAccountId: c.asset, accumDeprAccountId: c.accum, deprExpenseAccountId: c.exp, ...o }, actor);

  const e1 = await rejects(() => cls(A, { deprExpenseAccountId: A.rev }));
  await check('FA-1 class refused when the expense account is not an expense account', !!e1, e1 || '');
  const e2 = await rejects(() => cls(A, { accumDeprAccountId: A.asset }));
  await check('FA-2 class refused when two of the three accounts are the same', !!e2, e2 || '');
  const e3 = await rejects(() => cls(A, { assetAccountId: A.parent }));
  await check('FA-3 class refused when an account is not postable', !!e3, e3 || '');
  const C = await cls(A);
  await check('FA-4 class created', !!C.id && C.code === 'MCH');
  await check('FA-5 duplicate class code refused', !!(await rejects(() => cls(A))));

  const base = { classId: C.id, acquisitionDate: '2026-01-10', inServiceDate: '2026-03-10', cost: 12000, salvageValue: 0, usefulLifeMonths: 12, method: 'straight_line', startConvention: 'in_service_month' };
  const mk = (no: string, o: any = {}) => svc.createAsset(A.cid, { assetNo: no, nameAr: `أصل ${no}`, ...base, ...o }, actor);
  const bad: Array<[string, any]> = [
    ['FA-6 cost zero refused', { cost: 0 }], ['FA-7 cost with 3 decimals refused', { cost: 100.123 }], ['FA-8 salvage equal to cost refused', { salvageValue: 12000 }],
    ['FA-9 life missing refused (no default life)', { usefulLifeMonths: undefined }], ['FA-10 life 0 refused', { usefulLifeMonths: 0 }], ['FA-11 life 1201 refused', { usefulLifeMonths: 1201 }],
    ['FA-12 start convention missing refused (no silent default)', { startConvention: undefined }], ['FA-13 units_of_production refused as not implemented', { method: 'units_of_production' }],
    ['FA-14 declining balance without a rate refused', { method: 'declining_balance' }], ['FA-14b declining balance without a rate basis refused', { method: 'declining_balance', decliningRate: 0.2 }], ['FA-15 service date before acquisition refused', { inServiceDate: '2025-12-31' }],
    ['FA-16 unknown method refused', { method: 'sum_of_years' }], ['FA-17 impossible date refused', { inServiceDate: '2026-02-30' }],
  ];
  let n = 0;
  for (const [name, o] of bad) { const e = await rejects(() => mk(`BAD${n++}`, o)); await check(name, !!e, e || ''); }
  const e4 = await rejects(() => mk('NOMETH', { method: undefined }));
  await check('FA-18 method absent and no company election: refused', !!e4 && e4.includes('اختيار الشركة لطريقة الإهلاك'), e4 || '');
  await defaultStandardsService.setElection(A.cid, { electionKey: 'ppe.depreciation_method', electionValue: 'straight_line', validFrom: '2026-01-01' }, actor);
  const el = await mk('ELEC', { method: undefined, cost: 600, usefulLifeMonths: 6, inServiceDate: '2026-02-01' });
  await check('FA-19 method taken from the company election when not given', el.method === 'straight_line');

  const a1 = await mk('A1');
  const a2 = await mk('A2', { cost: 1000, salvageValue: 100, usefulLifeMonths: 7, startConvention: 'daily_prorata', inServiceDate: '2026-01-21', acquisitionDate: '2026-01-21' });
  const a3 = await mk('A3', { cost: 5000, salvageValue: 500, usefulLifeMonths: 24, method: 'declining_balance', decliningRate: 0.3, rateBasis: 'nominal_monthly', startConvention: 'following_month', inServiceDate: '2026-03-05' });
  await check('FA-20 three assets created', !!a1.id && !!a2.id && !!a3.id);
  await check('FA-21 duplicate asset number refused', !!(await rejects(() => mk('A1'))));

  const nm = await rejects(() => svc.preview(A.cid, '2026-03-30'));
  await check('FA-22 a date that is not month end refused', !!nm, nm || '');
  const gap = await rejects(() => svc.postRun(A.cid, '2026-03-31', actor, true));
  await check('FA-23 posting March before January and February is refused (no gap)', !!gap && gap.includes('2026-01'), gap || '');
  const pv = await svc.preview(A.cid, '2026-01-31');
  await check('FA-24 preview January: only the prorata asset (11/31 of the month) and it posts nothing', pv.lines.length === 1 && pv.lines[0].assetNo === 'A2' && pv.total === 45.62, JSON.stringify(pv.total));
  const rowsBefore = (await withTenantTransaction(A.cid, async (tx) => (await tx.query<any>(`SELECT count(*)::int n FROM fixed_asset_depr_runs`)).rows[0].n));
  await check('FA-25 preview wrote no run', rowsBefore === 0);

  // post every month from January 2026 to March 2028
  let months: string[] = []; for (let y = 2026, m = 1; y * 12 + m <= 2028 * 12 + 3; m++) { if (m > 12) { m = 1; y++; } months.push(`${y}-${String(m).padStart(2, '0')}-01`); }
  months = months.map(me);
  const runs: any[] = [];
  for (const pe of months.slice(0, -1)) runs.push(await svc.postRun(A.cid, pe, actor, true));
  // the last month is posted by two requests at the same moment (PostgreSQL docs, read committed: the advisory lock must make one of them lose)
  const lastPe = months[months.length - 1];
  const race = await Promise.allSettled([svc.postRun(A.cid, lastPe, actor, true), svc.postRun(A.cid, lastPe, actor, true)]);
  const won = race.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<any>[];
  const lost = race.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
  runs.push(...won.map((w) => w.value));
  const nRuns = await withTenantTransaction(A.cid, async (tx) => (await tx.query<any>(`SELECT (SELECT count(*) FROM fixed_asset_depr_runs WHERE period_end = $1::date)::int r, (SELECT count(*) FROM fixed_asset_depr_lines WHERE period_end = $1::date)::int l, (SELECT count(*) FROM journal_entries WHERE entry_date = $1::date AND memo LIKE 'إهلاك الأصول الثابتة%')::int j`, [lastPe])).rows[0]);
  await check('FA-46 two simultaneous runs for the same month: exactly one wins, one is refused, and one run, one set of lines and one journal exist', won.length === 1 && lost.length === 1 && String(lost[0].reason?.message || lost[0].reason).includes('تم ترحيل إهلاك هذا الشهر') && nRuns.r === 1 && nRuns.j === 1, `won=${won.length} lost=${lost.length} ${String(lost[0]?.reason?.message || '')} ${JSON.stringify(nRuns)}`);
  await check('FA-26 27 monthly runs posted in order', runs.length === 27);
  const dupe = await rejects(() => svc.postRun(A.cid, '2026-03-31', actor, true));
  await check('FA-27 posting the same month twice refused (idempotent)', !!dupe, dupe || '');
  const acc = await withTenantTransaction(A.cid, async (tx) => (await tx.query<any>(
    `SELECT asset_id, max(accumulated_after)::float8 a, sum(amount)::float8 s, count(*)::int n FROM fixed_asset_depr_lines GROUP BY asset_id`)).rows);
  const by = (id: string) => acc.find((r: any) => r.asset_id === id);
  await check('FA-28 A1 ends at exactly 12000 over 12 months', by(a1.id).a === 12000 && by(a1.id).n === 12 && by(a1.id).s === 12000);
  await check('FA-29 A2 (prorata, salvage 100) ends at exactly 900 over 8 months', by(a2.id).a === 900 && by(a2.id).n === 8, JSON.stringify(by(a2.id)));
  await check('FA-30 A3 (declining 30%, forced to the horizon) ends at exactly 4500 over 24 months', by(a3.id).a === 4500 && by(a3.id).n === 24, JSON.stringify(by(a3.id)));
  const sched = fullSchedule({ cost: 5000, salvageValue: 500, usefulLifeMonths: 24, method: 'declining_balance', decliningRate: 0.3, rateBasis: 'nominal_monthly', startConvention: 'following_month', inServiceDate: '2026-03-05' });
  const posted3 = await withTenantTransaction(A.cid, async (tx) => (await tx.query<any>(`SELECT amount::float8 a FROM fixed_asset_depr_lines WHERE asset_id = $1 ORDER BY period_end`, [a3.id])).rows.map((r: any) => r.a));
  await check('FA-31 posted amounts equal the pure schedule month by month', JSON.stringify(sched.map((s) => s.amount)) === JSON.stringify(posted3));
  const st = (await svc.listAssets(A.cid)).filter((a: any) => a.status === 'fully_depreciated').length;
  await check('FA-32 fully depreciated assets are closed (4 of 4 incl. ELEC)', st === 4, String(st));
  const pvp = await svc.preview(A.cid, '2026-03-31');
  await check('FA-40 preview of a posted month shows the posted lines (A1 1000, accumulated 1000), not a new calculation', pvp.alreadyPosted && pvp.lines.some((l: any) => l.assetNo === 'A1' && l.amount === 1000 && l.accumulatedAfter === 1000), JSON.stringify(pvp.lines.map((l: any) => [l.assetNo, l.amount, l.accumulatedAfter])));
  const nd = await rejects(() => svc.postRun(A.cid, '2028-04-30', actor, true));
  await check('FA-33 a month with nothing due is refused', !!nd, nd || '');

  const gl = await withTenantTransaction(A.cid, async (tx) => (await tx.query<any>(
    `SELECT sum(l.debit)::float8 d, sum(l.credit)::float8 c,
            sum(CASE WHEN l.account_id = $1 THEN l.debit ELSE 0 END)::float8 de, sum(CASE WHEN l.account_id = $2 THEN l.credit ELSE 0 END)::float8 ca
       FROM journal_lines l JOIN journal_entries j ON j.id = l.entry_id WHERE j.id = ANY($3::uuid[]) AND j.status = 'posted'`, [A.exp, A.accum, runs.map((r) => r.journalEntryId)])).rows[0]);
  await check('FA-34 run journals are balanced and post 12000+900+4500+600 = 18000 to expense and to accumulated', gl.d === gl.c && gl.de === 18000 && gl.ca === 18000, JSON.stringify(gl));

  const late = await rejects(() => mk('LATE', { inServiceDate: '2026-02-15', acquisitionDate: '2026-02-15' }));
  await check('FA-35 an asset dated inside an already posted month is refused', !!late, late || '');

  // tenant isolation
  const seenB = await svc.listAssets(B.cid); const seenBc = await svc.listClasses(B.cid);
  await check('FA-36 company B sees none of company A assets, classes or runs', seenB.length === 0 && seenBc.length === 0 && (await svc.listRuns(B.cid)).length === 0);
  const xr = await rejects(() => withTenantTransaction(B.cid, async (tx) => { await tx.query(`INSERT INTO fixed_asset_classes (company_id, code, name_ar, asset_account_id, accum_depr_account_id, depr_expense_account_id) VALUES ($1,'X','x',$2,$3,$4)`, [A.cid, A.asset, A.accum, A.exp]); }));
  await check('FA-37 inserting a row for another company under company B context is refused by RLS', !!xr, xr || '');
  const xc = await rejects(() => svc.createAsset(B.cid, { assetNo: 'X1', nameAr: 'x', ...base, classId: C.id }, actor));
  await check('FA-38 company B cannot use company A class', !!xc, xc || '');

  // IDOR (OWASP): a real asset id of company A, sent under company B context, must behave like a missing object on every id-taking operation
  const stateOf = async () => withTenantTransaction(A.cid, async (tx) => (await tx.query<any>(`SELECT status, cost::float8 c FROM fixed_assets WHERE id = $1`, [a3.id])).rows[0]);
  const stBefore = await stateOf();
  const idorCalls: Array<[string, () => Promise<unknown>]> = [
    ['listReviews', () => svc.listReviews(B.cid, a3.id)],
    ['listHistory', () => svc.listHistory(B.cid, a3.id)],
    ['createReview', () => svc.createReview(B.cid, a3.id, { effectiveMonth: '2026-12-01', remainingLifeMonths: 12, salvageValue: 0, method: 'straight_line', reason: 'IDOR probe' }, actor)],
    ['recordImpairment', () => svc.recordImpairment(B.cid, a3.id, { testDate: '2026-11-30', recoverableAmount: 100, basis: 'IDOR probe', lossAccountId: A.exp, effectiveMonth: '2026-12-01', remainingLifeMonths: 6, salvageValue: 0, method: 'straight_line' }, actor, true)],
    ['disposeAsset', () => svc.disposeAsset(B.cid, a3.id, { disposalDate: '2026-11-30', disposalType: 'scrap', proceeds: 0, gainLossAccountId: A.exp }, actor, true)],
    ['replacePart', () => svc.replacePart(B.cid, a3.id, { replacementDate: '2026-11-30', removedCost: 100, costBasis: 'IDOR probe', gainLossAccountId: A.exp, newPart: { assetNo: 'IDOR-N1', nameAr: 'x', cost: 100, usefulLifeMonths: 12, method: 'straight_line', startConvention: 'in_service_month' } }, actor, true)],
  ];
  const idorOut: string[] = [];
  for (const [nm, fn] of idorCalls) { const r = await rejects(fn); idorOut.push(`${nm}=${r ? 'refused:' + r : 'ALLOWED'}`); }
  const stAfter = await stateOf();
  await check('FA-45 company A asset id under company B context is refused on every id-taking operation (IDOR) and the asset is unchanged', idorOut.every((x) => x.includes('=refused:الأصل غير موجود')) && JSON.stringify(stBefore) === JSON.stringify(stAfter), idorOut.join(' '));

  // rollback: no period defined for 2030, the journal post fails and no run row remains
  const CB = await cls(B);
  await svc.createAsset(B.cid, { assetNo: 'F1', nameAr: 'f', ...base, classId: CB.id, acquisitionDate: '2030-01-01', inServiceDate: '2030-01-15' }, actor);
  const rb = await rejects(() => svc.postRun(B.cid, '2030-01-31', actor, true));
  const left = await withTenantTransaction(B.cid, async (tx) => (await tx.query<any>(`SELECT (SELECT count(*) FROM fixed_asset_depr_runs)::int r, (SELECT count(*) FROM fixed_asset_depr_lines)::int l, (SELECT count(*) FROM journal_entries)::int j`)).rows[0]);
  await check('FA-39 run fails whole when the journal cannot post (no period): no run, no lines, no journal left', !!rb && left.r === 0 && left.l === 0 && left.j === 0, `${rb} ${JSON.stringify(left)}`);

  process.exit(summary().exitCode);
}
main().finally(async () => { await closeAllExecutors(); }).catch((e) => { console.error(e); process.exit(1); });
