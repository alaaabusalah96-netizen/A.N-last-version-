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

console.log('=== VERIFYING AN-ERP: A110/A111 manual reversal of a stock-linked journal ===');

async function run() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback.'); process.exit(summary().exitCode); }
  if (!(await getDefaultExecutor())) { blocked('Database executor unavailable.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const user = await new UserRepository().createUser({ username: `t_jsr_${sfx}`, passwordHash: 'dummy_hash_jsr', role: 'platform_admin' });
  const cid = (await new CompanyRepository().create({ code: `JSR-${sfx}`.slice(0, 20), nameAr: `شركة عكس قيد مخزون ${sfx}`, createdBy: user.id })).id;
  const acc = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, user.id).then((x) => x.id);
  const inv = await acc('1130', 'المخزون', 'asset'); const adj = await acc('5120', 'تسويات المخزون', 'expense'); const cash = await acc('1010', 'الصندوق', 'asset'); const cap = await acc('3120', 'أرصدة أول المدة', 'equity');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, inventoryAdjustmentAccountId: adj, openingBalanceEquityAccountId: cap }, user.id);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-JSR-${sfx}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, user.id);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: `W-${sfx}`.slice(0, 20), nameAr: 'مستودع' }, user.id);
  const profile = await defaultInventoryValuationRepository.createProfile(cid, { name: 'MA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isDefault: true });
  const mk = async (code: string) => { const it = await defaultItemService.createItem(cid, { code: `${code}-${sfx}`.slice(0, 20), nameAr: code, uom: 'قطعة' }, user.id); await defaultInventoryValuationRepository.assignItemProfile(cid, it.id, profile.id, user.id); return it; };
  const item = await mk('SR');
  const qty = async () => Number(((await defaultStockService.listStockBalancesByItem(cid, item.id)).find((b) => b.warehouseId === wh.id))?.qty ?? 0);
  const glBal = async (accountId: string) => { const r = await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(l.debit - l.credit),0)::text AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted'`, [cid, accountId])); return Number(r.rows[0].b); };

  const doc = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام', costSource: 'opening_count', lines: [{ itemId: item.id, qty: 60, unitCost: 10 }] }, user.id);
  const jeId = doc.lines[0].journalEntryId as string;
  await check('R0: the receipt posted a journal entry, stock 60, inventory account 600', !!jeId && (await qty()) === 60 && (await glBal(inv)) === 600);

  // Baseline of the defect: the bare service reversal swaps the entry but leaves the stock (this is what the lab saw).
  const bare = await defaultJournalService.reverseEntry(cid, jeId, user.id, 'baseline', true);
  await check('R1 (defect baseline, service level): bare reversal zeroes the inventory account while stock stays 60', !!bare.id && (await glBal(inv)) === 0 && (await qty()) === 60);

  // Fix: the manual path must refuse a stock-linked entry. Use a second receipt that was not reversed yet.
  const doc2 = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام 2', costSource: 'opening_count', lines: [{ itemId: item.id, qty: 5, unitCost: 10 }] }, user.id);
  const je2 = doc2.lines[0].journalEntryId as string;
  let msg = '';
  try { await assertJournalNotStockLinked(cid, je2); } catch (e: any) { msg = String(e.message); }
  await check('R2: guard refuses a stock-linked entry with a clear Arabic message', msg.includes('مرتبط بحركة مخزون') && msg.includes(doc2.docNo));

  // A plain manual journal still reverses normally.
  const d = await defaultJournalService.createDraftEntry(cid, { entryDate: `${y}-${m}-01`, memo: 'قيد يدوي', lines: [{ accountId: cash, debit: 100, credit: 0 }, { accountId: cap, debit: 0, credit: 100 }] } as any, user.id, true);
  const p = await defaultJournalService.postEntry(cid, d.id, user.id, true);
  let plainOk = true; try { await assertJournalNotStockLinked(cid, p.id); await defaultJournalService.reverseEntry(cid, p.id, user.id, 'x', true); } catch { plainOk = false; }
  await check('R3: a plain manual journal is not blocked and reverses normally', plainOk);

  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
run().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
