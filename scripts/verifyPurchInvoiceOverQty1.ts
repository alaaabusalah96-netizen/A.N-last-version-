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
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

console.log('========================================================================');
console.log('=== VERIFYING AN-PURCH-INVOICE-OVERQTY-1 (invoice quantity above received, service level) ===');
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
    batterySrc.includes('scripts/verifyPurchInvoiceOverQty1.ts') &&
    pkgJson?.scripts?.['test:purch-invoice-overqty-1'] === 'tsx scripts/verifyPurchInvoiceOverQty1.ts';
  await check('O0: verifyPurchInvoiceOverQty1.ts registered in runFoundationBattery.ts and package.json', regOk);

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    blocked('DATABASE_URL is not set. AN-PURCH-INVOICE-1 tests are BLOCKED.');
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
    blocked('Unable to connect to database executor. AN-PURCH-INVOICE-1 tests are BLOCKED.');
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

    // O1: the SERVICE (not the screen) refuses a draft above the received quantity, with a clear message
    const g1 = await mkGrn(6);
    const o1 = await msgOf(() => defaultInvoiceService.createInvoice(companyAId, { supplierId: supplier.id, supplierInvoiceNo: 'OQ-1', invoiceDate: '2026-03-01', lines: [{ grnLineId: g1, qty: 7, unitCost: 50 }] }, userId));
    await check('O1: createInvoice refuses qty 7 against a receipt of 6 (ValidationError, message names the remaining 6)', Boolean(o1 && o1.startsWith('V:') && o1.includes('6')));
    const draftsAfter = await defaultInvoiceService.getOutstandingLines(companyAId, supplier.id);
    await check('O2: refusal changed nothing, remaining is still 6', draftsAfter.some((l: any) => Number(l.remainingQty) === 6));

    // O3: two drafts of 4 each pass at creation (6 remaining each); posting the second must be refused at post time
    const d1 = await defaultInvoiceService.createInvoice(companyAId, { supplierId: supplier.id, supplierInvoiceNo: 'OQ-2', invoiceDate: '2026-03-01', lines: [{ grnLineId: g1, qty: 4, unitCost: 50 }] }, userId);
    const d2 = await defaultInvoiceService.createInvoice(companyAId, { supplierId: supplier.id, supplierInvoiceNo: 'OQ-3', invoiceDate: '2026-03-01', lines: [{ grnLineId: g1, qty: 4, unitCost: 50 }] }, userId);
    const p1 = await msgOf(() => defaultInvoiceService.postInvoice(companyAId, d1.id, userId));
    await check('O3: first draft of 4 posts', p1 === null);
    const p2 = await msgOf(() => defaultInvoiceService.postInvoice(companyAId, d2.id, userId));
    await check('O4: second draft of 4 is refused at post (only 2 left), ValidationError naming the remaining 2', Boolean(p2 && p2.startsWith('V:') && p2.includes('2')));
    const after = await defaultInvoiceService.getOutstandingLines(companyAId, supplier.id);
    await check('O5: remaining quantity is exactly 2 after the refusal', after.some((l: any) => Number(l.remainingQty) === 2));
    const inv2 = await defaultInvoiceService.getInvoice(companyAId, d2.id);
    await check('O6: the refused draft stays a draft with no journal entry', inv2.status === 'draft' && !inv2.journalEntryId);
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
        console.error('[cleanup] Failed cleaning up verifyPurchInvoiceOverQty1:', cleanupErr);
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
  console.error('[verifyPurchInvoiceOverQty1] Fatal error:', err);
  process.exit(1);
});
