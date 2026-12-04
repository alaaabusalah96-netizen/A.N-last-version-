import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { ValidationError } from '../src/server/http/errors.js';
import { computeOutstandingRemaining } from '../src/server/sales/salesInvoiceRepository.js';

import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
import { defaultSupplierService } from '../src/server/purchasing/supplierService.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultGrnService } from '../src/server/purchasing/grnService.js';
import { defaultCustomerService } from '../src/server/sales/customerService.js';
import { defaultSalesInvoiceService } from '../src/server/sales/salesInvoiceService.js';
import { defaultSalesCollectionService } from '../src/server/sales/salesCollectionService.js';
import { defaultCustomerStatementService } from '../src/server/sales/customerStatementService.js';
import { defaultArAgingService } from '../src/server/sales/arAgingService.js';
import { defaultCashRegisterService } from '../src/server/cash/cashRegisterService.js';
import { defaultAdjustmentNoteService } from '../src/server/adjustments/adjustmentNoteService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

console.log('============================================================================');
console.log('=== VERIFYING 5c: CUSTOMER ADJUSTMENT NOTES IN AR CONSUMERS               ===');
console.log('============================================================================');

function assertLoopbackUrl(raw: string, varName: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${varName} is invalid URL format`);
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error(`${varName} host '${parsed.hostname}' is not loopback. Refusing destructive test run.`);
  }
  return parsed;
}

const srcOf = (rootDir: string, rel: string) => fs.readFileSync(path.join(rootDir, rel), 'utf8');

async function expectValidationError(fn: () => Promise<unknown>, needle: string): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    if (err instanceof ValidationError && String(err.message).includes(needle)) return err.message;
    return `unexpected error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

async function run() {
  const rootDir = process.cwd();

  // S0: Registration check
  const batterySrc = srcOf(rootDir, 'scripts/runFoundationBattery.ts');
  const pkgJson = JSON.parse(srcOf(rootDir, 'package.json'));
  await check(
    'S0: verifyArAdjustmentNotes1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifyArAdjustmentNotes1.ts') &&
      pkgJson?.scripts?.['test:ar-adjustment-notes-1'] === 'tsx scripts/verifyArAdjustmentNotes1.ts'
  );

  // S1: every AR consumer of an invoice balance reads posted customer adjustment notes
  const consumers: Array<{ file: string; block: string; label: string }> = [
    { file: 'src/server/sales/salesInvoiceRepository.ts', block: 'listOutstandingInvoices', label: 'outstanding invoices' },
    { file: 'src/server/sales/customerStatementService.ts', block: 'MOVEMENTS_SQL', label: 'customer statement' },
    { file: 'src/server/sales/salesCollectionService.ts', block: 'loadInvoiceBalances', label: 'collection allocation guard' },
    { file: 'src/server/sales/arAgingService.ts', block: 'getAgingReport', label: 'AR aging' },
  ];
  for (const c of consumers) {
    const src = srcOf(rootDir, c.file);
    const start = src.indexOf(c.block);
    const block = start >= 0 ? src.slice(start, start + 12000) : '';
    await check(
      `S1: ${c.label} nets posted customer adjustment notes`,
      block.includes('FROM adjustment_notes') && block.includes("party_type = 'customer'") && block.includes("status = 'posted'")
    );
  }
  {
    const inv = srcOf(rootDir, 'src/server/sales/salesInvoiceService.ts');
    const block = inv.slice(inv.indexOf('Customer credit limit'), inv.indexOf('تجاوز حد الائتمان'));
    await check(
      'S1: the credit-limit exposure nets posted customer adjustment notes',
      block.includes('FROM adjustment_notes') && block.includes('COALESCE(adj.total, 0)')
    );
  }

  // S2: the shared balance rule, independent of any database
  const arithmeticOk =
    computeOutstandingRemaining('1000.00', '0', '0', '0') === 1000 &&
    computeOutstandingRemaining('1000.00', '0', '0', '-100.00') === 900 &&
    computeOutstandingRemaining('1000.00', '0', '0', '50.00') === 1050 &&
    computeOutstandingRemaining('1000.00', '300.00', '100.00', '-50.00') === 550 &&
    computeOutstandingRemaining('100.00', '0', '0', '-150.00') === 0;
  await check('S2: computeOutstandingRemaining applies the note direction and clamps at zero', arithmeticOk);

  // Live DB proof
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    blocked('DATABASE_URL is not set. Live AR adjustment note verification is BLOCKED.');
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

  const unique = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const companyIds: string[] = [];
  const userIds: string[] = [];
  let cleanupFailed = false;
  const adminPoolUrl = process.env.MIGRATION_DATABASE_URL || dbUrl;

  try {
    const companyRepo = new CompanyRepository();
    const userRepo = new UserRepository();
    const user = await userRepo.createUser({
      username: `ar_adj_usr_${unique}`,
      passwordHash: 'dummy_hash_ar_adj_1',
      role: 'platform_admin',
    });
    userIds.push(user.id);

    const comp = await companyRepo.create({
      code: `ARJ-${unique}`.slice(0, 20),
      nameAr: `شركة اختبار إشعارات العملاء ${unique}`,
      createdBy: user.id,
    });
    companyIds.push(comp.id);
    const companyId = comp.id;

    const arAcc = await defaultAccountService.createAccount(companyId, { code: `AR-${unique}`.slice(0, 20), nameAr: 'العملاء', accountType: 'asset', isPostable: true }, user.id);
    const invAcc = await defaultAccountService.createAccount(companyId, { code: `INV-${unique}`.slice(0, 20), nameAr: 'المخزون', accountType: 'asset', isPostable: true }, user.id);
    const clrAcc = await defaultAccountService.createAccount(companyId, { code: `CLR-${unique}`.slice(0, 20), nameAr: 'مشتريات معلقة', accountType: 'liability', isPostable: true }, user.id);
    const revAcc = await defaultAccountService.createAccount(companyId, { code: `REV-${unique}`.slice(0, 20), nameAr: 'إيراد المبيعات', accountType: 'revenue', isPostable: true }, user.id);
    const cogsAcc = await defaultAccountService.createAccount(companyId, { code: `COGS-${unique}`.slice(0, 20), nameAr: 'تكلفة البضاعة المباعة', accountType: 'expense', isPostable: true }, user.id);
    const cashAcc = await defaultAccountService.createAccount(companyId, { code: `CSH-${unique}`.slice(0, 20), nameAr: 'الصندوق', accountType: 'asset', isPostable: true }, user.id);
    const eqAcc = await defaultAccountService.createAccount(companyId, { code: `EQ-${unique}`.slice(0, 20), nameAr: 'رأس المال', accountType: 'equity', isPostable: true }, user.id);

    await defaultCompanySettingsRepository.upsert(
      companyId,
      { inventoryAccountId: invAcc.id, purchasesClearingAccountId: clrAcc.id },
      user.id
    );
    const setupClient = new pg.Client(buildPgConfig(adminPoolUrl, process.env));
    await setupClient.connect();
    try {
      await setupClient.query(
        `UPDATE company_settings
            SET accounts_receivable_account_id = $2, sales_revenue_account_id = $3, cogs_account_id = $4,
                sales_returns_account_id = $3
          WHERE company_id = $1`,
        [companyId, arAcc.id, revAcc.id, cogsAcc.id]
      );
    } finally {
      await setupClient.end();
    }

    const now = new Date();
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const lastDay = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
    await defaultPeriodService.createPeriod(
      companyId,
      { code: `${y}-${m}-ARJ-${unique}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(lastDay).padStart(2, '0')}` },
      user.id
    );

    const register = await defaultCashRegisterService.createRegister(
      companyId,
      { code: `REG-${unique}`.slice(0, 20), nameAr: 'صندوق التحصيل', glAccountId: cashAcc.id, openingBalance: 0, openingOffsetAccountId: eqAcc.id },
      user.id
    );
    const warehouse = await defaultWarehouseService.createWarehouse(companyId, { code: `WH-${unique}`.slice(0, 20), nameAr: 'مخزن الإشعارات' }, user.id);
    const item = await defaultItemService.createItem(companyId, { code: `ITM-${unique}`.slice(0, 20), nameAr: 'صنف الإشعارات', uom: 'قطعة' }, user.id);
    await ensureTestCostingProfile(companyId, [item.id], user.id);
    const customer = await defaultCustomerService.createCustomer(companyId, { code: `CST-${unique}`.slice(0, 20), nameAr: 'عميل الإشعارات' }, user.id);
    const supplier = await defaultSupplierService.createSupplier(companyId, { code: `SUP-${unique}`.slice(0, 20), nameAr: 'مورد الإشعارات' }, user.id);

    // Stock first so a direct invoice can post cost.
    const grn = await defaultGrnService.createGrn(
      companyId,
      { supplierId: supplier.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty: 10, unitCost: 100 }] },
      user.id
    );
    await defaultGrnService.postGrn(companyId, grn.id, user.id);

    // Invoice: 10 x 100 = 1000.00
    const invoice = await defaultSalesInvoiceService.createInvoice(
      companyId,
      { customerId: customer.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty: 10, unitPrice: 100, taxRate: 0 }] },
      user.id
    );
    await defaultSalesInvoiceService.postInvoice(companyId, invoice.id, user.id);

    const outstandingOf = async (): Promise<number> => {
      const rows = await defaultSalesInvoiceService.listOutstandingInvoices(companyId, customer.id);
      const row = rows.find((r: any) => r.invoiceId === invoice.id);
      return row ? Number(row.remainingOpenAmount) : 0;
    };
    const statementClosing = async (): Promise<{ closing: number; types: string[] }> => {
      const st = await defaultCustomerStatementService.getStatement(companyId, customer.id);
      return { closing: Number(st.closingBalance), types: st.lines.map((l) => l.type) };
    };
    const agingNet = async (): Promise<number> => {
      const rep = await defaultArAgingService.getAgingReport(companyId);
      const cust = rep.customerSummaries.find((c: any) => c.customerId === customer.id);
      return cust ? Number(cust.netBalance) : 0;
    };

    // D1: baseline - the posted invoice alone
    const d1 = { outstanding: await outstandingOf(), statement: await statementClosing(), aging: await agingNet() };
    await check(
      'D1: baseline invoice 1000.00 shows 1000.00 in the outstanding list, the statement and the aging report',
      d1.outstanding === 1000 && d1.statement.closing === 1000 && d1.aging === 1000,
      `outstanding=${d1.outstanding} statement=${d1.statement.closing} aging=${d1.aging}`
    );

    // D2: a posted decrease note of 100 must reduce all three to 900
    const dec = await defaultAdjustmentNoteService.createDraft(
      companyId,
      { direction: 'decrease', partyType: 'customer', invoiceId: invoice.id, netAmount: 100, taxAmount: 0, reason: 'تصحيح سعر البيع' },
      user.id
    );
    await defaultAdjustmentNoteService.post(companyId, dec.id, user.id);
    const d2 = { outstanding: await outstandingOf(), statement: await statementClosing(), aging: await agingNet() };
    await check(
      'D2: a posted decrease note of 100.00 reduces the invoice to 900.00 in all three consumers',
      d2.outstanding === 900 && d2.statement.closing === 900 && d2.aging === 900,
      `outstanding=${d2.outstanding} statement=${d2.statement.closing} aging=${d2.aging}`
    );
    await check(
      'D2b: the customer statement lists the note as its own movement',
      d2.statement.types.includes('adjustment_decrease'),
      d2.statement.types.join(',')
    );

    // D3: a posted increase note of 50 must raise all three to 950
    const inc = await defaultAdjustmentNoteService.createDraft(
      companyId,
      { direction: 'increase', partyType: 'customer', invoiceId: invoice.id, netAmount: 50, taxAmount: 0, reason: 'إضافة فرق سعر' },
      user.id
    );
    await defaultAdjustmentNoteService.post(companyId, inc.id, user.id);
    const d3 = { outstanding: await outstandingOf(), statement: await statementClosing(), aging: await agingNet() };
    await check(
      'D3: a posted increase note of 50.00 raises the invoice to 950.00 in all three consumers',
      d3.outstanding === 950 && d3.statement.closing === 950 && d3.aging === 950,
      `outstanding=${d3.outstanding} statement=${d3.statement.closing} aging=${d3.aging}`
    );

    // D4: a draft note is not a movement yet
    await defaultAdjustmentNoteService.createDraft(
      companyId,
      { direction: 'decrease', partyType: 'customer', invoiceId: invoice.id, netAmount: 200, taxAmount: 0, reason: 'مسودة لم تُرحّل' },
      user.id
    );
    const d4 = { outstanding: await outstandingOf(), statement: await statementClosing(), aging: await agingNet() };
    await check(
      'D4: a draft note of 200.00 does not move any consumer (still 950.00)',
      d4.outstanding === 950 && d4.statement.closing === 950 && d4.aging === 950,
      `outstanding=${d4.outstanding} statement=${d4.statement.closing} aging=${d4.aging}`
    );

    // D5: the collection guard uses the same balance: 951 is refused, 950 is accepted
    const overMsg = await expectValidationError(
      () =>
        defaultSalesCollectionService.createCollection(
          companyId,
          { customerId: customer.id, registerId: register.id, lines: [{ invoiceId: invoice.id, amount: 951 }] } as any,
          user.id
        ),
      '950.00'
    );
    await check(
      'D5: a collection of 951.00 against the 950.00 balance is refused with the correct open amount',
      overMsg !== null && overMsg.includes('950.00'),
      overMsg ?? 'no error thrown'
    );
    const okCollection = await defaultSalesCollectionService.createCollection(
      companyId,
      { customerId: customer.id, registerId: register.id, lines: [{ invoiceId: invoice.id, amount: 950 }] } as any,
      user.id
    );
    await check('D5b: a collection of exactly 950.00 is accepted', !!okCollection.id);

    // D6: the credit-limit exposure nets the notes too (950 open + 20 new = 970 against a 960 limit)
    await defaultCustomerService.updateCustomer(companyId, customer.id, { creditLimit: 960 } as any, user.id);
    const second = await defaultSalesInvoiceService.createInvoice(
      companyId,
      { customerId: customer.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty: 1, unitPrice: 20, taxRate: 0 }] },
      user.id
    );
    const limitMsg = await expectValidationError(() => defaultSalesInvoiceService.postInvoice(companyId, second.id, user.id), 'حد الائتمان');
    await check(
      'D6: the credit-limit check reports the note-adjusted open balance (950.00)',
      limitMsg !== null && limitMsg.includes('950.00'),
      limitMsg ?? 'no error thrown'
    );
  } finally {
    if (companyIds.length > 0) {
      const client = new pg.Client(buildPgConfig(adminPoolUrl, process.env));
      try {
        await client.connect();
        await client.query('BEGIN');
        await client.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_immutable');
        await client.query('ALTER TABLE journal_entries DISABLE TRIGGER trg_journal_entries_immutability');
        await client.query('ALTER TABLE journal_lines DISABLE TRIGGER trg_journal_lines_immutability');
        await client.query('ALTER TABLE adjustment_notes DISABLE TRIGGER trg_adjustment_notes_posted_guard');
        await client.query('DELETE FROM adjustment_notes WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_collections WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_sales_cogs_reversals WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_sales_cogs_links WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_return_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_returns WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_invoice_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_invoices WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_delivery_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_delivery_notes WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_customers WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM cash_registers WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_cost_allocations WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_cost_adjustments WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_ma_source_events WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_ma_source_balances WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_cost_layers WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_valuation_movements WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_valuation_balances WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_item_costing_profiles WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_costing_profiles WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM purch_grn_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM purch_grn WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM purch_suppliers WHERE company_id = ANY($1::uuid[])', [companyIds]);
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
        await client.query('DELETE FROM org_units WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM audit_logs WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM companies WHERE id = ANY($1::uuid[])', [companyIds]);
        if (userIds.length > 0) {
          await client.query('DELETE FROM audit_logs WHERE actor_user_id = ANY($1::uuid[])', [userIds]);
          await client.query('DELETE FROM platform_users WHERE id = ANY($1::uuid[])', [userIds]);
        }
        await client.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_immutable');
        await client.query('ALTER TABLE journal_entries ENABLE TRIGGER trg_journal_entries_immutability');
        await client.query('ALTER TABLE journal_lines ENABLE TRIGGER trg_journal_lines_immutability');
        await client.query('ALTER TABLE adjustment_notes ENABLE TRIGGER trg_adjustment_notes_posted_guard');
        await client.query('COMMIT');
      } catch (cleanupErr) {
        cleanupFailed = true;
        try {
          await client.query('ROLLBACK');
        } catch (rbErr) {
          console.error('[cleanup] Rollback failed:', rbErr);
        }
        console.error('[cleanup] Failed cleaning up verifyArAdjustmentNotes1:', cleanupErr);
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

run().catch((err) => {
  console.error('[verifyArAdjustmentNotes1] Fatal error:', err);
  process.exit(1);
});
