import { check, blocked, summary } from './lib/testkit.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { defaultCustomerService } from '../src/server/sales/customerService.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';

async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('REFUSED: NODE_ENV=test only'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) {
    blocked('DATABASE_URL missing or not loopback. Customers import proof is BLOCKED.');
    process.exit(summary().exitCode);
  }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `cim_${sfx}`, passwordHash: await hashPassword('Cim-Pass-12345'), role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `CIM_${sfx}`, nameAr: 'استيراد عملاء', createdBy: actor })).id;
  const count = async () => withTenantTransaction(cid, async (tx) => Number((await tx.query<any>('SELECT count(*)::int n FROM sales_customers WHERE company_id = $1', [cid])).rows[0].n));
  const auditCount = async () => withTenantTransaction(cid, async (tx) => Number((await tx.query<any>("SELECT count(*)::int n FROM audit_logs WHERE company_id = $1 AND action = 'SALES_CUSTOMERS_IMPORT'", [cid])).rows[0].n));

  // 1. happy path: 3 rows imported in one transaction, one audit record
  const rows = [
    { code: 'imp-1', nameAr: 'عميل أول', creditLimit: 1000 },
    { code: 'IMP-2', nameAr: 'عميل ثان', creditLimit: 0 },
    { code: 'IMP-3', nameAr: 'عميل ثالث', creditLimit: 250.5 },
  ];
  const res = await defaultCustomerService.importCustomers(cid, rows as any, actor);
  await check('I1: importing 3 valid rows returns imported=3', res.imported === 3, `imported=${res.imported}`);
  const codes = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT code FROM sales_customers WHERE company_id = $1 ORDER BY code', [cid])).rows.map((r: any) => r.code));
  await check('I2: codes are stored upper-cased', JSON.stringify(codes) === JSON.stringify(['IMP-1', 'IMP-2', 'IMP-3']), codes.join(','));
  await check('I3: exactly one import audit record was written', (await auditCount()) === 1, `n=${await auditCount()}`);

  // 2. duplicate inside the file is refused and nothing is written
  const before = await count();
  const dupInFile = await defaultCustomerService.importCustomers(cid, [
    { code: 'DUP-1', nameAr: 'أ' }, { code: 'dup-1', nameAr: 'ب' },
  ] as any, actor).then(() => null, (e) => e);
  await check('I4: a duplicate code inside the file is refused', dupInFile instanceof Error && /مكرر/.test(String(dupInFile.message)), String(dupInFile?.message ?? 'no error'));
  await check('I5: the refused file wrote no rows', (await count()) === before, `before=${before} after=${await count()}`);

  // 3. a code that already exists in the company is refused, all-or-nothing
  const conflict = await defaultCustomerService.importCustomers(cid, [
    { code: 'NEW-1', nameAr: 'جديد' }, { code: 'IMP-2', nameAr: 'مخالف' },
  ] as any, actor).then(() => null, (e) => e);
  await check('I6: an existing code makes the whole file fail with a conflict', conflict instanceof Error && /موجودة بالفعل/.test(String(conflict.message)), String(conflict?.message ?? 'no error'));
  const newOne = await withTenantTransaction(cid, async (tx) => Number((await tx.query<any>("SELECT count(*)::int n FROM sales_customers WHERE company_id = $1 AND code = 'NEW-1'", [cid])).rows[0].n));
  await check('I7: the valid row from the rejected file was rolled back (all-or-nothing)', newOne === 0 && (await count()) === before, `NEW-1=${newOne} total=${await count()}`);

  // 4. validation limits: >100 rows, empty name, bad credit limit
  const tooMany = await defaultCustomerService.importCustomers(cid, Array.from({ length: 101 }, (_, i) => ({ code: `M-${i}`, nameAr: 'صف' })) as any, actor).then(() => false, () => true);
  await check('I8: more than 100 rows is refused', tooMany);
  const noName = await defaultCustomerService.importCustomers(cid, [{ code: 'NN-1', nameAr: '   ' }] as any, actor).then(() => false, () => true);
  await check('I9: a row with no name is refused', noName);
  const badLimit = await defaultCustomerService.importCustomers(cid, [{ code: 'BL-1', nameAr: 'حد', creditLimit: -5 }] as any, actor).then(() => false, () => true);
  await check('I10: a negative credit limit is refused', badLimit);
  await check('I11: the rejected validation files wrote nothing', (await count()) === before, `total=${await count()}`);

  // 5. two concurrent imports of the same file: exactly one wins, no partial rows
  const raceRows = [{ code: 'RACE-1', nameAr: 'س' }, { code: 'RACE-2', nameAr: 'ص' }, { code: 'RACE-3', nameAr: 'ق' }];
  const race = await Promise.allSettled([
    defaultCustomerService.importCustomers(cid, raceRows as any, actor),
    defaultCustomerService.importCustomers(cid, raceRows as any, actor),
  ]);
  const okCount = race.filter((r) => r.status === 'fulfilled').length;
  await check('I12: two concurrent imports of one file -> exactly one succeeds', okCount === 1, race.map((r) => r.status).join(','));
  const raceRowsInDb = await withTenantTransaction(cid, async (tx) => Number((await tx.query<any>("SELECT count(*)::int n FROM sales_customers WHERE company_id = $1 AND code LIKE 'RACE-%'", [cid])).rows[0].n));
  await check('I13: the losing import left no partial rows behind', raceRowsInDb === 3, `rows=${raceRowsInDb}`);

  console.log('[verify:customers-import] done');
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
