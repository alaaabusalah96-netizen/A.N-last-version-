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

console.log('=== VERIFYING AN-ERP: stock contra P&L guard (increase refuses P&L, issue reversal keeps its own expense) ===');

async function run() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback.'); process.exit(summary().exitCode); }
  if (!(await getDefaultExecutor())) { blocked('Database executor unavailable.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const user = await new UserRepository().createUser({ username: `t_cpg_${sfx}`, passwordHash: 'dummy_hash_cpg', role: 'platform_admin' });
  const cid = (await new CompanyRepository().create({ code: `CPG-${sfx}`.slice(0, 20), nameAr: `شركة حارس الحساب المقابل ${sfx}`, createdBy: user.id })).id;
  const acc = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, user.id).then((x) => x.id);
  const inv = await acc('1130', 'المخزون', 'asset');
  const adj = await acc('5120', 'تسويات المخزون', 'expense');
  const cap = await acc('3120', 'أرصدة أول المدة', 'equity');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, inventoryAdjustmentAccountId: adj, openingBalanceEquityAccountId: cap }, user.id);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-CPG-${sfx}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, user.id);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: `W-${sfx}`.slice(0, 20), nameAr: 'مستودع' }, user.id);
  const profile = await defaultInventoryValuationRepository.createProfile(cid, { name: 'MA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isDefault: true });
  const item = await defaultItemService.createItem(cid, { code: `CG-${sfx}`.slice(0, 20), nameAr: 'صنف', uom: 'قطعة' }, user.id);
  await defaultInventoryValuationRepository.assignItemProfile(cid, item.id, profile.id, user.id);
  const qty = async () => Number(((await defaultStockService.listStockBalancesByItem(cid, item.id)).find((b) => b.warehouseId === wh.id))?.qty ?? 0);
  const glBal = async (accountId: string) => { const r = await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(l.debit - l.credit),0)::text AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted'`, [cid, accountId])); return Number(r.rows[0].b); };

  // G1: a manual receipt that names a profit-and-loss account as its contra is refused, and nothing moves.
  let g1 = '';
  try {
    await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام بحساب مصروف', costSource: 'opening_count', expenseAccountId: adj, lines: [{ itemId: item.id, qty: 10, unitCost: 10 }] }, user.id);
  } catch (e: any) { g1 = String(e.message); }
  await check('G1: a receipt whose contra is a P&L account (5120) is refused with an Arabic reason', g1.includes('أرباح/خسائر') && g1.includes('5120'));
  await check('G2: the refused receipt moved no stock and posted no journal', (await qty()) === 0 && (await glBal(inv)) === 0 && (await glBal(adj)) === 0);

  // G3: the same receipt without an explicit contra posts against opening-balance equity.
  const rc = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام', costSource: 'opening_count', lines: [{ itemId: item.id, qty: 10, unitCost: 10 }] }, user.id);
  await check('G3: the receipt posts against equity (3120), never a P&L account', (await qty()) === 10 && (await glBal(inv)) === 100 && (await glBal(cap)) === -100 && (await glBal(adj)) === 0);

  // G4: an issue debits the expense account, and reversing that issue credits the very same account back.
  await defaultStockDocumentService.postDocument(cid, { docType: 'issue', warehouseId: wh.id, reason: 'صرف', expenseAccountId: adj, lines: [{ itemId: item.id, qty: 4 }] }, user.id);
  await check('G4: the issue debits the P&L expense account 5120 (40)', (await glBal(adj)) === 40 && (await qty()) === 6);
  const is = await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT d.id FROM inv_stock_documents d WHERE d.company_id=$1 AND d.doc_type='issue' AND NOT EXISTS (SELECT 1 FROM inv_stock_document_reversals r WHERE r.reversal_document_id=d.id) LIMIT 1`, [cid]));
  const rev = await defaultStockDocumentService.reverseDocument(cid, is.rows[0].id, 'إلغاء الصرف', user.id);
  await check('G5: reversing the issue is allowed and returns the stock (10)', !!rev.documentId && (await qty()) === 10 && (await glBal(inv)) === 100);
  await check('G6: the reversal credits back the same expense account, netting 5120 to zero', (await glBal(adj)) === 0);

  // G7: the guard still stands after a reversal was posted in the same company.
  let g7 = '';
  try {
    await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام بحساب مصروف 2', costSource: 'opening_count', expenseAccountId: adj, lines: [{ itemId: item.id, qty: 5, unitCost: 10 }] }, user.id);
  } catch (e: any) { g7 = String(e.message); }
  await check('G7: a new P&L-contra receipt is still refused after a reversal exists', g7.includes('أرباح/خسائر') && (await qty()) === 10 && (await glBal(adj)) === 0);

  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
run().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
