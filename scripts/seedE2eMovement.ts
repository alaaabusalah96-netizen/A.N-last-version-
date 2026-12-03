import 'dotenv/config';
import { blocked, summary } from './lib/testkit.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultStockDocumentService } from '../src/server/inventory/stockDocumentService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultCashRegisterService } from '../src/server/cash/cashRegisterService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';
import { writeE2eCompany } from './lib/e2eCompany.js';

async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('[seed:e2e-movement] REFUSED: only with NODE_ENV=test'); process.exit(1); }
  if ((process.env.E2E_MV_PASSWORD || '').length < 12) { console.error('[seed:e2e-movement] E2E_MV_PASSWORD (12+ chars) is required'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Estimate history test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: (process.env.E2E_MV_USER || 'e2e_purch_admin'), passwordHash: await hashPassword(process.env.E2E_MV_PASSWORD || ''), role: 'platform_admin' as any })).id;
    const companyCode = `E2EMV_${sfx}`;
  const companyNameAr = process.env.E2E_COMPANY_NAME || 'شركة e2e حركة مخزون';
  const cid = (await new CompanyRepository().create({ code: companyCode, nameAr: companyNameAr, createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const inv = await a('1310', 'المخزون', 'asset'); const bank = await a('1010', 'البنك', 'asset');
  const ap = await a('2120', 'الدائنون', 'liability');
  const clr = await a('2110', 'مشتريات معلقة', 'liability');
  const adj = await a('5100', 'تسويات المخزون', 'expense');
  // Opening stock is an external-source increase: its credit belongs to opening-balance equity.
  // The seed posts a receipt with costSource 'opening_count', so this mapping is mandatory now
  // (the issue/manual-receipt path refuses to guess an account instead of posting to a P&L one).
  const eqOpen = await a('3120', 'أرصدة أول المدة', 'equity');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, inventoryAdjustmentAccountId: adj, purchasesClearingAccountId: clr, accountsPayableAccountId: ap, openingBalanceEquityAccountId: eqOpen }, actor);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-E2E`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, actor);
  const item = await defaultItemService.createItem(cid, { code: 'ITM-E2EMV', nameAr: 'حديد تسليح', uom: 'طن' }, actor);
  await ensureTestCostingProfile(cid, [item.id], actor);
  const cash = await a('1110', 'الصندوق', 'asset');
  const eq = await a('3110', 'رأس المال', 'equity');
  await defaultCashRegisterService.createRegister(cid, { code: 'REG-E2EMV', nameAr: 'صندوق المدفوعات', glAccountId: cash, openingBalance: 5000, openingOffsetAccountId: eq }, actor);
  // One posted stock receipt (60 units) so the movements tab has a stock document (SR-...) to reverse.
  // A GRN does not create a stock document, so it cannot be reversed from that tab.
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: 'WH-E2EMV', nameAr: 'مستودع الحركة' }, actor);
  await defaultStockDocumentService.postDocument(cid, {
    docType: 'receipt', warehouseId: wh.id, reason: 'استلام اختبار العكس', costSource: 'opening_count',
    lines: [{ itemId: item.id, qty: 60, unitCost: 5 }],
  } as any, actor);
  writeE2eCompany('movement', { id: cid, code: companyCode, nameAr: companyNameAr });
  console.log('[seed:e2e-movement] SUCCESS: company seeded');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });

