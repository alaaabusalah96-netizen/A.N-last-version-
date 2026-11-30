import 'dotenv/config';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultCompanyGroupService as groups } from '../src/server/org/companyGroupService.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
import { defaultSupplierService } from '../src/server/purchasing/supplierService.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultGrnService } from '../src/server/purchasing/grnService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';
import { defaultNrvService as nrv } from '../src/server/inventory/nrvService.js';


// Inventory at the lower of cost and NRV (IAS 2): write-down, capped reversal, books stay reconciled.
async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. NRV test is BLOCKED.'); process.exit(summary().exitCode); }
  const ex = await getDefaultExecutor();
  if (!ex) { blocked('no executor'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const adminId = (await new UserRepository().createUser({ username: `nrv_pa_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const year = new Date().toISOString().slice(0, 4);
  const cid = (await new CompanyRepository().create({ code: `NRV_${sfx}`.slice(0, 20), nameAr: 'شركة NRV', createdBy: adminId })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, adminId).then((x) => x.id);
  const acc = { inv: await a('1310', 'المخزون', 'asset'), clr: await a('2110', 'مشتريات معلقة', 'liability'), vat: await a('2150', 'ضريبة', 'liability'), cogs: await a('5110', 'تكلفة المبيعات', 'expense'), adj: await a('5120', 'تسويات مخزون', 'expense'), loss: await a('5130', 'خسائر تخفيض المخزون', 'expense'), allow: await a('1390', 'مخصص تخفيض المخزون', 'asset'), rev: await a('4100', 'إيراد', 'revenue') };
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: acc.inv, purchasesClearingAccountId: acc.clr, vatPayableAccountId: acc.vat, cogsAccountId: acc.cogs, inventoryAdjustmentAccountId: acc.adj } as any, adminId);
  await defaultPeriodService.createPeriod(cid, { code: `FY-${year}`, startDate: `${year}-01-01`, endDate: `${year}-12-31` }, adminId);
  const sup = await defaultSupplierService.createSupplier(cid, { code: 'SUP-N', nameAr: 'مورد' }, adminId);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: 'WH-N', nameAr: 'مستودع' }, adminId);
  const item = await defaultItemService.createItem(cid, { code: 'IT-N', nameAr: 'صنف', uom: 'pc' }, adminId);
  await ensureTestCostingProfile(cid, [item.id], adminId);
  const grn = await defaultGrnService.createGrn(cid, { supplierId: sup.id, warehouseId: wh.id, lines: [{ itemId: item.id, qty: 10, unitCost: 60 }] }, adminId);
  await defaultGrnService.postGrn(cid, grn.id, adminId);
  const gl = (acct: string) => withTenantTransaction(cid, async (tx) => Number((await tx.query<any>(`SELECT COALESCE(sum(debit - credit),0)::text b FROM journal_lines WHERE company_id=$1 AND account_id=$2`, [cid, acct])).rows[0].b));
  const layers = () => withTenantTransaction(cid, async (tx) => Number((await tx.query<any>(`SELECT COALESCE(sum(remaining_qty * unit_cost),0)::text v FROM inv_cost_layers WHERE company_id=$1`, [cid])).rows[0].v));
  const base = { warehouseId: wh.id, itemId: item.id, testDate: `${year}-06-30`, estSellingCosts: 0, basis: 'آخر سعر بيع', lossAccountId: acc.loss, allowanceAccountId: acc.allow };

  const w = await nrv.assess(cid, { ...base, estSellingPrice: 50 }, adminId, true);
  await check('N-1 price 50 x 10 = NRV 500 below cost 600: write-down of 100', w.kind === 'writedown' && w.amount === 100 && w.nrvTotal === 500, JSON.stringify(w));
  await check('N-2 loss GL 100 debit, allowance GL 100 credit', (await gl(acc.loss)) === 100 && (await gl(acc.allow)) === -100, `${await gl(acc.loss)} / ${await gl(acc.allow)}`);
  await check('N-3 inventory GL still equals the cost layers (600)', (await gl(acc.inv)) === 600 && (await layers()) === 600, `${await gl(acc.inv)} / ${await layers()}`);
  const w2 = await nrv.assess(cid, { ...base, estSellingPrice: 40, testDate: `${year}-07-31` }, adminId, true);
  await check('N-4 a second fall to NRV 400 writes down only the extra 100', w2.kind === 'writedown' && w2.amount === 100, JSON.stringify(w2));
  const r = await nrv.assess(cid, { ...base, estSellingPrice: 200, testDate: `${year}-08-31` }, adminId, true);
  await check('N-5 NRV above cost: reversal is capped at the allowance (200), not the gain to 2000', r.kind === 'reversal' && r.amount === 200, JSON.stringify(r));
  await check('N-6 after the reversal allowance and loss GL are both 0 and carrying cost is 600', (await gl(acc.allow)) === 0 && (await gl(acc.loss)) === 0 && (await gl(acc.inv)) === 600, `${await gl(acc.allow)} / ${await gl(acc.loss)}`);
  let rejected = false; try { await nrv.assess(cid, { ...base, estSellingPrice: 200, testDate: `${year}-09-30` }, adminId, true); } catch { rejected = true; }
  await check('N-7 no adjustment needed (NRV at or above cost, no allowance) is refused', rejected);
  let noBasis = false; try { await nrv.assess(cid, { ...base, basis: '  ', estSellingPrice: 10 }, adminId, true); } catch { noBasis = true; }
  await check('N-8 an assessment without a basis is refused', noBasis);
  let wrongAcc = false; try { await nrv.assess(cid, { ...base, estSellingPrice: 10, lossAccountId: acc.rev }, adminId, true); } catch { wrongAcc = true; }
  await check('N-9 a revenue account as the loss account is refused', wrongAcc);
  const cashAcc = await a('1110', 'الصندوق', 'asset'); const arAcc = await a('1210', 'العملاء', 'asset');
  let cashAllow = false; try { await nrv.assess(cid, { ...base, estSellingPrice: 10, allowanceAccountId: cashAcc }, adminId, true); } catch { cashAllow = true; }
  await check('N-9b a cash account as the allowance account is refused', cashAllow);
  let arAllow = false; try { await nrv.assess(cid, { ...base, estSellingPrice: 10, allowanceAccountId: arAcc }, adminId, true); } catch { arAllow = true; }
  await check('N-9c a receivables account as the allowance account is refused', arAllow);
  let invAllow = false; try { await nrv.assess(cid, { ...base, estSellingPrice: 10, allowanceAccountId: acc.inv }, adminId, true); } catch { invAllow = true; }
  await check('N-9d the inventory account itself as the allowance account is refused', invAllow);
  const inv1400 = await a('1400', 'المخزون', 'asset');
  let invCode = false; try { await nrv.assess(cid, { ...base, estSellingPrice: 10, allowanceAccountId: inv1400 }, adminId, true); } catch { invCode = true; }
  await check('N-9e the standard inventory account 1400 is refused as the allowance even when settings point elsewhere', invCode);
  let edited = false; try { await withTenantTransaction(cid, async (tx) => { await tx.query(`UPDATE inventory_nrv_writedowns SET amount = 1 WHERE company_id = $1`, [cid]); }); } catch { edited = true; }
  await check('N-10 the NRV log cannot be edited', edited);
  const t = await withTenantTransaction(cid, async (tx) => (await tx.query<any>(`SELECT COALESCE(sum(debit),0)::float8 d, COALESCE(sum(credit),0)::float8 c FROM journal_lines WHERE company_id=$1`, [cid])).rows[0]);
  await check('N-11 trial balance balances', t.d === t.c, JSON.stringify(t));

  const { exitCode } = summary();
  await closeAllExecutors();
  process.exit(exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
