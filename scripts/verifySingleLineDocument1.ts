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
import { postSingleLineDocument } from '../src/server/inventory/singleLineDocument.js';
import { assertJournalNotStockLinked } from '../src/server/accounting/stockLinkedJournalGuard.js';

console.log('=== VERIFYING AN-ERP: single receive/issue/adjust as one-line document ===');

async function run() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback.'); process.exit(summary().exitCode); }
  if (!(await getDefaultExecutor())) { blocked('Database executor unavailable.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const user = await new UserRepository().createUser({ username: `t_sld_${sfx}`, passwordHash: 'dummy_hash_jsr', role: 'platform_admin' });
  const cid = (await new CompanyRepository().create({ code: `SLD-${sfx}`.slice(0, 20), nameAr: `شركة عكس قيد مخزون ${sfx}`, createdBy: user.id })).id;
  const acc = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, user.id).then((x) => x.id);
  const inv = await acc('1130', 'المخزون', 'asset'); const adj = await acc('5120', 'تسويات المخزون', 'expense'); const cash = await acc('1010', 'الصندوق', 'asset'); const cap = await acc('3120', 'أرصدة أول المدة', 'equity');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, inventoryAdjustmentAccountId: adj, openingBalanceEquityAccountId: cap }, user.id);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-SLD-${sfx}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, user.id);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: `W-${sfx}`.slice(0, 20), nameAr: 'مستودع' }, user.id);
  const profile = await defaultInventoryValuationRepository.createProfile(cid, { name: 'MA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isDefault: true });
  const mk = async (code: string) => { const it = await defaultItemService.createItem(cid, { code: `${code}-${sfx}`.slice(0, 20), nameAr: code, uom: 'قطعة' }, user.id); await defaultInventoryValuationRepository.assignItemProfile(cid, it.id, profile.id, user.id); return it; };
  const item = await mk('SR');
  const qty = async () => Number(((await defaultStockService.listStockBalancesByItem(cid, item.id)).find((b) => b.warehouseId === wh.id))?.qty ?? 0);
  const glBal = async (accountId: string) => { const r = await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(l.debit - l.credit),0)::text AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted'`, [cid, accountId])); return Number(r.rows[0].b); };


  const docOf = async (movementId: string) => (await withTenantTransaction(cid, (tx) => tx.query<any>('SELECT document_id, line_no FROM inv_stock_movements WHERE company_id = $1 AND id = $2', [cid, movementId]))).rows[0];
  const r = await postSingleLineDocument('receipt', cid, { warehouseId: wh.id, itemId: item.id, qty: 10, unitCost: 5, costSource: 'opening_count', reason: 'استلام فردي' }, user.id);
  const m0 = await docOf(r.movementId as string);
  await check('S1: single receive gets a document number and the movement is linked to it', /^SR-/.test(r.docNo) && m0.document_id === r.documentId && Number(m0.line_no) === 1 && (await qty()) === 10 && (await glBal(inv)) === 50);
  const i = await postSingleLineDocument('issue', cid, { warehouseId: wh.id, itemId: item.id, qty: 4, reason: 'صرف فردي', expenseAccountId: adj }, user.id);
  await check('S2: single issue is a one-line document and linked', /^SI-/.test(i.docNo) && (await docOf(i.movementId as string)).document_id === i.documentId && (await qty()) === 6 && (await glBal(inv)) === 30);
  const a = await postSingleLineDocument('adjustment', cid, { warehouseId: wh.id, itemId: item.id, qty: 1, direction: 'decrease', adjustmentType: 'adjustment', reason: 'تسوية فردية' }, user.id);
  await check('S3: single adjustment is a one-line document and linked', /^SA-/.test(a.docNo) && (await docOf(a.movementId as string)).document_id === a.documentId && (await qty()) === 5);
  await defaultStockDocumentService.reverseDocument(cid, a.documentId, 'عكس تسوية فردية', user.id);
  await defaultStockDocumentService.reverseDocument(cid, i.documentId, 'عكس صرف فردي', user.id);
  await check('S4: single issue and adjustment reverse as documents; stock back to 10 and inventory GL 50', (await qty()) === 10 && (await glBal(inv)) === 50);
  const r2 = await postSingleLineDocument('receipt', cid, { warehouseId: wh.id, itemId: item.id, qty: 3, unitCost: 7, costSource: 'opening_count', reason: 'استلام ثانٍ' }, user.id);
  await defaultStockDocumentService.reverseDocument(cid, r2.documentId, 'عكس استلام فردي', user.id);
  await check('S4b: a single receive reverses as a document (stock 10, GL 50)', (await qty()) === 10 && (await glBal(inv)) === 50);
  let msg = '';
  try { await postSingleLineDocument('receipt', cid, { warehouseId: wh.id, itemId: item.id, qty: 1, costSource: 'opening_count', reason: 'بدون تكلفة' }, user.id); } catch (e: any) { msg = String(e.message); }
  await check('S5: a validation error on a single line has no "line 1" prefix', msg.length > 0 && !msg.startsWith('السطر 1:'));
  let m2 = '';
  try { await postSingleLineDocument('issue', cid, { warehouseId: wh.id, itemId: item.id, qty: 999, reason: 'أكبر من الرصيد', expenseAccountId: adj }, user.id); } catch (e: any) { m2 = String(e.message); }
  await check('S6: an over-balance single issue is refused, nothing written', m2.length > 0 && (await qty()) === 10 && (await glBal(inv)) === 50);
  // Reversal of an INCREASE adjustment must remove the value it added (layers with different costs).
  const fifoProfile = await defaultInventoryValuationRepository.createProfile(cid, { name: 'FIFO', costingMethod: 'FIFO', isDefault: false });
  const fifoItem = await defaultItemService.createItem(cid, { code: `FI-${sfx}`.slice(0, 20), nameAr: 'FIFO mixed', uom: 'قطعة' }, user.id);
  await defaultInventoryValuationRepository.assignItemProfile(cid, fifoItem.id, fifoProfile.id, user.id);
  await postSingleLineDocument('receipt', cid, { warehouseId: wh.id, itemId: fifoItem.id, qty: 10, unitCost: 500, costSource: 'opening_count', reason: 'افتتاحي' }, user.id);
  const glBefore = await glBal(inv);
  const inc = await postSingleLineDocument('adjustment', cid, { warehouseId: wh.id, itemId: fifoItem.id, qty: 4, unitCost: 50, costSource: 'opening_count', direction: 'increase', adjustmentType: 'adjustment', reason: 'زيادة' }, user.id);
  await check('R1: increase 4 x 50 adds 200 to inventory GL', (await glBal(inv)) === glBefore + 200);
  await defaultStockDocumentService.reverseDocument(cid, inc.documentId, 'عكس الزيادة', user.id);
  await check('R2 FIFO: reversing the increase removes exactly 200 (not the older 500-cost layer)', (await glBal(inv)) === glBefore);
  const links = await withTenantTransaction(cid, (tx) => tx.query<any>(
    `SELECT oe.reversed_by_entry_id AS rb, r.journal_entry_id AS rj
       FROM inv_stock_documents o
       JOIN inv_stock_document_reversals x ON x.company_id = o.company_id AND x.original_document_id = o.id
       JOIN inv_stock_documents r ON r.company_id = o.company_id AND r.id = x.reversal_document_id
       JOIN journal_entries oe ON oe.company_id = o.company_id AND oe.id = o.journal_entry_id
      WHERE o.company_id = $1 AND o.id = $2`, [cid, inc.documentId]));
  await check('R5: the original journal entry is linked to its reversing entry after a document reversal', links.rows.length === 1 && !!links.rows[0].rj && links.rows[0].rb === links.rows[0].rj);
  const maItem = await mk('MX');
  await postSingleLineDocument('receipt', cid, { warehouseId: wh.id, itemId: maItem.id, qty: 10, unitCost: 500, costSource: 'opening_count', reason: 'افتتاحي' }, user.id);
  const glMa = await glBal(inv);
  const inc2 = await postSingleLineDocument('adjustment', cid, { warehouseId: wh.id, itemId: maItem.id, qty: 4, unitCost: 50, costSource: 'opening_count', direction: 'increase', adjustmentType: 'adjustment', reason: 'زيادة' }, user.id);
  await defaultStockDocumentService.reverseDocument(cid, inc2.documentId, 'عكس الزيادة', user.id);
  await check('R3 moving average: reversing the increase removes exactly 200', (await glBal(inv)) === glMa);
  const inc3 = await postSingleLineDocument('adjustment', cid, { warehouseId: wh.id, itemId: fifoItem.id, qty: 4, unitCost: 50, costSource: 'opening_count', direction: 'increase', adjustmentType: 'adjustment', reason: 'زيادة 2' }, user.id);
  await postSingleLineDocument('issue', cid, { warehouseId: wh.id, itemId: fifoItem.id, qty: 11, reason: 'يستهلك جزءاً من الطبقة', expenseAccountId: adj }, user.id);
  const glMid = await glBal(inv);
  let rmsg = '';
  try { await defaultStockDocumentService.reverseDocument(cid, inc3.documentId, 'عكس بعد الاستهلاك', user.id); } catch (e: any) { rmsg = String(e.message); }
  await check('R4: reversal is refused when the increase layer was already consumed, nothing written', rmsg.length > 0 && (await glBal(inv)) === glMid);
  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
run().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
