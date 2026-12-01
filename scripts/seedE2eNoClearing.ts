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
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultCashRegisterService } from '../src/server/cash/cashRegisterService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';
import { writeE2eCompany } from './lib/e2eCompany.js';

async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('[seed:e2e-no-clearing] REFUSED: only with NODE_ENV=test'); process.exit(1); }
  if ((process.env.E2E_NC_PASSWORD || '').length < 12) { console.error('[seed:e2e-no-clearing] E2E_NC_PASSWORD (12+ chars) is required'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Estimate history test is BLOCKED.'); process.exit(summary().exitCode); }
  const mode = process.env.E2E_NC_MODE === 'payables' ? 'payables' : 'unset';
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: (process.env.E2E_NC_USER || 'e2e_purch_admin'), passwordHash: await hashPassword(process.env.E2E_NC_PASSWORD || ''), role: 'platform_admin' as any })).id;
    const companyCode = `${mode === 'payables' ? 'E2ENCP' : 'E2ENC'}_${sfx}`;
  const companyNameAr = process.env.E2E_COMPANY_NAME || mode === 'payables' ? 'شركة e2e تسوية كدائن' : 'شركة e2e بدون حساب تسوية';
  const cid = (await new CompanyRepository().create({ code: companyCode, nameAr: companyNameAr, createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const inv = await a('1310', 'المخزون', 'asset'); const bank = await a('1010', 'البنك', 'asset');
  const ap = await a('2120', 'الدائنون', 'liability');
  await a('2110', 'مشتريات معلقة', 'liability');
  // Default: deliberately leaves purchasesClearingAccountId unset, so the screens must warn instead of guessing
  // an account. E2E_NC_MODE=payables seeds the other case: a clearing account that is itself a payables account.
  const settings: Record<string, unknown> = { inventoryAccountId: inv, accountsPayableAccountId: ap };
  if (mode === 'payables') settings.purchasesClearingAccountId = ap;
  await defaultCompanySettingsRepository.upsert(cid, settings as any, actor);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-E2E`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, actor);
  await defaultWarehouseService.createWarehouse(cid, { code: 'WH-E2ENC', nameAr: 'مستودع بدون تسوية' }, actor);
  const item = await defaultItemService.createItem(cid, { code: 'ITM-E2ENC', nameAr: 'حديد تسليح', uom: 'طن' }, actor);
  await ensureTestCostingProfile(cid, [item.id], actor);
  const eq = await a('3010', 'رأس المال', 'equity');
  await defaultCashRegisterService.createRegister(cid, { code: 'REG-E2ENC', nameAr: 'صندوق المدفوعات', glAccountId: bank, openingBalance: 5000, openingOffsetAccountId: eq }, actor);
  writeE2eCompany(mode === 'payables' ? 'clearing-payables' : 'no-clearing', { id: cid, code: companyCode, nameAr: companyNameAr });
  console.log('[seed:e2e-no-clearing] SUCCESS: company seeded');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
