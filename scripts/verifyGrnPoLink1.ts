import { check, blocked, summary } from './lib/testkit.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultSupplierService } from '../src/server/purchasing/supplierService.js';
import { defaultPurchaseOrderService } from '../src/server/purchasing/purchaseOrderService.js';
import { defaultGrnService } from '../src/server/purchasing/grnService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

// Row 26: a goods receipt created against a purchase order must keep the order on every read (list, get, after posting).
async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. GRN to PO link test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `t_grn_po_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `GP_${sfx}`, nameAr: 'شركة ربط الاستلام بأمر الشراء', createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const inv = await a('1310', 'المخزون', 'asset'); const clr = await a('2110', 'بضاعة مستلمة غير مفوترة', 'liability'); const ap = await a('2120', 'الدائنون', 'liability');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, purchasesClearingAccountId: clr, accountsPayableAccountId: ap }, actor);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-GP`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, actor);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: 'WH-GP', nameAr: 'مستودع' }, actor);
  const item = await defaultItemService.createItem(cid, { code: 'ITM-GP', nameAr: 'صنف', uom: 'قطعة' }, actor);
  await ensureTestCostingProfile(cid, [item.id], actor);
  const sup = await defaultSupplierService.createSupplier(cid, { code: 'SUP-GP', nameAr: 'مورد' }, actor);
  const po = await defaultPurchaseOrderService.createPurchaseOrder(cid, { supplierId: sup.id, lines: [{ itemId: item.id, qty: 10, unitCost: 100 }] }, actor);
  await defaultPurchaseOrderService.approvePurchaseOrder(cid, po.id, actor);
  const poFull: any = await defaultPurchaseOrderService.getPurchaseOrder(cid, po.id);
  const poLineId = poFull.lines[0].id;
  const grn: any = await defaultGrnService.createGrn(cid, { supplierId: sup.id, warehouseId: wh.id, poId: po.id, lines: [{ itemId: item.id, qty: 10, unitCost: 100, poLineId }] } as any, actor);
  await check('GP-1 createGrn returns the purchase order id', grn.poId === po.id, JSON.stringify(grn.poId));
  const g1: any = await defaultGrnService.getGrn(cid, grn.id);
  await check('GP-2 getGrn keeps the purchase order id', g1.poId === po.id, JSON.stringify(g1.poId));
  const posted: any = await defaultGrnService.postGrn(cid, grn.id, actor);
  await check('GP-3 postGrn result keeps the purchase order id', posted.poId === po.id, JSON.stringify(posted.poId));
  const list: any[] = await defaultGrnService.listGrns(cid);
  await check('GP-4 listGrns keeps the purchase order id', list.find((x) => x.id === grn.id)?.poId === po.id, JSON.stringify(list.map((x) => x.poId)));
  const raw = await withTenantTransaction(cid, async (tx) => (await tx.query<any>(`SELECT po_id FROM purch_grn WHERE id = $1`, [grn.id])).rows[0]);
  await check('GP-5 the column purch_grn.po_id is stored', raw.po_id === po.id);
  const plain: any = await defaultGrnService.createGrn(cid, { supplierId: sup.id, warehouseId: wh.id, lines: [{ itemId: item.id, qty: 1, unitCost: 100 }] } as any, actor);
  await check('GP-6 a receipt without an order has poId null', plain.poId == null);
  // A108: a clearing account of expense type must be refused when posting (goods received not invoiced is a liability).
  const exp = await a('5210', 'مصروف', 'expense');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, purchasesClearingAccountId: exp, accountsPayableAccountId: ap }, actor);
  let refused = false; let msg = '';
  try { await defaultGrnService.postGrn(cid, plain.id, actor); } catch (e: any) { refused = true; msg = String(e?.message || e); }
  await check('GP-7 posting with an expense account as the received-not-invoiced account is refused', refused, msg);
  const stillDraft: any = await defaultGrnService.getGrn(cid, plain.id);
  await check('GP-8 the refused receipt stays draft', stillDraft.status === 'draft', stillDraft.status);
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
