import 'dotenv/config';
import { blocked, summary } from './lib/testkit.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultFixedAssetService as svc } from '../src/server/assets/fixedAssetService.js';
import { writeE2eCompany } from './lib/e2eCompany.js';

async function rejects(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e: any) { return String(e?.message || e); }
}

async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('[seed:e2e-assets] REFUSED: only with NODE_ENV=test'); process.exit(1); }
  if ((process.env.E2E_ASSETS_PASSWORD || '').length < 12) { console.error('[seed:e2e-assets] E2E_ASSETS_PASSWORD (12+ chars) is required'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback. Estimate history test is BLOCKED.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: (process.env.E2E_ASSETS_USER || 'e2e_assets_admin'), passwordHash: await hashPassword(process.env.E2E_ASSETS_PASSWORD || ''), role: 'platform_admin' as any })).id;
    const companyCode = `E2EA_${sfx}`;
  const companyNameAr = process.env.E2E_COMPANY_NAME || 'شركة e2e أصول';
  const cid = (await new CompanyRepository().create({ code: companyCode, nameAr: companyNameAr, createdBy: actor })).id;
  const a = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, actor).then((x) => x.id);
  const acc = { ast: await a('1210', 'آلات', 'asset'), accum: await a('1219', 'مجمع آلات', 'asset'), exp: await a('5310', 'مصروف إهلاك', 'expense'),
    loss: await a('5410', 'خسارة استبدال أجزاء', 'expense'), imp: await a('5910', 'خسارة اضمحلال', 'expense'), gain: await a('4410', 'ربح استبدال أجزاء', 'revenue'), cash: await a('1010', 'خزينة', 'asset') };
  await defaultPeriodService.createPeriod(cid, { code: 'FY-2026', startDate: '2026-01-01', endDate: '2026-12-31' }, actor);
  const C = await svc.createClass(cid, { code: 'MCH', nameAr: 'آلات', assetAccountId: acc.ast, accumDeprAccountId: acc.accum, deprExpenseAccountId: acc.exp }, actor);
  const mk = (no: string, o: any = {}) => svc.createAsset(cid, { assetNo: no, nameAr: no, classId: C.id, acquisitionDate: '2026-01-01', inServiceDate: '2026-01-01', cost: 120000, salvageValue: 0, usefulLifeMonths: 120, method: 'straight_line', startConvention: 'in_service_month', ...o }, actor);
  await mk('PUMP-1'); await mk('SELL-1', { cost: 60000, usefulLifeMonths: 60 });
  const I = await mk('IMP-1', { cost: 12000, usefulLifeMonths: 12 });
  for (const pe of ['2026-01-31', '2026-02-28', '2026-03-31']) await svc.postRun(cid, pe, actor, true);
  await svc.recordImpairment(cid, I.id, { testDate: '2026-03-31', recoverableAmount: 6000, basis: 'قيمة الاستخدام', lossAccountId: acc.imp, effectiveMonth: '2026-04-01', remainingLifeMonths: 6, salvageValue: 0, method: 'straight_line' }, actor, true);
  writeE2eCompany('assets', { id: cid, code: companyCode, nameAr: companyNameAr });
  console.log('[seed:e2e-assets] SUCCESS: company seeded');
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
