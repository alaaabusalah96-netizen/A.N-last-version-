import fs from 'fs';
import { check, blocked, summary } from './lib/testkit.js';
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

// Row 53: a return after full payment leaves a credit on the invoice. It can be applied to another open invoice of the same supplier,
// never above the credit or above what is open, and the invoice balances (and the payment guard) follow.
// Also proves migration 100 (restore the purchase order link on old receipts) on a local database.
async function refused(p: Promise<unknown>): Promise<string | null> {
  try { await p; return null; } catch (e: any) { return String(e?.message || e); }
}
async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Credit application test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `t_sca_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `SCA_${sfx}`.slice(0, 20), nameAr: 'شركة تطبيق رصيد المورد', createdBy: actor })).id;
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
  await check('SC-1 return after full payment leaves a supplier credit of 200 (signed balance -200)', a0.remainingOpenAmount === 0 && a0.supplierCreditAmount === 200 && a0.signedBalance === -200, JSON.stringify([a0.remainingOpenAmount, a0.supplierCreditAmount, a0.signedBalance]));

  const B = await postedInvoice(sup.id, `SC-B-${sfx}`, 5); // 500
  const C = await postedInvoice(sup2.id, `SC-C-${sfx}`, 1); // 100, other supplier

  const e1 = await refused(credit.apply(cid, { sourceInvoiceId: A.invoiceId, targetInvoiceId: A.invoiceId, amount: 10 }, actor));
  await check('SC-2 applying an invoice to itself is refused', !!e1, String(e1));
  const e2 = await refused(credit.apply(cid, { sourceInvoiceId: A.invoiceId, targetInvoiceId: C.invoiceId, amount: 10 }, actor));
  await check('SC-3 applying to an invoice of another supplier is refused', !!e2, String(e2));
  const e3 = await refused(credit.apply(cid, { sourceInvoiceId: A.invoiceId, targetInvoiceId: B.invoiceId, amount: 200.01 }, actor));
  await check('SC-4 applying more than the credit left is refused', !!e3, String(e3));
  const e4 = await refused(credit.apply(cid, { sourceInvoiceId: B.invoiceId, targetInvoiceId: A.invoiceId, amount: 10 }, actor));
  await check('SC-5 an invoice with nothing to give back cannot be the source', !!e4, String(e4));
  const e5 = await refused(credit.apply(cid, { sourceInvoiceId: A.invoiceId, targetInvoiceId: B.invoiceId, amount: 0 }, actor));
  await check('SC-6 a zero amount is refused', !!e5, String(e5));

  const app: any = await credit.apply(cid, { sourceInvoiceId: A.invoiceId, targetInvoiceId: B.invoiceId, amount: 150 }, actor);
  const a1 = await bal(A.invoiceId); const b1 = await bal(B.invoiceId);
  await check('SC-7 applying 150 leaves 50 credit on the source and 350 open on the target', a1.signedBalance === -50 && a1.supplierCreditAmount === 50 && b1.remainingOpenAmount === 350 && b1.signedBalance === 350, JSON.stringify([a1.signedBalance, b1.remainingOpenAmount]));
  await check('SC-8 both invoices show the net credit applied (-150 on source, +150 on target)', a1.creditAppliedNet === -150 && b1.creditAppliedNet === 150, JSON.stringify([a1.creditAppliedNet, b1.creditAppliedNet]));
  const e6 = await refused(credit.apply(cid, { sourceInvoiceId: A.invoiceId, targetInvoiceId: B.invoiceId, amount: 50.01 }, actor));
  await check('SC-9 a second application cannot exceed the 50 still left', !!e6, String(e6));
  const listed = await credit.list(cid, sup.id);
  await check('SC-10 the application is listed with its amount', listed.length === 1 && listed[0].id === app.id && listed[0].amount === 150);

  const jc = await withTenantTransaction(cid, async (tx) => (await tx.query<any>(`SELECT count(*)::int n FROM journal_entries WHERE company_id = $1 AND memo ILIKE '%تطبيق رصيد%'`, [cid])).rows[0].n);
  await check('SC-11 no journal entry is created (the supplier control account does not change)', jc === 0);

  const e7 = await refused(defaultSupplierPaymentService.createPayment(cid, { supplierId: sup.id, invoiceId: B.invoiceId, registerId: reg.id, amount: 350.01 }, actor).then((p: any) => defaultSupplierPaymentService.postPayment(cid, p.id, actor)));
  await check('SC-12 a payment above the balance left after the application is refused', !!e7, String(e7));
  const p2: any = await defaultSupplierPaymentService.createPayment(cid, { supplierId: sup.id, invoiceId: B.invoiceId, registerId: reg.id, amount: 350 }, actor);
  await defaultSupplierPaymentService.postPayment(cid, p2.id, actor);
  const b2 = await bal(B.invoiceId);
  await check('SC-13 paying the remaining 350 settles the target invoice', b2.remainingOpenAmount === 0 && b2.paymentStatus === 'paid');

  const upd = await refused(withTenantTransaction(cid, async (tx) => { await tx.query(`UPDATE purch_supplier_credit_applications SET amount = 1 WHERE company_id = $1`, [cid]); }));
  await check('SC-14 an application cannot be edited afterwards', !!upd, String(upd));

  // Migration 100: restore the purchase order link on receipts that lost it.
  const po: any = await defaultPurchaseOrderService.createPurchaseOrder(cid, { supplierId: sup.id, lines: [{ itemId: item.id, qty: 3, unitCost: 100 }] }, actor);
  await defaultPurchaseOrderService.approvePurchaseOrder(cid, po.id, actor);
  const poFull: any = await defaultPurchaseOrderService.getPurchaseOrder(cid, po.id);
  const lost: any = await defaultGrnService.createGrn(cid, { supplierId: sup.id, warehouseId: wh.id, poId: po.id, lines: [{ itemId: item.id, qty: 3, unitCost: 100, poLineId: poFull.lines[0].id }] } as any, actor);
  const noLink: any = await defaultGrnService.createGrn(cid, { supplierId: sup.id, warehouseId: wh.id, lines: [{ itemId: item.id, qty: 1, unitCost: 100 }] }, actor);
  await withTenantTransaction(cid, async (tx) => { await tx.query(`UPDATE purch_grn SET po_id = NULL WHERE company_id = $1 AND id = $2`, [cid, lost.id]); });
  const sql = fs.readFileSync('database/migrations/100_backfill_grn_po_link.sql', 'utf8');
  const stmt = sql.slice(sql.lastIndexOf('END $$;') + 'END $$;'.length).trim();
  await withTenantTransaction(cid, async (tx) => { await tx.query(stmt); });
  const after: any = await defaultGrnService.getGrn(cid, lost.id);
  const after2: any = await defaultGrnService.getGrn(cid, noLink.id);
  const logged = await withTenantTransaction(cid, async (tx) => (await tx.query<any>(`SELECT count(*)::int n FROM purch_grn_po_backfill_log WHERE company_id = $1 AND grn_id = $2 AND po_id = $3`, [cid, lost.id, po.id])).rows[0].n);
  await check('SC-15 the backfill restores the purchase order on a receipt whose lines point to one order', after.poId === po.id, JSON.stringify(after.poId));
  await check('SC-16 a receipt with no order link is left alone', after2.poId == null);
  await check('SC-17 the restored receipt is logged so it can be undone', logged === 1);
  await withTenantTransaction(cid, async (tx) => { await tx.query(stmt); });
  const logged2 = await withTenantTransaction(cid, async (tx) => (await tx.query<any>(`SELECT count(*)::int n FROM purch_grn_po_backfill_log WHERE company_id = $1`, [cid])).rows[0].n);
  await check('SC-18 running the backfill again changes nothing', logged2 === 1);

  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
main().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
