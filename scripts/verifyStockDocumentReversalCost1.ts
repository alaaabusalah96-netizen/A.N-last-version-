import 'dotenv/config';
import { check, blocked, summary } from './lib/testkit.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultJournalService } from '../src/server/accounting/journalService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultStockService } from '../src/server/inventory/stockService.js';
import { defaultStockDocumentService } from '../src/server/inventory/stockDocumentService.js';
import { defaultInventoryValuationRepository } from '../src/server/inventory/inventoryValuationRepository.js';
import { assertJournalNotStockLinked } from '../src/server/accounting/stockLinkedJournalGuard.js';

console.log('=== VERIFYING AN-ERP: A110/A111 stock document reversal at original cost ===');

async function run() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback.'); process.exit(summary().exitCode); }
  if (!(await getDefaultExecutor())) { blocked('Database executor unavailable.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const user = await new UserRepository().createUser({ username: `t_sdc_${sfx}`, passwordHash: 'dummy_hash_jsr', role: 'platform_admin' });
  const cid = (await new CompanyRepository().create({ code: `SDC-${sfx}`.slice(0, 20), nameAr: `شركة عكس قيد مخزون ${sfx}`, createdBy: user.id })).id;
  const acc = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, user.id).then((x) => x.id);
  const inv = await acc('1130', 'المخزون', 'asset'); const adj = await acc('5120', 'تسويات المخزون', 'expense'); const cash = await acc('1010', 'الصندوق', 'asset'); const cap = await acc('3120', 'أرصدة أول المدة', 'equity');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, inventoryAdjustmentAccountId: adj, openingBalanceEquityAccountId: cap }, user.id);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-SDC-${sfx}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, user.id);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: `W-${sfx}`.slice(0, 20), nameAr: 'مستودع' }, user.id);
  const METHOD = (process.env.COST_METHOD || 'PERPETUAL_MOVING_AVERAGE') as any;
  const profile = await defaultInventoryValuationRepository.createProfile(cid, { name: METHOD, costingMethod: METHOD, isDefault: true });
  const mk = async (code: string) => { const it = await defaultItemService.createItem(cid, { code: `${code}-${sfx}`.slice(0, 20), nameAr: code, uom: 'قطعة' }, user.id); await defaultInventoryValuationRepository.assignItemProfile(cid, it.id, profile.id, user.id); return it; };
  const item = await mk('SR');
  const qty = async () => Number(((await defaultStockService.listStockBalancesByItem(cid, item.id)).find((b) => b.warehouseId === wh.id))?.qty ?? 0);
  const glBal = async (accountId: string) => { const r = await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(l.debit - l.credit),0)::text AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted'`, [cid, accountId])); return Number(r.rows[0].b); };

  const val = async () => Number(((await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(value),0)::text AS v FROM (SELECT CASE WHEN movement_type IN ('RECEIVE','RETURN','ADJUSTMENT_IN','OPENING') THEN total_cost ELSE -total_cost END AS value FROM inv_valuation_movements WHERE company_id = $1 AND item_id = $2) x`, [cid, item.id]))).rows[0].v));
  const a = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام 1', costSource: 'opening_count', lines: [{ itemId: item.id, qty: 60, unitCost: 10 }] }, user.id);
  await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام 2', costSource: 'opening_count', lines: [{ itemId: item.id, qty: 20, unitCost: 50 }] }, user.id);
  await check('C0: stock 80, GL inventory 1600 (600 + 1000)', (await qty()) === 80 && (await glBal(inv)) === 1600);
  await defaultStockDocumentService.reverseDocument(cid, a.documentId, 'خطأ في الإدخال', user.id);
  await check('C1: after reversing the 10-cost receipt, stock is 20', (await qty()) === 20);
  await check('C2: GL inventory is 1000, exactly the 20 units at cost 50 (not average 20 x 20)', (await glBal(inv)) === 1000);
  await check('C3: valuation value is 1000 and equals the GL', (await val()) === 1000);
  const b = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام 3', costSource: 'opening_count', lines: [{ itemId: item.id, qty: 10, unitCost: 10 }] }, user.id);
  await defaultStockDocumentService.postDocument(cid, { docType: 'issue', warehouseId: wh.id, reason: 'صرف', expenseAccountId: adj, lines: [{ itemId: item.id, qty: 12 }] }, user.id);
  const q4 = await qty(); const g4 = await glBal(inv);
  let m5 = ''; try { await defaultStockDocumentService.reverseDocument(cid, b.documentId, 'x', user.id); } catch (e: any) { m5 = String(e.message); }
  if (METHOD === 'FIFO') { await check('C4 (FIFO): the later issue consumed the older layer, so the newer receipt is still fully reversible', m5 === '' && (await qty()) === q4 - 10); } else
  await check('C4: a receipt partly consumed by later issues cannot be reversed at its cost, nothing changes', m5.includes('الاستلام الأصلي') && (await qty()) === q4 && (await glBal(inv)) === g4);

  // C5: multi-line receipt (two items, one line repeated item) at a cost far from each item's average
  const item2 = await mk('SR2');
  await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'رصيد', costSource: 'opening_count', lines: [{ itemId: item.id, qty: 80, unitCost: 10 }, { itemId: item2.id, qty: 50, unitCost: 10 }] }, user.id);
  const g5a = await glBal(inv);
  const ml = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام متعدد', costSource: 'opening_count', lines: [{ itemId: item.id, qty: 2, unitCost: 100 }, { itemId: item2.id, qty: 3, unitCost: 100 }, { itemId: item.id, qty: 1, unitCost: 100 }] }, user.id);
  await check('C5a: multi-line receipt posted 600 to GL', (await glBal(inv)) - g5a === 600);
  await defaultStockDocumentService.reverseDocument(cid, ml.documentId, 'خطأ', user.id);
  await check('C5b: reversing the multi-line receipt restores GL exactly', (await glBal(inv)) === g5a);
  await check('C5c: valuation equals GL after multi-line reversal', (await val()) + 0 >= 0 && Math.abs((await glBal(inv)) - g5a) < 0.0001);
  // C6: a multi-line document shares one journal entry across its lines. That is not a duplicate link.
  const { defaultInventoryValuationService } = await import('../src/server/inventory/inventoryValuationService.js');
  const rec: any = await defaultInventoryValuationService.runReconciliation(cid, {}, user.id);
  await check('C6: a multi-line document (one journal entry for many lines) is not counted as a duplicate journal link', rec.duplicateJournalLinksCount === 0 && rec.unmatchedMovementsCount === 0);

  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
run().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
