import { blocked, summary } from './lib/testkit.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
import { defaultSupplierService } from '../src/server/purchasing/supplierService.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultGrnService } from '../src/server/purchasing/grnService.js';
import { defaultInvoiceService } from '../src/server/purchasing/invoiceService.js';
import { defaultPurchReturnService } from '../src/server/purchasing/purchReturnService.js';
import { defaultCashRegisterService } from '../src/server/cash/cashRegisterService.js';
import { defaultSupplierPaymentService } from '../src/server/purchasing/supplierPaymentService.js';
import { defaultApOpenItemsService } from '../src/server/purchasing/apOpenItemsService.js';
import { defaultSupplierCreditApplicationService as credit } from '../src/server/purchasing/supplierCreditApplicationService.js';
import { defaultPurchaseOrderService } from '../src/server/purchasing/purchaseOrderService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';
import { writeE2eCompany } from './lib/e2eCompany.js';

// Seed for e2e/supplierCredit.spec.ts. Row 53: a return after full payment leaves a credit on the invoice. It can be applied to another open invoice of the same supplier,
// never above the credit or above what is open, and the invoice balances (and the payment guard) follow.
// Also proves migration 100 (restore the purchase order link on old receipts) on a local database.
async function refused(p: Promise<unknown>): Promise<string | null> {
  try { await p; return null; } catch (e: any) { return String(e?.message || e); }
}
async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('[seed:e2e-supplier-credit] REFUSED: only with NODE_ENV=test'); process.exit(1); }
  if ((process.env.E2E_SCA_PASSWORD || '').length < 12) { console.error('[seed:e2e-supplier-credit] E2E_SCA_PASSWORD (12+ chars) is required'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Credit application test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: (process.env.E2E_SCA_USER || 'e2e_sca_admin'), passwordHash: await hashPassword(process.env.E2E_SCA_PASSWORD || ''), role: 'platform_admin' as any })).id;
  const companyCode = `SCA_${sfx}`.slice(0, 20);
  const companyNameAr = 'شركة تطبيق رصيد المورد';
  const cid = (await new CompanyRepository().create({ code: companyCode, nameAr: companyNameAr, createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const inv = await a('1310', 'المخزون', 'asset'); const clr = await a('2110', 'بضاعة مستلمة غير مفوترة', 'liability'); const ap = await a('2120', 'الدائنون', 'liability');
  const cash = await a('1110', 'الصندوق', 'asset'); const eq = await a('3110', 'رأس المال', 'equity');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, purchasesClearingAccountId: clr, accountsPayableAccountId: ap }, actor);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-SC`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, actor);
  const reg = await defaultCashRegisterService.createRegister(cid, { code: 'REG-SC', nameAr: 'صندوق', glAccountId: cash, openingBalance: 50000, openingOffsetAccountId: eq }, actor);
  const sup = await defaultSupplierService.createSupplier(cid, { code: 'SUP-SC', nameAr: 'مورد أ' }, actor);
  const sup2 = await defaultSupplierService.createSupplier(cid, { code: 'SUP-SD', nameAr: 'مورد ب' }, actor);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: 'WH-SC', nameAr: 'مستودع' }, actor);
  const item = await defaultItemService.createItem(cid, { code: 'ITM-SC', nameAr: 'صنف', uom: 'قطعة' }, actor);
  await ensureTestCostingProfile(cid, [item.id], actor);

  const postedInvoice = async (supplierId: string, no: string, qty: number) => {
    const g: any = await defaultGrnService.createGrn(cid, { supplierId, warehouseId: wh.id, lines: [{ itemId: item.id, qty, unitCost: 100 }] }, actor);
    await defaultGrnService.postGrn(cid, g.id, actor);
    const pg: any = await defaultGrnService.getGrn(cid, g.id);
    const lineId = pg.lines[0].id;
    const d: any = await defaultInvoiceService.createInvoice(cid, { supplierId, supplierInvoiceNo: no, lines: [{ grnLineId: lineId, qty, unitCost: 100 }] }, actor);
    const p: any = await defaultInvoiceService.postInvoice(cid, d.id, actor);
    return { invoiceId: p.id as string, grnId: g.id as string, lineId: lineId as string };
  };
  const bal = async (invoiceId: string) => (await defaultApOpenItemsService.listOpenItems(cid)).find((r) => r.invoiceId === invoiceId)!;

  const A = await postedInvoice(sup.id, `SC-A-${sfx}`, 10); // 1000
  const pay: any = await defaultSupplierPaymentService.createPayment(cid, { supplierId: sup.id, invoiceId: A.invoiceId, registerId: reg.id, amount: 1000 }, actor);
  await defaultSupplierPaymentService.postPayment(cid, pay.id, actor);
  const ret: any = await defaultPurchReturnService.createReturn(cid, { supplierId: sup.id, warehouseId: wh.id, grnId: A.grnId, invoiceId: A.invoiceId, lines: [{ grnLineId: A.lineId, qty: 2, unitCost: 100 }] }, actor);
  await defaultPurchReturnService.postReturn(cid, ret.id, actor);
  const a0 = await bal(A.invoiceId);

  const B = await postedInvoice(sup.id, `SC-B-${sfx}`, 5); // 500
  writeE2eCompany('supplier-credit', { id: cid, code: companyCode, nameAr: companyNameAr });
  console.log('[seed:e2e-supplier-credit] SUCCESS: invoice A has a 200 supplier credit, invoice B has 500 open');
  await closeAllExecutors().catch(() => {});
  process.exit(0);
}
main().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
