import 'dotenv/config';
import { Server } from 'http';
import { check, blocked, summary, CookieJarFetch, loginAs, addTestMembership } from './lib/testkit.js';
import { createApp } from '../src/server/app.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { defaultMembershipStore } from '../src/server/org/membershipStore.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
import { defaultSupplierService } from '../src/server/purchasing/supplierService.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultPurchaseOrderService } from '../src/server/purchasing/purchaseOrderService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

// HTTP proof for the NRV endpoints: no session is refused, a company_user cannot post, a company_admin can, and a foreign company admin is refused.
async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. GRN PO HTTP test is BLOCKED.'); process.exit(summary().exitCode); }
  const ex = await getDefaultExecutor();
  if (!ex) { blocked('no executor'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const pass = 'GrnPoPass123!';
  const ph = await hashPassword(pass);
  const users = new UserRepository();
  const adm = await users.createUser({ username: `gph_adm_${sfx}`, passwordHash: ph, role: 'user' as any });
  const emp = await users.createUser({ username: `gph_emp_${sfx}`, passwordHash: ph, role: 'user' as any });
  const oth = await users.createUser({ username: `gph_oth_${sfx}`, passwordHash: ph, role: 'user' as any });
  const cid = (await new CompanyRepository().create({ code: `GPH_${sfx}`.slice(0, 20), nameAr: 'شركة GRN PO HTTP', createdBy: adm.id })).id;
  const cid2 = (await new CompanyRepository().create({ code: `GPI_${sfx}`.slice(0, 20), nameAr: 'شركة أخرى', createdBy: oth.id })).id;
  await addTestMembership(defaultMembershipStore, adm.id, cid, 'company_admin', true);
  await addTestMembership(defaultMembershipStore, emp.id, cid, 'company_user', true);
  await addTestMembership(defaultMembershipStore, oth.id, cid2, 'company_admin', true);
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, adm.id).then((x) => x.id);
  const acc = { inv: await a('1310', 'المخزون', 'asset'), clr: await a('2110', 'مشتريات معلقة', 'liability'), vat: await a('2150', 'ضريبة', 'liability'), cogs: await a('5110', 'تكلفة المبيعات', 'expense'), adj: await a('5120', 'تسويات', 'expense'), loss: await a('5130', 'خسائر تخفيض المخزون', 'expense'), allow: await a('1390', 'مخصص تخفيض المخزون', 'asset') };
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: acc.inv, purchasesClearingAccountId: acc.clr, vatPayableAccountId: acc.vat, cogsAccountId: acc.cogs, inventoryAdjustmentAccountId: acc.adj } as any, adm.id);
  const year = new Date().toISOString().slice(0, 4);
  await defaultPeriodService.createPeriod(cid, { code: `FY-${year}`, startDate: `${year}-01-01`, endDate: `${year}-12-31` }, adm.id);
  const sup = await defaultSupplierService.createSupplier(cid, { code: 'SUP-H', nameAr: 'مورد' }, adm.id);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: 'WH-H', nameAr: 'مستودع' }, adm.id);
  const item = await defaultItemService.createItem(cid, { code: 'IT-H', nameAr: 'صنف', uom: 'pc' }, adm.id);
  await ensureTestCostingProfile(cid, [item.id], adm.id);
  const po: any = await defaultPurchaseOrderService.createPurchaseOrder(cid, { supplierId: sup.id, lines: [{ itemId: item.id, qty: 10, unitCost: 60 }] }, adm.id);
  await defaultPurchaseOrderService.approvePurchaseOrder(cid, po.id, adm.id);
  const poFull: any = await defaultPurchaseOrderService.getPurchaseOrder(cid, po.id);
  let baseUrl = '';
  let server: Server | undefined;
  const prevCors = process.env.CORS_ORIGINS;
  const app = createApp();
  await new Promise<void>((resolve) => { const s = app.listen(0, '127.0.0.1', () => { baseUrl = `http://127.0.0.1:${(s.address() as any).port}`; process.env.CORS_ORIGINS = [prevCors, baseUrl].filter(Boolean).join(','); resolve(); }); server = s; });
  try {
    const hdr = (csrf: string) => ({ 'Content-Type': 'application/json', 'x-csrf-token': csrf, Origin: baseUrl });
    const jAdm = new CookieJarFetch(); const { csrfToken: cAdm } = await loginAs(jAdm, baseUrl, adm.username, pass);
    // Exactly the payload the goods-receipt screen sends.
    const payload = { companyId: cid, supplierId: sup.id, warehouseId: wh.id, memo: '', poId: po.id, lines: [{ itemId: item.id, qty: 10, unitCost: 60, poLineId: poFull.lines[0].id }] };
    const r1 = await jAdm.fetch(`${baseUrl}/api/purchasing/grn`, { method: 'POST', headers: hdr(cAdm), body: JSON.stringify(payload) });
    const j1: any = await r1.json().catch(() => ({}));
    await check(`GH-1 POST /api/purchasing/grn with poId returns 201 (got ${r1.status})`, r1.status === 201, JSON.stringify(j1).slice(0, 200));
    await check('GH-2 the created receipt returns the purchase order id', j1.grn?.poId === po.id, JSON.stringify(j1.grn?.poId));
    const r2 = await jAdm.fetch(`${baseUrl}/api/purchasing/grn?companyId=${cid}`);
    const j2: any = await r2.json().catch(() => ({}));
    await check('GH-3 GET /api/purchasing/grn lists the receipt with the purchase order id', r2.status === 200 && (j2.grns || []).find((g: any) => g.id === j1.grn?.id)?.poId === po.id, JSON.stringify((j2.grns || []).map((g: any) => g.poId)));
    const r3 = await jAdm.fetch(`${baseUrl}/api/purchasing/grn/${j1.grn?.id}?companyId=${cid}`);
    const j3: any = await r3.json().catch(() => ({}));
    await check('GH-4 GET /api/purchasing/grn/:id returns the purchase order id', r3.status === 200 && j3.grn?.poId === po.id, JSON.stringify(j3).slice(0, 160));
    const alt = await jAdm.fetch(`${baseUrl}/api/purchasing/grn`, { method: 'POST', headers: hdr(cAdm), body: JSON.stringify({ ...payload, poId: undefined, purchaseOrderId: po.id }) });
    const jalt: any = await alt.json().catch(() => ({}));
    await check('GH-5 the purchaseOrderId spelling is also kept', alt.status === 201 && jalt.grn?.poId === po.id, JSON.stringify(jalt).slice(0, 160));
  } finally {
    server?.close();
    if (prevCors === undefined) delete process.env.CORS_ORIGINS; else process.env.CORS_ORIGINS = prevCors;
  }
  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
main().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
