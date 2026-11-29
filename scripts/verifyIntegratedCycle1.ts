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
import { defaultCustomerService } from '../src/server/sales/customerService.js';
import { defaultSalesDeliveryService } from '../src/server/sales/salesDeliveryService.js';
import { defaultSalesInvoiceService } from '../src/server/sales/salesInvoiceService.js';
import { defaultSalesCollectionService } from '../src/server/sales/salesCollectionService.js';
import { defaultCashRegisterService } from '../src/server/cash/cashRegisterService.js';
import { defaultGroupTransferService as transfers } from '../src/server/inventory/groupTransferService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

// Two companies in one group each run purchase receipt, sales delivery, invoice and a part collection.
// Company A then ships 3 units to company B. After that the books are reconciled against the sub-ledgers.
async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Integrated cycle test is BLOCKED.'); process.exit(summary().exitCode); }
  const ex = await getDefaultExecutor();
  if (!ex) { blocked('no executor'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const users = new UserRepository();
  const adminId = (await users.createUser({ username: `ic_pa_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const PA = { id: adminId, role: 'platform_admin' };
  const year = new Date().toISOString().slice(0, 4);

  const mk = async (tag: string) => {
    const cid = (await new CompanyRepository().create({ code: `IC${tag}_${sfx}`.slice(0, 20), nameAr: `شركة تكامل ${tag}`, createdBy: adminId })).id;
    const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, adminId).then((x) => x.id);
    const acc = {
      bank: await a('1010', 'البنك', 'asset'), ar: await a('1200', 'العملاء', 'asset'), inv: await a('1310', 'المخزون', 'asset'),
      rec: await a('1510', 'ذمم مجموعة مدينة', 'asset'), clr: await a('2110', 'مشتريات معلقة', 'liability'),
      pay: await a('2510', 'ذمم مجموعة دائنة', 'liability'), vat: await a('2150', 'ضريبة مستحقة', 'liability'),
      rev: await a('4100', 'إيراد المبيعات', 'revenue'), cogs: await a('5110', 'تكلفة المبيعات', 'expense'),
      adj: await a('5120', 'تسويات مخزون', 'expense'), eq: await a('3010', 'رأس المال', 'equity'),
    };
    await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: acc.inv, purchasesClearingAccountId: acc.clr, vatPayableAccountId: acc.vat, cogsAccountId: acc.cogs, inventoryAdjustmentAccountId: acc.adj } as any, adminId);
    const admin = new pg.Client(buildPgConfig(process.env.MIGRATION_DATABASE_URL || dbUrl, process.env));
    await admin.connect();
    try { await admin.query('UPDATE company_settings SET accounts_receivable_account_id = $2, sales_revenue_account_id = $3 WHERE company_id = $1', [cid, acc.ar, acc.rev]); } finally { await admin.end(); }
    await defaultPeriodService.createPeriod(cid, { code: `FY-${year}`, startDate: `${year}-01-01`, endDate: `${year}-12-31` }, adminId);
    const sup = await defaultSupplierService.createSupplier(cid, { code: `SUP-${tag}`, nameAr: 'مورد' }, adminId);
    const wh = await defaultWarehouseService.createWarehouse(cid, { code: `WH-${tag}`, nameAr: 'مستودع' }, adminId);
    const item = await defaultItemService.createItem(cid, { code: "IT-IC", nameAr: 'صنف', uom: 'pc' }, adminId);
    await ensureTestCostingProfile(cid, [item.id], adminId);
    const cust = await defaultCustomerService.createCustomer(cid, { code: `CU-${tag}`, nameAr: 'عميل' }, adminId);
    const reg = await defaultCashRegisterService.createRegister(cid, { code: `RG-${tag}`, nameAr: 'صندوق', glAccountId: acc.bank, openingBalance: 1000, openingOffsetAccountId: acc.eq }, adminId);
    await transfers.setAccounts(cid, { receivableAccountId: acc.rec, payableAccountId: acc.pay }, adminId);
    return { cid, acc, sup, wh, item, cust, reg };
  };
  const A = await mk('A'); const B = await mk('B');
  const g = await groups.create(PA, { code: `ICG_${sfx}`, nameAr: 'مجموعة التكامل' });
  await groups.addCompany(PA, g.id, A.cid); await groups.addCompany(PA, g.id, B.cid);

  type Co = typeof A;
  const cycle = async (c: Co, buyCost: number) => {
    const grn = await defaultGrnService.createGrn(c.cid, { supplierId: c.sup.id, warehouseId: c.wh.id, lines: [{ itemId: c.item.id, qty: 10, unitCost: buyCost }] }, adminId);
    await defaultGrnService.postGrn(c.cid, grn.id, adminId);
    const del = await defaultSalesDeliveryService.createDelivery(c.cid, { customerId: c.cust.id, warehouseId: c.wh.id, lines: [{ itemId: c.item.id, qty: 4, unitPrice: 150, unitCost: buyCost }] }, adminId);
    const pd = await defaultSalesDeliveryService.postDelivery(c.cid, del.id, adminId);
    const inv = await defaultSalesInvoiceService.createInvoice(c.cid, { customerId: c.cust.id, deliveryId: pd.id, lines: [{ itemId: c.item.id, deliveryLineId: pd.lines![0].id, qty: 4, unitPrice: 150, taxRate: 0 }] }, adminId);
    await defaultSalesInvoiceService.postInvoice(c.cid, inv.id, adminId);
    const col = await defaultSalesCollectionService.createCollection(c.cid, { customerId: c.cust.id, lines: [{ invoiceId: inv.id, amount: 400 }], registerId: c.reg.id }, adminId);
    await defaultSalesCollectionService.postCollection(c.cid, col.id, adminId);
  };
  await cycle(A, 60); await cycle(B, 70);

  const gl = (c: Co, acct: string) => withTenantTransaction(c.cid, async (tx) => Number((await tx.query<any>(`SELECT COALESCE(sum(debit - credit),0)::text b FROM journal_lines WHERE company_id=$1 AND account_id=$2`, [c.cid, acct])).rows[0].b));
  const layers = (c: Co) => withTenantTransaction(c.cid, async (tx) => Number((await tx.query<any>(`SELECT COALESCE(sum(remaining_qty * unit_cost),0)::text v FROM inv_cost_layers WHERE company_id=$1`, [c.cid])).rows[0].v));
  const tb = (c: Co) => withTenantTransaction(c.cid, async (tx) => (await tx.query<any>(`SELECT COALESCE(sum(debit),0)::float8 d, COALESCE(sum(credit),0)::float8 c FROM journal_lines WHERE company_id=$1`, [c.cid])).rows[0]);

  await check('IC-1 A: inventory GL 360 equals the cost layers (6 units at 60)', (await gl(A, A.acc.inv)) === 360 && (await layers(A)) === 360, `${await gl(A, A.acc.inv)} / ${await layers(A)}`);
  await check('IC-2 B: inventory GL 420 equals the cost layers (6 units at 70)', (await gl(B, B.acc.inv)) === 420 && (await layers(B)) === 420, `${await gl(B, B.acc.inv)} / ${await layers(B)}`);
  await check('IC-3 receivables GL is 200 in both companies (600 invoiced, 400 collected)', (await gl(A, A.acc.ar)) === 200 && (await gl(B, B.acc.ar)) === 200);
  await check('IC-4 COGS GL equals units sold at cost (A 240, B 280)', (await gl(A, A.acc.cogs)) === 240 && (await gl(B, B.acc.cogs)) === 280);

  const t = await transfers.ship(A.cid, { toCompanyId: B.cid, fromWarehouseId: A.wh.id, reference: `ICT_${sfx}`, lines: [{ itemId: A.item.id, qty: 3 }] }, adminId);
  await transfers.receive(B.cid, t.id, { warehouseId: B.wh.id }, adminId);
  const aRec = await gl(A, A.acc.rec); const bPay = -(await gl(B, B.acc.pay));
  await check('IC-5 intercompany: A receivable equals B payable (180)', aRec === 180 && bPay === 180, `${aRec} / ${bPay}`);
  await check('IC-6 after the transfer inventory GL still equals the cost layers in both companies', (await gl(A, A.acc.inv)) === (await layers(A)) && (await gl(B, B.acc.inv)) === (await layers(B)), `${await gl(A, A.acc.inv)}/${await layers(A)} ${await gl(B, B.acc.inv)}/${await layers(B)}`);
  const ta = await tb(A); const tbb = await tb(B);
  await check('IC-7 trial balance balances in each company', ta.d === ta.c && tbb.d === tbb.c, JSON.stringify([ta, tbb]));
  const leak = await ex.query<any>(`SELECT count(*)::int n FROM journal_lines WHERE company_id=$1 AND account_id = ANY($2)`, [B.cid, Object.values(A.acc)]);
  await check('IC-8 no journal line of company B points at an account of company A', leak.rows[0].n === 0, String(leak.rows[0].n));
  const reg = await withTenantTransaction(A.cid, async (tx) => Number((await tx.query<any>(`SELECT COALESCE(sum(debit - credit),0)::text b FROM journal_lines WHERE company_id=$1 AND account_id=$2`, [A.cid, A.acc.bank])).rows[0].b));
  await check('IC-9 A cash GL is 1400 (1000 opening + 400 collected)', reg === 1400, String(reg));

  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
main().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
