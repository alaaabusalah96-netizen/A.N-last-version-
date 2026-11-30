import 'dotenv/config';
import { eligibleStockContraAccounts } from '../src/server/accounting/reservedRoleAccounts.js';
import { check, blocked, summary } from './lib/testkit.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';

console.log('=== VERIFYING AN-ERP: eligible stock counter accounts ===');

async function run() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback.'); process.exit(summary().exitCode); }
  if (!(await getDefaultExecutor())) { blocked('Database executor unavailable.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const user = await new UserRepository().createUser({ username: `t_eca_${sfx}`, passwordHash: 'dummy_hash_jsr', role: 'platform_admin' });
  const cid = (await new CompanyRepository().create({ code: `ECA-${sfx}`.slice(0, 20), nameAr: `شركة عكس قيد مخزون ${sfx}`, createdBy: user.id })).id;
  const acc = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, user.id).then((x) => x.id);

  const inv = await acc('1310', 'المخزون', 'asset'); const clr = await acc('2110', 'بضاعة مستلمة غير مفوترة', 'liability'); const ap = await acc('2120', 'الدائنون', 'liability');
  const cash = await acc('1110', 'الصندوق', 'asset'); const eq = await acc('3110', 'رأس المال', 'equity'); const adj = await acc('5120', 'تسويات المخزون', 'expense'); const exp = await acc('5300', 'مصروفات عامة', 'expense');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, purchasesClearingAccountId: clr, accountsPayableAccountId: ap, inventoryAdjustmentAccountId: adj, openingBalanceEquityAccountId: eq }, user.id);
  const all = await defaultAccountService.listAccounts(cid);
  const ex = await getDefaultExecutor();
  const ok = (await eligibleStockContraAccounts(cid, all, ex)).map((a) => a.code);
  await check('F1: payables account (2120) is not offered', !ok.includes('2120'));
  await check('F2: cash account (1110) is not offered', !ok.includes('1110'));
  await check('F3: clearing, opening equity, adjustments and a plain expense account are offered', ['2110', '3110', '5120', '5300'].every((c) => ok.includes(c)));
  void [cash, exp];
  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
run().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
