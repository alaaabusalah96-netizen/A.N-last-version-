import 'dotenv/config';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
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
import { defaultOrgUnitService } from '../src/server/org/orgUnitService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

// Branches on sales and purchasing documents: the automatic journal entries carry the branch
// (document unit, else warehouse unit, else the originating document's unit).
async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback.'); process.exit(summary().exitCode); }
  const ex = await getDefaultExecutor();
  if (!ex) { blocked('no executor'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const adminId = (await new UserRepository().createUser({ username: `bu_pa_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const year = new Date().toISOString().slice(0, 4);
  const cid = (await new CompanyRepository().create({ code: `BU_${sfx}`.slice(0, 20), nameAr: `شركة فروع مستندات ${sfx}`, createdBy: adminId })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, adminId).then((x) => x.id);
  const acc = { bank: await a('1010', 'البنك', 'asset'), ar: await a('1200', 'العملاء', 'asset'), inv: await a('1310', 'المخزون', 'asset'), clr: await a('2110', 'مشتريات معلقة', 'liability'), vat: await a('2150', 'ضريبة مستحقة', 'liability'), rev: await a('4100', 'إيراد المبيعات', 'revenue'), cogs: await a('5110', 'تكلفة المبيعات', 'expense'), adj: await a('5120', 'تسويات مخزون', 'expense'), eq: await a('3010', 'رأس المال', 'equity') };
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: acc.inv, purchasesClearingAccountId: acc.clr, vatPayableAccountId: acc.vat, cogsAccountId: acc.cogs, inventoryAdjustmentAccountId: acc.adj } as any, adminId);
  const admin = new pg.Client(buildPgConfig(process.env.MIGRATION_DATABASE_URL || dbUrl, process.env));
  await admin.connect();
  try { await admin.query('UPDATE company_settings SET accounts_receivable_account_id = $2, sales_revenue_account_id = $3 WHERE company_id = $1', [cid, acc.ar, acc.rev]); } finally { await admin.end(); }
  await defaultPeriodService.createPeriod(cid, { code: `FY-${year}`, startDate: `${year}-01-01`, endDate: `${year}-12-31` }, adminId);
  const cai = await defaultOrgUnitService.createUnit(cid, { code: 'FR-CAI-01', nameAr: 'فرع القاهرة', unitType: 'branch' } as any, adminId);
  const alx = await defaultOrgUnitService.createUnit(cid, { code: 'FR-ALX-01', nameAr: 'فرع الإسكندرية', unitType: 'branch' } as any, adminId);
  const sup = await defaultSupplierService.createSupplier(cid, { code: 'SUP-1', nameAr: 'مورد' }, adminId);
  const whC = await defaultWarehouseService.createWarehouse(cid, { code: 'WH-C', nameAr: 'مستودع القاهرة', orgUnitId: cai.id }, adminId);
  const whA = await defaultWarehouseService.createWarehouse(cid, { code: 'WH-A', nameAr: 'مستودع الإسكندرية', orgUnitId: alx.id }, adminId);
  const item = await defaultItemService.createItem(cid, { code: 'IT-BU', nameAr: 'صنف', uom: 'pc' }, adminId);
  await ensureTestCostingProfile(cid, [item.id], adminId);
  const cust = await defaultCustomerService.createCustomer(cid, { code: 'CU-1', nameAr: 'عميل' }, adminId);
  const reg = await defaultCashRegisterService.createRegister(cid, { code: 'RG-1', nameAr: 'صندوق', glAccountId: acc.bank, openingBalance: 1000, openingOffsetAccountId: acc.eq }, adminId);

  const unitOfJe = async (table: string, id: string) => (await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT e.org_unit_id AS u FROM ${table} d JOIN journal_entries e ON e.company_id = d.company_id AND e.id = d.journal_entry_id WHERE d.company_id = $1 AND d.id = $2`, [cid, id]))).rows[0]?.u ?? null;
  const glUnit = async (account: string, unit: string | null) => Number((await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(l.debit - l.credit),0)::text AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted' AND e.org_unit_id IS NOT DISTINCT FROM $3::uuid`, [cid, account, unit]))).rows[0].b);
  const glAll = async (account: string) => Number((await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(l.debit - l.credit),0)::text AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted'`, [cid, account]))).rows[0].b);

  // Cairo cycle: everything inherits from the warehouse / the originating document.
  const grnC = await defaultGrnService.createGrn(cid, { supplierId: sup.id, warehouseId: whC.id, lines: [{ itemId: item.id, qty: 10, unitCost: 60 }] }, adminId);
  await defaultGrnService.postGrn(cid, grnC.id, adminId);
  const delC = await defaultSalesDeliveryService.createDelivery(cid, { customerId: cust.id, warehouseId: whC.id, lines: [{ itemId: item.id, qty: 4, unitPrice: 150, unitCost: 60 }] }, adminId);
  const pdC = await defaultSalesDeliveryService.postDelivery(cid, delC.id, adminId);
  const invC = await defaultSalesInvoiceService.createInvoice(cid, { customerId: cust.id, deliveryId: pdC.id, lines: [{ itemId: item.id, deliveryLineId: pdC.lines![0].id, qty: 4, unitPrice: 150, taxRate: 0 }] }, adminId);
  await defaultSalesInvoiceService.postInvoice(cid, invC.id, adminId);
  const colC = await defaultSalesCollectionService.createCollection(cid, { customerId: cust.id, lines: [{ invoiceId: invC.id, amount: 400 }], registerId: reg.id }, adminId);
  await defaultSalesCollectionService.postCollection(cid, colC.id, adminId);
  await check('D1: receipt (warehouse unit), invoice (via delivery warehouse) and collection (via invoice) all post to Cairo', (await unitOfJe('purch_grn', grnC.id)) === cai.id && (await unitOfJe('sales_invoices', invC.id)) === cai.id && (await unitOfJe('sales_collections', colC.id)) === cai.id);

  // Alexandria cycle: explicit unit on the delivery and invoice (warehouse is Alexandria too).
  const grnA = await defaultGrnService.createGrn(cid, { supplierId: sup.id, warehouseId: whA.id, orgUnitId: alx.id, lines: [{ itemId: item.id, qty: 10, unitCost: 70 }] } as any, adminId);
  await defaultGrnService.postGrn(cid, grnA.id, adminId);
  const delA = await defaultSalesDeliveryService.createDelivery(cid, { customerId: cust.id, warehouseId: whA.id, orgUnitId: alx.id, lines: [{ itemId: item.id, qty: 2, unitPrice: 200, unitCost: 70 }] } as any, adminId);
  const pdA = await defaultSalesDeliveryService.postDelivery(cid, delA.id, adminId);
  const invA = await defaultSalesInvoiceService.createInvoice(cid, { customerId: cust.id, deliveryId: pdA.id, orgUnitId: alx.id, lines: [{ itemId: item.id, deliveryLineId: pdA.lines![0].id, qty: 2, unitPrice: 200, taxRate: 0 }] } as any, adminId);
  await defaultSalesInvoiceService.postInvoice(cid, invA.id, adminId);
  await check('D2: explicit Alexandria unit on GRN and invoice posts to Alexandria', (await unitOfJe('purch_grn', grnA.id)) === alx.id && (await unitOfJe('sales_invoices', invA.id)) === alx.id);

  await check('D3: revenue per branch is 600 Cairo / 400 Alexandria (credit negative) and the branches sum to the company total', (await glUnit(acc.rev, cai.id)) === -600 && (await glUnit(acc.rev, alx.id)) === -400 && (await glAll(acc.rev)) === -1000);
  await check('D4: COGS per branch is 240 Cairo / 140 Alexandria', (await glUnit(acc.cogs, cai.id)) === 240 && (await glUnit(acc.cogs, alx.id)) === 140);
  await check('D5: inventory per branch is 360 Cairo / 560 Alexandria and sums to the company total', (await glUnit(acc.inv, cai.id)) === 360 && (await glUnit(acc.inv, alx.id)) === 560 && (await glAll(acc.inv)) === 920);
  let msg = '';
  try { await defaultSalesInvoiceService.createInvoice(cid, { customerId: cust.id, orgUnitId: '00000000-0000-4000-8000-000000000000', lines: [{ itemId: item.id, qty: 1, unitPrice: 10, taxRate: 0 }] } as any, adminId); } catch (e: any) { msg = String(e.message); }
  await check('D6: an unknown branch on an invoice is refused with an Arabic message', /غير موجودة/.test(msg));

  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
main().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
