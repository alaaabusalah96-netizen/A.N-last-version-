import 'dotenv/config';
import { check, blocked, summary } from './lib/testkit.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultStockService } from '../src/server/inventory/stockService.js';
import { defaultStockDocumentService } from '../src/server/inventory/stockDocumentService.js';
import { defaultInventoryValuationRepository } from '../src/server/inventory/inventoryValuationRepository.js';

console.log('=== VERIFYING AN-ERP: A108 manual receipt counter-account (GRNI default) ===');

async function run() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback.'); process.exit(summary().exitCode); }
  if (!(await getDefaultExecutor())) { blocked('Database executor unavailable.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const user = await new UserRepository().createUser({ username: `t_grn_${sfx}`, passwordHash: 'dummy_hash_jsr', role: 'platform_admin' });
  const cid = (await new CompanyRepository().create({ code: `GRNI-${sfx}`.slice(0, 20), nameAr: `شركة عكس قيد مخزون ${sfx}`, createdBy: user.id })).id;
  const acc = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, user.id).then((x) => x.id);
  const inv = await acc('1130', 'المخزون', 'asset'); const adj = await acc('5120', 'تسويات المخزون', 'expense'); const cash = await acc('1010', 'الصندوق', 'asset'); const clr = await acc('2110', 'مشتريات معلقة', 'liability');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, inventoryAdjustmentAccountId: adj, purchasesClearingAccountId: clr }, user.id);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-GRNI-${sfx}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, user.id);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: `W-${sfx}`.slice(0, 20), nameAr: 'مستودع' }, user.id);
  const profile = await defaultInventoryValuationRepository.createProfile(cid, { name: 'MA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isDefault: true });
  const mk = async (code: string) => { const it = await defaultItemService.createItem(cid, { code: `${code}-${sfx}`.slice(0, 20), nameAr: code, uom: 'قطعة' }, user.id); await defaultInventoryValuationRepository.assignItemProfile(cid, it.id, profile.id, user.id); return it; };
  const item = await mk('SR');
  const qty = async () => Number(((await defaultStockService.listStockBalancesByItem(cid, item.id)).find((b) => b.warehouseId === wh.id))?.qty ?? 0);
  const glBal = async (accountId: string) => { const r = await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(l.debit - l.credit),0)::text AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted'`, [cid, accountId])); return Number(r.rows[0].b); };

  const creditAcct = async (je: string) => { const r = await withTenantTransaction(cid, (tx) => tx.query<any>('SELECT account_id FROM journal_lines WHERE company_id = $1 AND entry_id = $2 AND credit > 0', [cid, je])); return r.rows.map((x: any) => x.account_id); };
  const post = (over: any) => defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام', costSource: 'APPROVED_VALUATION', lines: [{ itemId: item.id, qty: 1, unitCost: 10 }], ...over }, user.id).then((d) => d.lines[0].journalEntryId as string);
  const c1 = await creditAcct(await post({}));
  await check('G1: bought-stock receipt with no choice credits the purchases-clearing (GRNI) account, not adjustments', c1.length === 1 && c1[0] === clr);
  const c2 = await creditAcct(await post({ costSource: 'PHYSICAL_COUNT' }));
  await check('G2: a count-result receipt keeps the adjustments account', c2.length === 1 && c2[0] === adj);
  // G3 rewritten 2026-12-03: it used to assert "an explicit counter-account always wins", which let a
  // receipt credit the adjustments EXPENSE account (defect 5210: phantom profit). A profit-and-loss
  // account is now refused as the contra of an inventory increase.
  const g3 = await post({ expenseAccountId: adj }).then(() => '').catch((e: any) => String(e?.message || e));
  await check('G3: choosing the adjustments expense account (5120) as the counter-account is refused with an Arabic reason', g3.includes('أرباح/خسائر'), g3);
  const c4 = await creditAcct(await post({ expenseAccountId: clr }));
  await check('G4: GRNI can be chosen explicitly (it was refused before)', c4.length === 1 && c4[0] === clr);
  await defaultCompanySettingsRepository.upsert(cid, { purchasesClearingAccountId: null }, user.id);
  // G5 rewritten 2026-12-03: it used to assert a silent fallback onto the adjustments account when no
  // GRNI account was configured - that fallback is exactly the 2100/5210 defect class. It is refused.
  const g5 = await post({}).then(() => '').catch((e: any) => String(e?.message || e));
  await check('G5: with neither GRNI nor opening-balance equity configured the receipt is refused with an Arabic reason naming the missing mapping', g5.includes('بضاعة مستلمة بدون فاتورة') && g5.includes('أرصدة أول المدة'), g5);
  void cash; void glBal; void qty;

  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
run().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
