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
import { defaultGrnService } from '../src/server/purchasing/grnService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

// HTTP proof for the NRV endpoints: no session is refused, a company_user cannot post, a company_admin can, and a foreign company admin is refused.
async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. NRV HTTP test is BLOCKED.'); process.exit(summary().exitCode); }
  const ex = await getDefaultExecutor();
  if (!ex) { blocked('no executor'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const pass = 'NrvHttpPass123!';
  const ph = await hashPassword(pass);
  const users = new UserRepository();
  const adm = await users.createUser({ username: `nrvh_adm_${sfx}`, passwordHash: ph, role: 'user' as any });
  const emp = await users.createUser({ username: `nrvh_emp_${sfx}`, passwordHash: ph, role: 'user' as any });
  const oth = await users.createUser({ username: `nrvh_oth_${sfx}`, passwordHash: ph, role: 'user' as any });
  const cid = (await new CompanyRepository().create({ code: `NRH_${sfx}`.slice(0, 20), nameAr: 'شركة NRV HTTP', createdBy: adm.id })).id;
  const cid2 = (await new CompanyRepository().create({ code: `NRI_${sfx}`.slice(0, 20), nameAr: 'شركة أخرى', createdBy: oth.id })).id;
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
  const grn = await defaultGrnService.createGrn(cid, { supplierId: sup.id, warehouseId: wh.id, lines: [{ itemId: item.id, qty: 10, unitCost: 60 }] }, adm.id);
  await defaultGrnService.postGrn(cid, grn.id, adm.id);

  let baseUrl = '';
  let server: Server | undefined;
  const prevCors = process.env.CORS_ORIGINS;
  const app = createApp();
  await new Promise<void>((resolve) => { const s = app.listen(0, '127.0.0.1', () => { baseUrl = `http://127.0.0.1:${(s.address() as any).port}`; process.env.CORS_ORIGINS = [prevCors, baseUrl].filter(Boolean).join(','); resolve(); }); server = s; });
  try {
    const body = JSON.stringify({ companyId: cid, warehouseId: wh.id, itemId: item.id, testDate: `${year}-06-30`, estSellingPrice: 50, estSellingCosts: 0, basis: 'آخر سعر بيع', lossAccountId: acc.loss, allowanceAccountId: acc.allow });
    const hdr = (csrf: string) => ({ 'Content-Type': 'application/json', 'x-csrf-token': csrf, Origin: baseUrl });
    const anon = new CookieJarFetch();
    const r1 = await anon.fetch(`${baseUrl}/api/inventory/nrv`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: baseUrl }, body });
    await check(`NH-1 POST /api/inventory/nrv without a session is refused (got ${r1.status})`, r1.status === 401 || r1.status === 403);
    const jEmp = new CookieJarFetch(); const { csrfToken: cEmp } = await loginAs(jEmp, baseUrl, emp.username, pass);
    const r2 = await jEmp.fetch(`${baseUrl}/api/inventory/nrv`, { method: 'POST', headers: hdr(cEmp), body });
    await check(`NH-2 company_user POST /api/inventory/nrv returns 403 (got ${r2.status})`, r2.status === 403);
    const cnt = await ex.query<any>(`SELECT count(*)::int n FROM inventory_nrv_writedowns WHERE company_id = $1`, [cid]).catch(() => ({ rows: [{ n: -1 }] }));
    const r3 = await jEmp.fetch(`${baseUrl}/api/inventory/nrv/review?companyId=${cid}`);
    await check(`NH-3 company_user GET /api/inventory/nrv/review is allowed (got ${r3.status})`, r3.status === 200);
    const jOth = new CookieJarFetch(); const { csrfToken: cOth } = await loginAs(jOth, baseUrl, oth.username, pass);
    const r4 = await jOth.fetch(`${baseUrl}/api/inventory/nrv`, { method: 'POST', headers: hdr(cOth), body });
    await check(`NH-4 an admin of another company POST on this company is refused (got ${r4.status})`, r4.status === 403 || r4.status === 404);
    const jAdm = new CookieJarFetch(); const { csrfToken: cAdm } = await loginAs(jAdm, baseUrl, adm.username, pass);
    const r5 = await jAdm.fetch(`${baseUrl}/api/inventory/nrv`, { method: 'POST', headers: hdr(cAdm), body });
    const j5: any = await r5.json().catch(() => ({}));
    await check(`NH-5 company_admin POST /api/inventory/nrv returns 201 with a write-down of 100 (got ${r5.status})`, r5.status === 201 && j5.result?.kind === 'writedown' && j5.result?.amount === 100, JSON.stringify(j5).slice(0, 160));
    const r6 = await jAdm.fetch(`${baseUrl}/api/inventory/nrv?companyId=${cid}`);
    const j6: any = await r6.json().catch(() => ({}));
    await check('NH-6 the log shows exactly one entry, so the refused calls wrote nothing', r6.status === 200 && Array.isArray(j6.entries) && j6.entries.length === 1, `entries=${j6.entries?.length} rowsBefore=${cnt.rows[0].n}`);
  } finally {
    server?.close();
    if (prevCors === undefined) delete process.env.CORS_ORIGINS; else process.env.CORS_ORIGINS = prevCors;
  }
  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
main().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
