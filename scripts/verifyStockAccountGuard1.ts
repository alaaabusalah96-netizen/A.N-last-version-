import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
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
import { defaultConfigService } from '../src/server/config-platform/configService.js';
import { defaultCompanySettingsService } from '../src/server/org/companySettingsService.js';
import { defaultOperationalReportsService } from '../src/server/accounting/operationalReportsService.js';
import { defaultInventoryValuationRepository } from '../src/server/inventory/inventoryValuationRepository.js';

console.log('=== VERIFYING AN-ERP: STOCK ACCOUNT GUARD (inventory never on cash/bank/other roles) ===');

function assertLoopbackUrl(raw: string, varName: string): void {
  const parsed = new URL(raw);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error(`${varName} host '${parsed.hostname}' is not loopback. Refusing destructive test run.`);
  }
}

async function run() {
  const card = fs.readFileSync(path.join(process.cwd(), 'src/components/accounting/CoreMappingCard.tsx'), 'utf8');
  const rules = fs.readFileSync(path.join(process.cwd(), 'src/lib/accountRules.ts'), 'utf8');
  await check('SG-0 the core mapping card reads the mapping through a mapping-only endpoint (a mapping owner without settings-read no longer sees blanks), keeps Save off until the values were read, never shows a saved-but-forbidden account as "not set" (warns instead) and the inventory picker hides cash/customers', card.includes('core-mapping-stale') && fs.readFileSync(path.join(process.cwd(), 'src/components/accounting/JournalWorkspace.tsx'), 'utf8').includes('je-reverses') && card.includes('settings/mapping') && card.includes('!loaded') && fs.readFileSync(path.join(process.cwd(), 'src/server/routes/companySettingsRoutes.ts'), 'utf8').includes("get('/settings/mapping'") && card.includes('غير صالح لهذا الدور') && rules.includes("excludeCodes: ['1100', '1200']"));
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    blocked('DATABASE_URL is not set. Live stock document checks are BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  try {
    assertLoopbackUrl(dbUrl, 'DATABASE_URL');
    if (process.env.MIGRATION_DATABASE_URL) assertLoopbackUrl(process.env.MIGRATION_DATABASE_URL, 'MIGRATION_DATABASE_URL');
  } catch (err) {
    blocked(err instanceof Error ? err.message : String(err));
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  const executor = await getDefaultExecutor();
  if (!executor) {
    blocked('Database executor unavailable. Live stock document checks are BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }

  const unique = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const companyIds: string[] = [];
  const userIds: string[] = [];
  let cleanupFailed = false;

  try {
    const companyRepo = new CompanyRepository();
    const userRepo = new UserRepository();
    const user = await userRepo.createUser({ username: `sg_usr_${unique}`, passwordHash: 'dummy_hash_sg_1', role: 'platform_admin' });
    userIds.push(user.id);
    // Separation of duties: a config draft cannot be published by the user who wrote it, so the
    // publish steps below run as a second, independent user.
    const publisher = await userRepo.createUser({ username: `sg_pub_${unique}`, passwordHash: 'dummy_hash_sg_2', role: 'platform_admin' });
    userIds.push(publisher.id);
    const comp = await companyRepo.create({ code: `SG1-${unique}`.slice(0, 20), nameAr: `شركة حارس المخزون ${unique}`, createdBy: user.id });
    companyIds.push(comp.id);
    const companyId = comp.id;
    const cash = await defaultAccountService.createAccount(companyId, { code: '1100', nameAr: 'النقدية وما في حكمها', accountType: 'asset', isPostable: true }, user.id);
    const recv = await defaultAccountService.createAccount(companyId, { code: '1200', nameAr: 'العملاء', accountType: 'asset', isPostable: true }, user.id);
    const inv = await defaultAccountService.createAccount(companyId, { code: '1400', nameAr: 'المخزون', accountType: 'asset', isPostable: true }, user.id);
    const ga = await defaultAccountService.createAccount(companyId, { code: '5100', nameAr: 'مصروفات عمومية', accountType: 'expense', isPostable: true }, user.id);
    const adj = await defaultAccountService.createAccount(companyId, { code: '5120', nameAr: 'فروق وتسويات المخزون', accountType: 'expense', isPostable: true }, user.id);
    // Old behaviour removed 2026-12-03: an inventory increase used to credit the adjustments expense
    // account (5120), which posted a phantom profit (defect 5210). Opening stock now credits
    // opening-balance equity 3120, and a purchase receipt credits the clearing (GRNI) liability.
    const obe = await defaultAccountService.createAccount(companyId, { code: '3120', nameAr: 'أرصدة أول المدة', accountType: 'equity', isPostable: true }, user.id);

    const tryErr = async (fn: () => Promise<unknown>) => { try { await fn(); return ''; } catch (e: any) { return String(e?.message || e); } };
    const m1 = await tryErr(() => defaultCompanySettingsService.upsertSettings(user.id, companyId, { inventoryAccountId: cash.id }));
    await check('SG-1 saving the cash account (1100) as the inventory account is rejected with a clear Arabic reason', m1.includes('نقدية') && m1.includes('1100'), m1);
    const m2 = await tryErr(() => defaultCompanySettingsService.upsertSettings(user.id, companyId, { inventoryAccountId: recv.id }));
    await check('SG-2 saving the customers account (1200) as the inventory account is rejected', m2.includes('1200') && m2.includes('العملاء'), m2);
    const ok = await defaultCompanySettingsService.upsertSettings(user.id, companyId, { inventoryAccountId: inv.id, inventoryAdjustmentAccountId: adj.id, openingBalanceEquityAccountId: obe.id });
    await check('SG-3 the real inventory account (1400) and an adjustment account are accepted', (ok as any).inventoryAccountId === inv.id);

    const now = new Date(); const y = now.getUTCFullYear(); const mo = String(now.getUTCMonth() + 1).padStart(2, '0');
    const lastDay = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
    await defaultPeriodService.createPeriod(companyId, { code: `${y}-${mo}-SG-${unique}`, startDate: `${y}-${mo}-01`, endDate: `${y}-${mo}-${String(lastDay).padStart(2, '0')}` }, user.id);
    const wh = await defaultWarehouseService.createWarehouse(companyId, { code: `W1-${unique}`.slice(0, 20), nameAr: 'مستودع' }, user.id);
    const profile = await defaultInventoryValuationRepository.createProfile(companyId, { name: 'MA SG', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isDefault: true });
    const item = await defaultItemService.createItem(companyId, { code: `SG-${unique}`.slice(0, 20), nameAr: 'صنف', uom: 'قطعة' }, user.id);
    await defaultInventoryValuationRepository.assignItemProfile(companyId, item.id, profile.id, user.id);
    const jeCount = async () => (await withTenantTransaction(companyId, (tx) => tx.query<any>('SELECT count(*)::int AS n FROM journal_entries WHERE company_id = $1', [companyId]))).rows[0].n;
    const qty = async () => { const b = (await defaultStockService.listStockBalancesByItem(companyId, item.id)).find((x) => x.warehouseId === wh.id); return b ? Number(b.qty) : 0; };
    const doc = (lines = 3) => defaultStockDocumentService.postDocument(companyId, { docType: 'receipt', warehouseId: wh.id, reason: 'اختبار', costSource: 'opening_count', lines: Array.from({ length: lines }, () => ({ itemId: item.id, qty: 1, unitCost: 10 })) }, user.id);

    const r = await doc(3);
    const lines = (await withTenantTransaction(companyId, (tx) => tx.query<any>(
      `SELECT a.code, sum(l.debit)::numeric AS d, sum(l.credit)::numeric AS c FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.company_id = $1 AND l.entry_id = $2 GROUP BY a.code ORDER BY a.code`, [companyId, r.lines[0].journalEntryId]))).rows;
    const dr1400 = lines.find((x: any) => x.code === '1400'); const cr3120 = lines.find((x: any) => x.code === '3120');
    await check('SG-4 a valid opening receipt debits 1400 inventory and credits 3120 opening-balance equity - never 5120 expense, never cash (3 x 10 = 30)', Number(dr1400?.d) === 30 && Number(cr3120?.c) === 30 && !lines.some((x: any) => x.code === '5120') && !lines.some((x: any) => x.code === '1100'), JSON.stringify(lines));

    // Old bad settings written around the check (as in the tester's company): the receipt must refuse, not post to cash.
    await defaultCompanySettingsRepository.upsert(companyId, { inventoryAccountId: cash.id, inventoryAdjustmentAccountId: ga.id }, user.id);
    const je0 = await jeCount(); const q0 = await qty();
    const m5 = await tryErr(() => doc(3));
    await check('SG-5 with inventory mapped to cash in old settings, the receipt is refused with an Arabic reason', m5.includes('نقدية') && m5.includes('المخزون'), m5);
    await check('SG-6 the refused receipt posted no journal and changed no stock', (await jeCount()) === je0 && (await qty()) === q0);
    // The opposite account of an opening receipt is opening-balance equity (not the adjustments
    // account any more), so that is the field that must refuse a cash account.
    await defaultCompanySettingsRepository.upsert(companyId, { inventoryAccountId: inv.id, inventoryAdjustmentAccountId: adj.id, openingBalanceEquityAccountId: cash.id }, user.id);
    const m7 = await tryErr(() => doc(1));
    await check('SG-7 cash as the opposite account of a stock posting is also refused', m7.includes('نقدية'), m7);
    await defaultCompanySettingsRepository.upsert(companyId, { inventoryAccountId: inv.id, inventoryAdjustmentAccountId: adj.id, openingBalanceEquityAccountId: obe.id }, user.id);
    const r8 = await doc(2);
    await check('SG-8 after fixing the settings the receipt posts again', r8.lineCount === 2 && (await qty()) === 5);

    // SG-9 (rewritten 2026-12-03): the old assertion here said "a published goods-receipt mapping wins
    // over the company settings for EVERY stock posting". That behaviour was removed on purpose: the
    // published version is never read at posting time, because it posted stock on a different account
    // than the invoice and the GRN (the 2100 defect class). The company settings are the only source.
    const inv2 = await defaultAccountService.createAccount(companyId, { code: '1410', nameAr: 'مخزون إضافي', accountType: 'asset', isPostable: true }, user.id);
    const clr = await defaultAccountService.createAccount(companyId, { code: '2105', nameAr: 'مشتريات معلقة', accountType: 'liability', isPostable: true }, user.id);
    await defaultConfigService.saveDraft(companyId, 'accounting.grn_mapping', { content: { inventory_account_id: inv2.id, purchases_clearing_account_id: clr.id } }, user.id);
    await defaultConfigService.publishDraft(companyId, 'accounting.grn_mapping', { changeSummary: 'test one source of truth' }, publisher.id);
    const r9 = await doc(2);
    const lines9 = (await withTenantTransaction(companyId, (tx) => tx.query<any>(
      `SELECT a.code, sum(l.debit)::numeric AS d FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.company_id = $1 AND l.entry_id = $2 GROUP BY a.code ORDER BY a.code`, [companyId, r9.lines[0].journalEntryId]))).rows;
    await check('SG-9 with a published goods-receipt mapping (1410) and settings (1400), the receipt still debits the SETTINGS account 1400 and never 1410 - the published version is not read at posting time', Number(lines9.find((x: any) => x.code === '1400')?.d) === 20 && !lines9.some((x: any) => x.code === '1410' && Number(x.d) > 0), JSON.stringify(lines9));

    // SG-10: GRNI (received, not invoiced) is its own AP report line, not folded into the invoiced total (Main decision, option 1).
    await defaultCompanySettingsRepository.upsert(companyId, { inventoryAccountId: inv.id, inventoryAdjustmentAccountId: adj.id, openingBalanceEquityAccountId: obe.id, purchasesClearingAccountId: clr.id }, user.id);
    // A purchase receipt (received, not invoiced) is what credits the clearing account; an opening
    // receipt credits equity, so this step must use MANUAL_RECEIPT.
    await defaultStockDocumentService.postDocument(companyId, { docType: 'receipt', warehouseId: wh.id, reason: 'استلام مشتريات', costSource: 'MANUAL_RECEIPT', lines: Array.from({ length: 2 }, () => ({ itemId: item.id, qty: 1, unitCost: 10 })) }, user.id);
    const apRep = await defaultOperationalReportsService.getArApAgingSummary(companyId);
    await check('SG-10 AP report: invoiced open total stays 0.00 and the received-not-invoiced line shows the clearing account credits (one 2-line receipt worth 20 credited to the settings clearing account 2105, same 20 as SG-9 debits)', apRep.ap.totalOpen === '0.00' && apRep.ap.receivedNotInvoiced === '20.00' && apRep.ap.receivedNotInvoicedAccountCode === '2105', JSON.stringify(apRep.ap));

    // SG-11: the goods-receipt mapping form could publish 1100 (cash) as the inventory account (tester finding).
    const m11 = await tryErr(() => defaultConfigService.saveDraft(companyId, 'accounting.grn_mapping', { content: { inventory_account_id: cash.id, purchases_clearing_account_id: clr.id } }, user.id));
    await check('SG-11 saving a goods-receipt mapping draft with cash 1100 as the inventory account is refused with the Arabic reason and no raw field path, so no bad draft is left behind', m11.includes('نقدية') && m11.includes('1100') && !m11.includes('content.inventory_account_id'), m11);
    const m11b = await tryErr(() => defaultConfigService.publishDraft(companyId, 'accounting.grn_mapping', { changeSummary: 'no draft expected' }, publisher.id));
    await check('SG-11b after the refused save there is no draft to publish (nothing invalid can reach the registry)', m11b !== '', m11b);
    const picker = fs.readFileSync(path.join(process.cwd(), 'src/lib/accountRules.ts'), 'utf8');
    await check('SG-12 the picker applies the role exclusions to catalog rule objects too', picker.includes('DEFAULT_FIELD_RULES[base.field]'));
  } finally {
    const cleanupUrl = process.env.MIGRATION_DATABASE_URL || dbUrl;
    if (cleanupUrl && companyIds.length > 0) {
      const client = new pg.Client(buildPgConfig(cleanupUrl, process.env));
      try {
        await client.connect();
        await client.query('BEGIN');
        await client.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_immutable');
        await client.query('ALTER TABLE config_registry DISABLE TRIGGER trg_config_registry_immutability');
        await client.query('ALTER TABLE journal_entries DISABLE TRIGGER trg_journal_entries_immutability');
        await client.query('ALTER TABLE journal_lines DISABLE TRIGGER trg_journal_lines_immutability');
        const del = (t: string) => client.query(`DELETE FROM ${t} WHERE company_id = ANY($1::uuid[])`, [companyIds]);
        await client.query(
          `DELETE FROM inv_cost_allocations
           WHERE company_id = ANY($1::uuid[])
             AND (cost_layer_id IN (SELECT id FROM inv_cost_layers WHERE company_id = ANY($1::uuid[]))
               OR valuation_movement_id IN (SELECT id FROM inv_valuation_movements WHERE company_id = ANY($1::uuid[])))`,
          [companyIds]
        );
        await client.query('UPDATE inv_stock_documents SET journal_entry_id = NULL WHERE company_id = ANY($1::uuid[])', [companyIds]);
        for (const t of [
          'inv_valuation_reconciliations', 'inv_ma_source_events', 'inv_ma_source_balances', 'inv_cost_layers',
          'inv_valuation_movements', 'inv_valuation_balances', 'inv_item_costing_profiles', 'inv_costing_profiles',
          'journal_lines', 'journal_entries', 'inv_stock_movements', 'inv_stock_document_jobs', 'inv_stock_documents', 'inv_stock_balances',
          'config_drafts', 'config_registry', 'company_settings', 'accounting_periods', 'accounting_sequences', 'accounts', 'inv_items', 'inv_warehouses', 'audit_logs',
        ]) {
          await del(t);
        }
        await client.query('DELETE FROM companies WHERE id = ANY($1::uuid[])', [companyIds]);
        if (userIds.length > 0) {
          await client.query('DELETE FROM audit_logs WHERE actor_user_id = ANY($1::uuid[])', [userIds]);
          await client.query('DELETE FROM platform_users WHERE id = ANY($1::uuid[])', [userIds]);
        }
        await client.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_immutable');
        await client.query('ALTER TABLE config_registry ENABLE TRIGGER trg_config_registry_immutability');
        await client.query('ALTER TABLE journal_entries ENABLE TRIGGER trg_journal_entries_immutability');
        await client.query('ALTER TABLE journal_lines ENABLE TRIGGER trg_journal_lines_immutability');
        await client.query('COMMIT');
      } catch (cleanupErr) {
        cleanupFailed = true;
        try { await client.query('ROLLBACK'); } catch { /* ignore */ }
        console.error('[cleanup] Failed cleaning up verifyStockAccountGuard1:', cleanupErr);
      } finally {
        await client.end();
      }
    }
    await closeAllExecutors();
  }
  const { exitCode } = summary();
  if (cleanupFailed) process.exit(1);
  process.exit(exitCode);

}

run().catch((e) => { console.error(e); process.exit(1); });
