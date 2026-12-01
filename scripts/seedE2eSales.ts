import 'dotenv/config';
import pg from 'pg';
import { blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
import { defaultSupplierService } from '../src/server/purchasing/supplierService.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultGrnService } from '../src/server/purchasing/grnService.js';
import { defaultCashRegisterService } from '../src/server/cash/cashRegisterService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';
import { writeE2eCompany } from './lib/e2eCompany.js';

// Seeds one company for e2e/sales.spec.ts: accounts, settings, period, warehouse, item with 10 in stock at cost 60,
// and a cash register. The customer, delivery, invoice and collection are created through the screens.
async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('[seed:e2e-sales] REFUSED: only with NODE_ENV=test'); process.exit(1); }
  if ((process.env.E2E_SALES_PASSWORD || '').length < 12) { console.error('[seed:e2e-sales] E2E_SALES_PASSWORD (12+ chars) is required'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Sales e2e seed is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: (process.env.E2E_SALES_USER || 'e2e_sales_admin'), passwordHash: await hashPassword(process.env.E2E_SALES_PASSWORD || ''), role: 'platform_admin' as any })).id;
    const companyCode = `E2ES_${sfx}`;
  const companyNameAr = process.env.E2E_COMPANY_NAME || 'شركة e2e مبيعات';
  const cid = (await new CompanyRepository().create({ code: companyCode, nameAr: companyNameAr, createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const bank = await a('1010', 'البنك', 'asset'); const ar = await a('1200', 'العملاء', 'asset'); const inv = await a('1310', 'المخزون', 'asset');
  const clr = await a('2110', 'مشتريات معلقة', 'liability'); const vat = await a('2150', 'ضريبة القيمة المضافة المستحقة', 'liability');
  const rev = await a('4100', 'إيراد المبيعات', 'revenue'); const cogs = await a('5110', 'تكلفة البضاعة المباعة', 'expense');
  const eq = await a('3010', 'رأس المال', 'equity');
  await a('1390', 'مخصص تخفيض المخزون', 'asset');
  await a('5900', 'مصروف إيجار', 'expense');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, purchasesClearingAccountId: clr, vatPayableAccountId: vat, cogsAccountId: cogs }, actor);
  const admin = new pg.Client(buildPgConfig(process.env.MIGRATION_DATABASE_URL || dbUrl, process.env));
  await admin.connect();
  try { await admin.query('UPDATE company_settings SET accounts_receivable_account_id = $2, sales_revenue_account_id = $3 WHERE company_id = $1', [cid, ar, rev]); } finally { await admin.end(); }
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-E2ES`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, actor);
  const sup = await defaultSupplierService.createSupplier(cid, { code: 'SUP-E2ES', nameAr: 'مورد e2e' }, actor);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: 'WH-E2ES', nameAr: 'مستودع المبيعات' }, actor);
  const item = await defaultItemService.createItem(cid, { code: 'ITM-E2ES', nameAr: 'حديد تسليح', uom: 'طن' }, actor);
  await ensureTestCostingProfile(cid, [item.id], actor);
  const grn = await defaultGrnService.createGrn(cid, { supplierId: sup.id, warehouseId: wh.id, lines: [{ itemId: item.id, qty: 10, unitCost: 60 }] }, actor);
  await defaultGrnService.postGrn(cid, grn.id, actor);
  await defaultCashRegisterService.createRegister(cid, { code: 'REG-E2ES', nameAr: 'صندوق التحصيل', glAccountId: bank, openingBalance: 5000, openingOffsetAccountId: eq }, actor);
  writeE2eCompany('sales', { id: cid, code: companyCode, nameAr: companyNameAr });
  console.log('[seed:e2e-sales] SUCCESS: company seeded');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
