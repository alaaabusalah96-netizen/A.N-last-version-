import { check, blocked, summary } from './lib/testkit.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';

async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('REFUSED: NODE_ENV=test only'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) {
    blocked('DATABASE_URL missing or not loopback. Items import proof is BLOCKED.');
    process.exit(summary().exitCode);
  }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `iim_${sfx}`, passwordHash: await hashPassword('Iim-Pass-12345'), role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `IIM_${sfx}`, nameAr: 'استيراد أصناف', createdBy: actor })).id;
  const count = async () => withTenantTransaction(cid, async (tx) => Number((await tx.query<any>('SELECT count(*)::int n FROM inv_items WHERE company_id = $1', [cid])).rows[0].n));

  const res = await defaultItemService.importItems(cid, [
    { code: 'itm-1', nameAr: 'صنف أول', uom: 'قطعة' },
    { code: 'ITM-2', nameAr: 'صنف ثان' },
  ] as any, actor);
  await check('I1: importing 2 valid rows returns imported=2', res.imported === 2, `imported=${res.imported}`);
  const codes = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT code FROM inv_items WHERE company_id = $1 ORDER BY code', [cid])).rows.map((r: any) => r.code));
  await check('I2: codes are stored upper-cased', JSON.stringify(codes) === JSON.stringify(['ITM-1', 'ITM-2']), codes.join(','));
  const audit = await withTenantTransaction(cid, async (tx) => Number((await tx.query<any>("SELECT count(*)::int n FROM audit_logs WHERE company_id = $1 AND action = 'ITEMS_IMPORT'", [cid])).rows[0].n));
  await check('I3: one import audit record was written', audit === 1, `n=${audit}`);

  const before = await count();
  const dup = await defaultItemService.importItems(cid, [{ code: 'D-1', nameAr: 'أ' }, { code: 'd-1', nameAr: 'ب' }] as any, actor).then(() => null, (e) => e);
  await check('I4: a duplicate code inside the file is refused', dup instanceof Error && /مكرر/.test(String(dup.message)), String(dup?.message ?? 'no error'));
  await check('I5: the refused file wrote no rows', (await count()) === before, `total=${await count()}`);

  const conflict = await defaultItemService.importItems(cid, [{ code: 'NEW-1', nameAr: 'جديد' }, { code: 'ITM-2', nameAr: 'مخالف' }] as any, actor).then(() => null, (e) => e);
  await check('I6: an existing code fails the whole file with a conflict', conflict instanceof Error && /موجودة بالفعل/.test(String(conflict.message)), String(conflict?.message ?? 'no error'));
  const newOne = await withTenantTransaction(cid, async (tx) => Number((await tx.query<any>("SELECT count(*)::int n FROM inv_items WHERE company_id = $1 AND code = 'NEW-1'", [cid])).rows[0].n));
  await check('I7: the valid row was rolled back (all-or-nothing)', newOne === 0 && (await count()) === before, `NEW-1=${newOne} total=${await count()}`);

  const tooMany = await defaultItemService.importItems(cid, Array.from({ length: 101 }, (_, i) => ({ code: `M-${i}`, nameAr: 'صف' })) as any, actor).then(() => false, () => true);
  await check('I8: more than 100 rows is refused', tooMany);
  const noName = await defaultItemService.importItems(cid, [{ code: 'NN-1', nameAr: '  ' }] as any, actor).then(() => false, () => true);
  await check('I9: a row with no name is refused', noName);

  // I12-I14: non-text values are a ValidationError with an Arabic message, never "trim is not a function"
  const beforeTypes = await count();
  for (const [label, bad] of [['I12: nameEn as a number', { code: 'TY-1', nameAr: 'س', nameEn: 123 }], ['I13: uom as an array', { code: 'TY-2', nameAr: 'س', uom: ['قطعة'] }], ['I14: nameEn as an object', { code: 'TY-3', nameAr: 'س', nameEn: { a: 1 } }]] as const) {
    const err: any = await defaultItemService.importItems(cid, [bad] as any, actor).then(() => null, (e) => e);
    await check(`${label} is refused with a clear Arabic message`, err instanceof Error && /يجب أن يكون نصاً/.test(String(err.message)) && !/is not a function/.test(String(err.message)), String(err?.message ?? 'no error'));
  }
  await check('I15: the refused typed rows wrote nothing', (await count()) === beforeTypes, `total=${await count()}`);

  const raceRows = [{ code: 'RACE-1', nameAr: 'س' }, { code: 'RACE-2', nameAr: 'ص' }];
  const race = await Promise.allSettled([
    defaultItemService.importItems(cid, raceRows as any, actor),
    defaultItemService.importItems(cid, raceRows as any, actor),
  ]);
  await check('I10: two concurrent imports of one file -> exactly one succeeds', race.filter((r) => r.status === 'fulfilled').length === 1, race.map((r) => r.status).join(','));
  const raceRowsInDb = await withTenantTransaction(cid, async (tx) => Number((await tx.query<any>("SELECT count(*)::int n FROM inv_items WHERE company_id = $1 AND code LIKE 'RACE-%'", [cid])).rows[0].n));
  await check('I11: the losing import left no partial rows', raceRowsInDb === 2, `rows=${raceRowsInDb}`);

  console.log('[verify:items-import] done');
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
