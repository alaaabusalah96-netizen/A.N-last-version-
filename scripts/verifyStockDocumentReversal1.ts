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

console.log('=== VERIFYING AN-ERP: A110/A111 stock document reversal ===');

async function run() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback.'); process.exit(summary().exitCode); }
  if (!(await getDefaultExecutor())) { blocked('Database executor unavailable.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const user = await new UserRepository().createUser({ username: `t_sdr_${sfx}`, passwordHash: 'dummy_hash_jsr', role: 'platform_admin' });
  const cid = (await new CompanyRepository().create({ code: `SDR-${sfx}`.slice(0, 20), nameAr: `شركة عكس قيد مخزون ${sfx}`, createdBy: user.id })).id;
  const acc = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, user.id).then((x) => x.id);
  const inv = await acc('1130', 'المخزون', 'asset'); const adj = await acc('5120', 'تسويات المخزون', 'expense'); const cash = await acc('1010', 'الصندوق', 'asset'); const cap = await acc('3120', 'أرصدة أول المدة', 'equity');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, inventoryAdjustmentAccountId: adj, openingBalanceEquityAccountId: cap }, user.id);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-SDR-${sfx}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, user.id);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: `W-${sfx}`.slice(0, 20), nameAr: 'مستودع' }, user.id);
  const profile = await defaultInventoryValuationRepository.createProfile(cid, { name: 'MA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isDefault: true });
  const mk = async (code: string) => { const it = await defaultItemService.createItem(cid, { code: `${code}-${sfx}`.slice(0, 20), nameAr: code, uom: 'قطعة' }, user.id); await defaultInventoryValuationRepository.assignItemProfile(cid, it.id, profile.id, user.id); return it; };
  const item = await mk('SR');
  const qty = async () => Number(((await defaultStockService.listStockBalancesByItem(cid, item.id)).find((b) => b.warehouseId === wh.id))?.qty ?? 0);
  const glBal = async (accountId: string) => { const r = await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(l.debit - l.credit),0)::text AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted'`, [cid, accountId])); return Number(r.rows[0].b); };

  const stockDoc = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام', costSource: 'opening_count', lines: [{ itemId: item.id, qty: 60, unitCost: 10 }] }, user.id);
  await check('D0: receipt posted, stock 60, inventory 600', (await qty()) === 60 && (await glBal(inv)) === 600);
  const rev = await defaultStockDocumentService.reverseDocument(cid, stockDoc.documentId, 'خطأ في الإدخال', user.id);
  await check('D1: reversal returns stock to 0 and inventory GL to 0', (await qty()) === 0 && (await glBal(inv)) === 0 && rev.reversesDocNo === stockDoc.docNo);
  let m1 = ''; try { await defaultStockDocumentService.reverseDocument(cid, stockDoc.documentId, 'مرة ثانية', user.id); } catch (e: any) { m1 = String(e.message); }
  await check('D2: second reversal refused', m1.includes('تم عكسه'));
  let m2 = ''; try { await defaultStockDocumentService.reverseDocument(cid, rev.documentId, 'عكس العكس', user.id); } catch (e: any) { m2 = String(e.message); }
  await check('D3: reversing a reversal refused', m2.includes('مستند عكس'));
  const d2 = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام 2', costSource: 'opening_count', lines: [{ itemId: item.id, qty: 10, unitCost: 10 }] }, user.id);
  await defaultStockDocumentService.postDocument(cid, { docType: 'issue', warehouseId: wh.id, reason: 'صرف', expenseAccountId: adj, lines: [{ itemId: item.id, qty: 8 }] }, user.id);
  let m3 = ''; try { await defaultStockDocumentService.reverseDocument(cid, d2.documentId, 'x', user.id); } catch (e: any) { m3 = String(e.message); }
  await check('D4: reversing a receipt whose goods were used is refused and nothing changes', m3.length > 0 && (await qty()) === 2);
  const is = await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT d.id FROM inv_stock_documents d WHERE d.company_id=$1 AND d.doc_type='issue' AND NOT EXISTS (SELECT 1 FROM inv_stock_document_reversals r WHERE r.reversal_document_id=d.id) LIMIT 1`, [cid]));
  const rIssue = await defaultStockDocumentService.reverseDocument(cid, is.rows[0].id, 'إلغاء الصرف', user.id);
  await check('D5: reversing the issue restores stock to 10 and cost 100', (await qty()) === 10 && (await glBal(inv)) === 100 && !!rIssue.documentId);
  let m4 = ''; try { await defaultStockDocumentService.reverseDocument(cid, rIssue.documentId, '', user.id); } catch (e: any) { m4 = String(e.message); }
  await check('D6: empty reason refused', m4.includes('سبب'));

  const wh2 = await defaultWarehouseService.createWarehouse(cid, { code: `X-${sfx}`.slice(0, 20), nameAr: 'مستودع 2' }, user.id);
  const qtyAt = async (w: string) => Number(((await defaultStockService.listStockBalancesByItem(cid, item.id)).find((b) => b.warehouseId === w))?.qty ?? 0);
  const tr = await defaultStockDocumentService.postDocument(cid, { docType: 'transfer', sourceWarehouseId: wh.id, destWarehouseId: wh2.id, reason: 'نقل', lines: [{ itemId: item.id, qty: 4 }] }, user.id);
  await check('D7a: transfer moved 4 to the second warehouse', (await qtyAt(wh2.id)) === 4 && (await qty()) === 6);
  await defaultStockDocumentService.reverseDocument(cid, tr.documentId, 'نقل خاطئ', user.id);
  await check('D7b: reversing the transfer returns the 4 units', (await qtyAt(wh2.id)) === 0 && (await qty()) === 10);

  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
run().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
