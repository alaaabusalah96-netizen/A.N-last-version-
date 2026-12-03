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
import { defaultStockDocumentService } from '../src/server/inventory/stockDocumentService.js';
import { defaultInventoryValuationRepository } from '../src/server/inventory/inventoryValuationRepository.js';
import { postSingleLineDocument } from '../src/server/inventory/singleLineDocument.js';
import { defaultOrgUnitService } from '../src/server/org/orgUnitService.js';

console.log('=== VERIFYING AN-ERP: branch (org unit) on warehouses and stock documents ===');

async function run() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback.'); process.exit(summary().exitCode); }
  if (!(await getDefaultExecutor())) { blocked('Database executor unavailable.'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const user = await new UserRepository().createUser({ username: `t_sou_${sfx}`, passwordHash: 'dummy_hash_sou', role: 'platform_admin' });
  const cid = (await new CompanyRepository().create({ code: `SOU-${sfx}`.slice(0, 20), nameAr: `شركة فروع مخزون ${sfx}`, createdBy: user.id })).id;
  const acc = (c: string, n: string, t: any) => defaultAccountService.createAccount(cid, { code: c, nameAr: n, accountType: t, isPostable: true }, user.id).then((x) => x.id);
  const inv = await acc('1130', 'المخزون', 'asset'); const adj = await acc('5120', 'تسويات المخزون', 'expense'); const cap = await acc('3120', 'أرصدة أول المدة', 'equity');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: inv, inventoryAdjustmentAccountId: adj, openingBalanceEquityAccountId: cap }, user.id);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-SOU-${sfx}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, user.id);
  const cai = await defaultOrgUnitService.createUnit(cid, { code: 'FR-CAI-01', nameAr: 'فرع القاهرة', unitType: 'branch' } as any, user.id);
  const alx = await defaultOrgUnitService.createUnit(cid, { code: 'FR-ALX-01', nameAr: 'فرع الإسكندرية', unitType: 'branch' } as any, user.id);
  const whC = await defaultWarehouseService.createWarehouse(cid, { code: `WC-${sfx}`.slice(0, 20), nameAr: 'مستودع القاهرة', orgUnitId: cai.id }, user.id);
  const whA = await defaultWarehouseService.createWarehouse(cid, { code: `WA-${sfx}`.slice(0, 20), nameAr: 'مستودع الإسكندرية', orgUnitId: alx.id }, user.id);
  const whN = await defaultWarehouseService.createWarehouse(cid, { code: `WN-${sfx}`.slice(0, 20), nameAr: 'مستودع بدون فرع' }, user.id);
  const profile = await defaultInventoryValuationRepository.createProfile(cid, { name: 'MA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isDefault: true });
  const item = await defaultItemService.createItem(cid, { code: `IT-${sfx}`.slice(0, 20), nameAr: 'صنف', uom: 'قطعة' }, user.id);
  await defaultInventoryValuationRepository.assignItemProfile(cid, item.id, profile.id, user.id);
  const unitOf = async (docId: string) => (await withTenantTransaction(cid, (tx) => tx.query<any>('SELECT e.org_unit_id AS u FROM inv_stock_documents d JOIN journal_entries e ON e.company_id = d.company_id AND e.id = d.journal_entry_id WHERE d.company_id = $1 AND d.id = $2', [cid, docId]))).rows[0]?.u ?? null;
  const glByUnit = async (unit: string | null) => Number((await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(l.debit - l.credit),0)::text AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted' AND e.org_unit_id IS NOT DISTINCT FROM $3::uuid`, [cid, inv, unit]))).rows[0].b);
  const glAll = async () => Number((await withTenantTransaction(cid, (tx) => tx.query<any>(`SELECT COALESCE(SUM(l.debit - l.credit),0)::text AS b FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted'`, [cid, inv]))).rows[0].b);
  const rc = (w: string, q: number, c: number) => postSingleLineDocument('receipt', cid, { warehouseId: w, itemId: item.id, qty: q, unitCost: c, costSource: 'opening_count', reason: 'استلام' }, user.id);

  const a = await rc(whC.id, 10, 5); const b = await rc(whA.id, 4, 10); const n = await rc(whN.id, 2, 20);
  await check('B1: receipt into the Cairo warehouse posts its journal to Cairo; Alexandria to Alexandria; no-branch warehouse keeps null', (await unitOf(a.documentId)) === cai.id && (await unitOf(b.documentId)) === alx.id && (await unitOf(n.documentId)) === null);
  await check('B2: inventory per branch is 50 / 40 / 40 (no branch) and the branches sum to the company total', (await glByUnit(cai.id)) === 50 && (await glByUnit(alx.id)) === 40 && (await glByUnit(null)) === 40 && (await glAll()) === 130);
  await defaultStockDocumentService.reverseDocument(cid, b.documentId, 'عكس', user.id);
  await check('B3: reversing the Alexandria receipt posts to Alexandria; Cairo is unchanged', (await glByUnit(alx.id)) === 0 && (await glByUnit(cai.id)) === 50);
  const d = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', warehouseId: whN.id, orgUnitId: cai.id, costSource: 'opening_count', reason: 'مستند بفرع صريح', lines: [{ itemId: item.id, qty: 1, unitCost: 3 }] } as any, user.id);
  await check('B4: an explicit document branch overrides the warehouse (no-branch warehouse, document branch Cairo)', (await unitOf(d.documentId)) === cai.id && (await glByUnit(cai.id)) === 53);
  await defaultStockDocumentService.reverseDocument(cid, d.documentId, 'عكس', user.id);
  await check('B5: reversal of a document with an explicit branch keeps that branch', (await glByUnit(cai.id)) === 50);
  let msg = '';
  try { await defaultWarehouseService.createWarehouse(cid, { code: `WX-${sfx}`.slice(0, 20), nameAr: 'x', orgUnitId: '00000000-0000-4000-8000-000000000000' }, user.id); } catch (e: any) { msg = String(e.message); }
  await check('B6: a warehouse with an unknown branch is refused with an Arabic message', /غير موجودة/.test(msg));
  const mix = await defaultStockDocumentService.postDocument(cid, { docType: 'receipt', costSource: 'opening_count', reason: 'سطران من فرعين', lines: [{ itemId: item.id, qty: 1, unitCost: 1, warehouseId: whC.id }, { itemId: item.id, qty: 1, unitCost: 1, warehouseId: whA.id }] } as any, user.id);
  await check('B7: a document spanning two branches without an explicit branch posts with no branch (never guessed)', (await unitOf(mix.documentId)) === null);

  const { exitCode } = summary();
  await closeAllExecutors().catch(() => {});
  process.exit(exitCode);
}
run().catch(async (e) => { console.error('FATAL', e); await closeAllExecutors().catch(() => {}); process.exit(1); });
