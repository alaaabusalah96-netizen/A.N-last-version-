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

console.log('=== VERIFYING AN-ERP: multi-line reversal (issue/adjustment/FIFO partial) ===');

async function run() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback.'); process.exit(summary().exitCode); }
  if (!(await getDefaultExecutor())) { blocked('Database executor unavailable.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const user = await new UserRepository().createUser({ username: `t_sdm_${sfx}`, passwordHash: 'dummy_hash_jsr', role: 'platform_admin' });
  const cid = (await new CompanyRepository().create({ code: `SDM-${sfx}`.slice(0, 20), nameAr: `شركة عكس قيد مخزون ${sfx}`, createdBy: user.id })).id;
  const acc = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, user.id).then((x) => x.id);
  const inv = await acc('1130', 'المخزون', 'asset'); const adj = await acc('5120', 'تسويات المخزون', 'expense'); const cash = await acc('1010', 'الصندوق', 'asset'); const cap = await acc('3120', 'أرصدة أول المدة', 'equity');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, inventoryAdjustmentAccountId: adj, openingBalanceEquityAccountId: cap }, user.id);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-SDM-${sfx}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, user.id);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: `W-${sfx}`.slice(0, 20), nameAr: 'مستودع' }, user.id);
  const profile = await defaultInventoryValuationRepository.createProfile(cid, { name: 'MA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isDefault: true });
  const mk = async (code: string) => { const it = await defaultItemService.createItem(cid, { code: `${code}-${sfx}`.slice(0, 20), nameAr: code, uom: 'قطعة' }, user.id); await defaultInventoryValuationRepository.assignItemProfile(cid, it.id, profile.id, user.id); return it; };
  const item = await mk('SR');
  const qty = async () => Number(((await defaultStockService.listStockBalancesByItem(cid, item.id)).find((b) => b.warehouseId === wh.id))?.qty ?? 0);
  const glBal = async (accountId: string) => { const r = await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(l.debit - l.credit),0)::text AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted'`, [cid, accountId])); return Number(r.rows[0].b); };

  const mk2 = async (c: string) => mk(c);
  const itA = await mk2('MA'); const itB = await mk2('MB'); const itC = await mk2('MC');
  const q = async (id: string) => Number(((await defaultStockService.listStockBalancesByItem(cid, id)).find((b) => b.warehouseId === wh.id))?.qty ?? 0);
  await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام', costSource: 'opening_count', lines: [{ itemId: itA.id, qty: 50, unitCost: 10 }, { itemId: itB.id, qty: 40, unitCost: 5 }, { itemId: itC.id, qty: 30, unitCost: 2 }] }, user.id);
  await check('M0: 3-line receipt, inventory 760', (await glBal(inv)) === 760);
  const iss = await defaultStockDocumentService.postDocument(cid, { docType: 'issue', warehouseId: wh.id, reason: 'صرف', expenseAccountId: adj, lines: [{ itemId: itA.id, qty: 20 }, { itemId: itB.id, qty: 10 }, { itemId: itC.id, qty: 30 }] }, user.id);
  await check('M1: issue posted, inventory 760-200-50-60=450', (await glBal(inv)) === 450 && (await q(itC.id)) === 0);
  await defaultStockDocumentService.reverseDocument(cid, iss.documentId, 'إلغاء', user.id);
  await check('M2: reversing multi-line issue restores qty 50/40/30 and inventory 760', (await q(itA.id)) === 50 && (await q(itB.id)) === 40 && (await q(itC.id)) === 30 && (await glBal(inv)) === 760);
  const adjd = await defaultStockDocumentService.postDocument(cid, { docType: 'adjustment', warehouseId: wh.id, reason: 'تسوية', costSource: 'opening_count', lines: [{ itemId: itA.id, qty: 5, direction: 'decrease', adjustmentType: 'adjustment' }, { itemId: itB.id, qty: 4, direction: 'increase', adjustmentType: 'adjustment', unitCost: 5 }] }, user.id);
  const afterAdj = await glBal(inv);
  await defaultStockDocumentService.reverseDocument(cid, adjd.documentId, 'إلغاء التسوية', user.id);
  await check('M3: reversing mixed up/down adjustment restores qty 50/40 and inventory 760', (await q(itA.id)) === 50 && (await q(itB.id)) === 40 && (await glBal(inv)) === 760 && afterAdj === 760 - 50 + 20);
  // FIFO: a later layer cannot hide consumption of the original receipt.
  const fifoProfile = await defaultInventoryValuationRepository.createProfile(cid, { name: 'FIFO', costingMethod: 'FIFO', isDefault: false });
  const fifoItem = await defaultItemService.createItem(cid, { code: `FP-${sfx}`.slice(0, 20), nameAr: 'FIFO partial receipt', uom: 'piece' }, user.id);
  await defaultInventoryValuationRepository.assignItemProfile(cid, fifoItem.id, fifoProfile.id, user.id);
  const fifoReceipt = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'FIFO first', costSource: 'opening_count', lines: [{ itemId: fifoItem.id, qty: 10, unitCost: 10 }] }, user.id);
  await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'FIFO later', costSource: 'opening_count', lines: [{ itemId: fifoItem.id, qty: 20, unitCost: 30 }] }, user.id);
  const fifoIssue = await defaultStockDocumentService.postDocument(cid, { docType: 'issue', warehouseId: wh.id, reason: 'FIFO consume first', expenseAccountId: adj, lines: [{ itemId: fifoItem.id, qty: 4 }] }, user.id);
  const fifoSnapshot = async () => withTenantTransaction(cid, async tx => {
    const layers = await tx.query<any>('SELECT id, remaining_qty::text, total_cost::text FROM inv_cost_layers WHERE company_id=$1 AND item_id=$2 ORDER BY id', [cid, fifoItem.id]);
    const counts = await tx.query<any>(`SELECT
      (SELECT COUNT(*)::int FROM inv_stock_documents WHERE company_id=$1) AS docs,
      (SELECT COUNT(*)::int FROM inv_stock_document_reversals WHERE company_id=$1) AS reversals,
      (SELECT COUNT(*)::int FROM inv_valuation_movements WHERE company_id=$1 AND item_id=$2) AS movements,
      (SELECT COUNT(*)::int FROM journal_entries WHERE company_id=$1) AS journals`, [cid, fifoItem.id]);
    return JSON.stringify({ layers: layers.rows, counts: counts.rows });
  });
  const beforeFifo = await fifoSnapshot(); const beforeFifoGl = await glBal(inv);
  let fifoError = '';
  try { await defaultStockDocumentService.reverseDocument(cid, fifoReceipt.documentId, 'partially consumed original', user.id); }
  catch (e: any) { fifoError = String(e.message); }
  await check('M4 FIFO: partially consumed original receipt is rejected despite enough total stock', fifoError.includes('الاستلام الأصلي') && await q(fifoItem.id) === 26);
  await check('M5 FIFO: rejected reversal changes no layers, documents, journals, links or valuation rows', beforeFifo === await fifoSnapshot() && beforeFifoGl === await glBal(inv));
  await defaultStockDocumentService.reverseDocument(cid, fifoIssue.documentId, 'reverse consumed issue', user.id);
  await check('M6 FIFO: issue reversal restores original issue value 40 and total quantity 30', await q(fifoItem.id) === 30 && await glBal(inv) === beforeFifoGl + 40);
  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
run().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
