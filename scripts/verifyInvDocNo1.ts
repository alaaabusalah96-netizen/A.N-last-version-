import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultInvoiceService } from '../src/server/purchasing/invoiceService.js';
import { defaultGrnService } from '../src/server/purchasing/grnService.js';
import { defaultPurchaseOrderService } from '../src/server/purchasing/purchaseOrderService.js';
import { defaultSupplierService } from '../src/server/purchasing/supplierService.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultJournalRepository } from '../src/server/accounting/journalRepository.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
import { ValidationError, NotFoundError } from '../src/server/http/errors.js';
import { defaultInventoryValuationRepository } from '../src/server/inventory/inventoryValuationRepository.js';
import { attachDocumentNumbers } from '../src/server/inventory/documentNumbers.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

console.log('========================================================================');
console.log('=== VERIFYING AN-INV-DOCNO-1 (inventory valuation lists carry document numbers) ===');
console.log('========================================================================');

function assertLoopbackUrl(raw: string, varName: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${varName} is invalid URL format`);
  }
  if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
    throw new Error(`${varName} host '${parsed.hostname}' is not loopback. Refusing destructive test run.`);
  }
  return parsed;
}

async function run() {
  const rootDir = process.cwd();

  // Registration check
  const batterySrc = fs.readFileSync(path.join(rootDir, 'scripts/runFoundationBattery.ts'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const regOk =
    batterySrc.includes('scripts/verifyInvDocNo1.ts') &&
    pkgJson?.scripts?.['test:inv-docno-1'] === 'tsx scripts/verifyInvDocNo1.ts';
  await check('N0: verifyInvDocNo1.ts registered in runFoundationBattery.ts and package.json', regOk);

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    blocked('DATABASE_URL is not set. AN-INV-DOCNO-1 tests are BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }

  try {
    assertLoopbackUrl(dbUrl, 'DATABASE_URL');
  } catch (err) {
    blocked(err instanceof Error ? err.message : String(err));
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }

  const executor = await getDefaultExecutor();
  if (!executor) {
    blocked('Unable to connect to database executor. AN-INV-DOCNO-1 tests are BLOCKED.');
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

    const userA = await userRepo.createUser({
      username: `inv_usr_a_${unique}`,
      passwordHash: 'dummy_hash_inv_1',
      role: 'platform_admin',
    });
    const userB = await userRepo.createUser({
      username: `inv_usr_b_${unique}`,
      passwordHash: 'dummy_hash_inv_1',
      role: 'platform_admin',
    });
    userIds.push(userA.id, userB.id);

    const compA = await companyRepo.create({
      code: `INA-${unique}`.slice(0, 20),
      nameAr: `شركة المشتريات والفوترة أ ${unique}`,
      createdBy: userA.id,
    });
    const compB = await companyRepo.create({
      code: `INB-${unique}`.slice(0, 20),
      nameAr: `شركة العزل ب ${unique}`,
      createdBy: userB.id,
    });
    companyIds.push(compA.id, compB.id);

    const companyAId = compA.id;
    const companyBId = compB.id;
    const userId = userA.id;

    // 1. Setup GL Accounts and Settings for Company A
    const invAcc = await defaultAccountService.createAccount(
      companyAId,
      { code: `INV-${unique}`.slice(0, 20), nameAr: 'حساب المخزون (اختبار)', accountType: 'asset', isPostable: true },
      userId
    );
    const clrAcc = await defaultAccountService.createAccount(
      companyAId,
      { code: `CLR-${unique}`.slice(0, 20), nameAr: 'المشتريات المعلقة (اختبار)', accountType: 'liability', isPostable: true },
      userId
    );
    const apAcc = await defaultAccountService.createAccount(
      companyAId,
      { code: `AP-${unique}`.slice(0, 20), nameAr: 'حساب الدائنين والموردين (اختبار)', accountType: 'liability', isPostable: true },
      userId
    );

    await defaultCompanySettingsRepository.upsert(
      companyAId,
      {
        inventoryAccountId: invAcc.id,
        purchasesClearingAccountId: clrAcc.id,
        accountsPayableAccountId: apAcc.id,
      },
      userId
    );

    const now = new Date();
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const lastDay = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
    const startOfMonth = `${y}-${m}-01`;
    const endOfMonth = `${y}-${m}-${String(lastDay).padStart(2, '0')}`;

    await defaultPeriodService.createPeriod(
      companyAId,
      { code: `${y}-${m}-CI-${unique}`, startDate: startOfMonth, endDate: endOfMonth },
      userId
    );
    if (m !== '03') {
      await defaultPeriodService.createPeriod(
        companyAId,
        { code: `2026-03-CI-${unique}`, startDate: '2026-03-01', endDate: '2026-03-31' },
        userId
      );
    }

    // Setup Supplier, Warehouse, Item for Company A
    const supplier = await defaultSupplierService.createSupplier(
      companyAId,
      { code: `SUP-${unique}`.slice(0, 20), nameAr: 'مورد التوريدات الرئيسي' },
      userId
    );
    const warehouse = await defaultWarehouseService.createWarehouse(
      companyAId,
      { code: `WH-${unique}`.slice(0, 20), nameAr: 'المستودع الرئيسي' },
      userId
    );
    const item = await defaultItemService.createItem(
      companyAId,
      { code: `ITM-${unique}`.slice(0, 20), nameAr: 'صنف حديد تسليح', uom: 'طن' },
      userId
    );
    await ensureTestCostingProfile(companyAId, [item.id], userId);

    const mkGrn = async (qty: number) => {
      const g = await defaultGrnService.createGrn(companyAId, { supplierId: supplier.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty, unitCost: 50 }] }, userId);
      await defaultGrnService.postGrn(companyAId, g.id, userId);
      return (await defaultGrnService.getGrn(companyAId, g.id)).lines![0].id as string;
    };
    const msgOf = async (fn: () => Promise<unknown>): Promise<string | null> => { try { await fn(); return null; } catch (e: any) { return e instanceof ValidationError ? `V:${e.message}` : `X:${e?.message}`; } };

    const g = await defaultGrnService.createGrn(companyAId, { supplierId: supplier.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty: 6, unitCost: 50 }] }, userId);
    const posted = await defaultGrnService.postGrn(companyAId, g.id, userId);
    const grnNo = (await defaultGrnService.getGrn(companyAId, g.id)).grnNo as string;
    await check('N1: the posted receipt has a document number', Boolean(grnNo && grnNo.length > 0));
    void posted;

    const layers: any[] = await defaultInventoryValuationRepository.listCostLayers(companyAId, { includeExhausted: true });
    const layer = layers.find((l) => l.sourceType === 'GRN' && l.sourceId === g.id);
    await check('N2: the cost layer of that receipt carries the receipt number as sourceNo (not an id)', Boolean(layer) && layer.sourceNo === grnNo);

    const moves: any[] = await defaultInventoryValuationRepository.listValuationMovements(companyAId, {});
    const mv = moves.find((m) => m.sourceType === 'GRN' && m.sourceId === g.id);
    await check('N3: the movement carries sourceNo equal to the receipt number', Boolean(mv) && mv.sourceNo === grnNo);
    const je: any = mv?.journalEntryId ? await defaultJournalRepository.findById(companyAId, mv.journalEntryId) : null;
    await check('N4: the movement journal entry number equals the entry number of its journal entry', Boolean(je?.entryNo) && mv.journalEntryNo === je.entryNo);

    // A source without a number (opening / manual / transfer) gets null, never an id
    const fake: any[] = [{ sourceType: 'WAREHOUSE_TRANSFER', sourceId: g.id, journalEntryId: null }, { sourceType: 'OPENING_VALUATION', sourceId: g.id, journalEntryId: null }];
    await attachDocumentNumbers(executor as any, companyAId, fake);
    await check('N5: types with no document number get sourceNo null and journalEntryNo null', fake.every((r) => r.sourceNo === null && r.journalEntryNo === null));

    // Another company never sees this number
    const other: any[] = [{ sourceType: 'GRN', sourceId: g.id, journalEntryId: mv?.journalEntryId }];
    await attachDocumentNumbers(executor as any, companyBId, other);
    await check('N6: a different company gets no number for this company\'s receipt or entry', other[0].sourceNo === null && other[0].journalEntryNo === null);
  } finally {
    // Cleanup
    const cleanupUrl = process.env.MIGRATION_DATABASE_URL || dbUrl;
    if (cleanupUrl && companyIds.length > 0) {
      console.log('[cleanup] Cleaning up test records...');
      const client = new pg.Client(buildPgConfig(cleanupUrl));
      try {
        await client.connect();
        await client.query('BEGIN');
        await client.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_immutable');
        await client.query('ALTER TABLE journal_entries DISABLE TRIGGER trg_journal_entries_immutability');
        await client.query('ALTER TABLE journal_lines DISABLE TRIGGER trg_journal_lines_immutability');

        await client.query('DELETE FROM purch_supplier_invoice_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM purch_supplier_invoices WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM purch_grn_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM purch_grn WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM purch_po_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM purch_purchase_orders WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM journal_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM journal_entries WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_stock_movements WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_stock_balances WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM company_settings WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM accounting_periods WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM accounting_sequences WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM accounts WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_items WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_warehouses WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM purch_suppliers WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM audit_logs WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM companies WHERE id = ANY($1::uuid[])', [companyIds]);
        if (userIds.length > 0) {
          await client.query('DELETE FROM audit_logs WHERE actor_user_id = ANY($1::uuid[])', [userIds]);
          await client.query('DELETE FROM platform_users WHERE id = ANY($1::uuid[])', [userIds]);
        }
        await client.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_immutable');
        await client.query('ALTER TABLE journal_entries ENABLE TRIGGER trg_journal_entries_immutability');
        await client.query('ALTER TABLE journal_lines ENABLE TRIGGER trg_journal_lines_immutability');
        await client.query('COMMIT');
        console.log('[cleanup] Cleanup completed successfully.');
      } catch (cleanupErr) {
        cleanupFailed = true;
        try {
          await client.query('ROLLBACK');
        } catch {}
        console.error('[cleanup] Failed cleaning up verifyInvDocNo1:', cleanupErr);
      } finally {
        await client.end();
      }
    }
    await closeAllExecutors();
  }

  const { exitCode } = summary();
  if (cleanupFailed) {
    console.error('[cleanup] Cleanup failed. Failing test.');
    process.exit(1);
  }
  process.exit(exitCode);
}

run().catch((err) => {
  console.error('[verifyInvDocNo1] Fatal error:', err);
  process.exit(1);
});
