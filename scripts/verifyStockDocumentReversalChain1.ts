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

console.log('=== VERIFYING AN-ERP: stock document reversal concurrency and chained movements ===');

async function run() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback.'); process.exit(summary().exitCode); }
  if (!(await getDefaultExecutor())) { blocked('Database executor unavailable.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const user = await new UserRepository().createUser({ username: `t_sdc_${sfx}`, passwordHash: 'dummy_hash_jsr', role: 'platform_admin' });
  const cid = (await new CompanyRepository().create({ code: `SDC-${sfx}`.slice(0, 20), nameAr: `شركة عكس قيد مخزون ${sfx}`, createdBy: user.id })).id;
  const acc = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, user.id).then((x) => x.id);
  const inv = await acc('1130', 'المخزون', 'asset'); const adj = await acc('5120', 'تسويات المخزون', 'expense'); const cash = await acc('1010', 'الصندوق', 'asset'); const cap = await acc('3120', 'أرصدة أول المدة', 'equity');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, inventoryAdjustmentAccountId: adj, openingBalanceEquityAccountId: cap, operatingExpenseAccountId: adj }, user.id);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-SDC-${sfx}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, user.id);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: `W-${sfx}`.slice(0, 20), nameAr: 'مستودع' }, user.id);
  const profile = await defaultInventoryValuationRepository.createProfile(cid, { name: 'MA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isDefault: true });
  const mk = async (code: string) => { const it = await defaultItemService.createItem(cid, { code: `${code}-${sfx}`.slice(0, 20), nameAr: code, uom: 'قطعة' }, user.id); await defaultInventoryValuationRepository.assignItemProfile(cid, it.id, profile.id, user.id); return it; };
  const item = await mk('SR');
  const qty = async () => Number(((await defaultStockService.listStockBalancesByItem(cid, item.id)).find((b) => b.warehouseId === wh.id))?.qty ?? 0);
  const glBal = async (accountId: string) => { const r = await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(l.debit - l.credit),0)::text AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted'`, [cid, accountId])); return Number(r.rows[0].b); };

  const wh2 = await defaultWarehouseService.createWarehouse(cid, { code: `X-${sfx}`.slice(0, 20), nameAr: 'مستودع 2' }, user.id);
  const qtyAt = async (w: string) => Number(((await defaultStockService.listStockBalancesByItem(cid, item.id)).find((b) => b.warehouseId === w))?.qty ?? 0);
  const refused = async (id: string, why: string) => { try { await defaultStockDocumentService.reverseDocument(cid, id, why, user.id); return ''; } catch (e: any) { return String(e.message || 'refused'); } };

  // E1: two simultaneous reversals of the same receipt: exactly one wins, no double reversal in stock or GL.
  const r1 = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام', costSource: 'opening_count', lines: [{ itemId: item.id, qty: 10, unitCost: 10 }] }, user.id);
  const settled = await Promise.allSettled([
    defaultStockDocumentService.reverseDocument(cid, r1.documentId, 'عكس 1', user.id),
    defaultStockDocumentService.reverseDocument(cid, r1.documentId, 'عكس 2', user.id),
  ]);
  const ok = settled.filter((s) => s.status === 'fulfilled').length;
  await check('E1a: of two simultaneous reversals exactly one succeeds', ok === 1);
  await check('E1b: stock is 0 and inventory GL is 0 (reversed once, not twice)', (await qty()) === 0 && (await glBal(inv)) === 0);

  // E2: reverse a receipt after part of it was transferred away: refused, nothing changes.
  const r2 = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام 2', costSource: 'opening_count', lines: [{ itemId: item.id, qty: 10, unitCost: 10 }] }, user.id);
  const t2 = await defaultStockDocumentService.postDocument(cid, { docType: 'transfer', sourceWarehouseId: wh.id, destWarehouseId: wh2.id, reason: 'نقل', lines: [{ itemId: item.id, qty: 4 }] }, user.id);
  const m2 = await refused(r2.documentId, 'بعد النقل');
  await check('E2: receipt reversal after a transfer is refused and nothing changes', m2.length > 0 && (await qty()) === 6 && (await qtyAt(wh2.id)) === 4 && (await glBal(inv)) === 100);

  // E3: reverse the transfer after part of the moved goods was issued at the destination: refused, nothing changes.
  const i3 = await defaultStockDocumentService.postDocument(cid, { docType: 'issue', warehouseId: wh2.id, reason: 'صرف', lines: [{ itemId: item.id, qty: 1 }] }, user.id);
  const m3 = await refused(t2.documentId, 'بعد صرف جزء');
  await check('E3: transfer reversal after a partial issue at the destination is refused and nothing changes', m3.length > 0 && (await qty()) === 6 && (await qtyAt(wh2.id)) === 3);

  // E4: undo the issue, then the transfer: stock and inventory GL return to the post-receipt state.
  await defaultStockDocumentService.reverseDocument(cid, i3.documentId, 'عكس الصرف', user.id);
  await defaultStockDocumentService.reverseDocument(cid, t2.documentId, 'عكس النقل', user.id);
  await check('E4a: reversing the issue then the transfer returns 10 units and 100 inventory GL in the first warehouse', (await qty()) === 10 && (await qtyAt(wh2.id)) === 0 && (await glBal(inv)) === 100);
  // E4b: KNOWN LIMITATION (not a pass of the full chain): after the transfer is reversed, the returned units are a
  // new source, so reversing the original receipt is still refused. Safe (nothing changes), but the user must use an
  // adjustment instead. This asserts the current safe refusal only.
  const m4 = await refused(r2.documentId, 'عكس الاستلام بعد عكس النقل');
  await check('E4b (known limitation): receipt reversal after the transfer was undone is refused with nothing changed', m4.length > 0 && (await qty()) === 10 && (await glBal(inv)) === 100);

  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
run().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
