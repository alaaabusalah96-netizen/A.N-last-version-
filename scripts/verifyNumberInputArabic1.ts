import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { ValidationError } from '../src/server/http/errors.js';
import { coerceNumericField, normalizeNumericFields, parseNumericInput } from '../src/lib/numberInput.js';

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
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

console.log('============================================================================');
console.log('=== VERIFYING 5د: ARABIC NUMERIC INPUT (FORM + SERVER + API)              ===');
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

function sourceOf(rootDir: string, rel: string): string {
  return fs.readFileSync(path.join(rootDir, rel), 'utf8');
}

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
  const batterySrc = sourceOf(rootDir, 'scripts/runFoundationBattery.ts');
  const pkgJson = JSON.parse(sourceOf(rootDir, 'package.json'));
  await check(
    'S0: verifyNumberInputArabic1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifyNumberInputArabic1.ts') &&
      pkgJson?.scripts?.['test:number-input-arabic-1'] === 'tsx scripts/verifyNumberInputArabic1.ts'
  );

  // S1: every document create path normalises its money and quantity fields through the one shared helper
  const servicePaths = [
    'src/server/sales/salesInvoiceService.ts',
    'src/server/sales/salesDeliveryService.ts',
    'src/server/sales/salesReturnService.ts',
    'src/server/purchasing/grnService.ts',
    'src/server/purchasing/purchReturnService.ts',
  ];
  const serviceSources = servicePaths.map((p) => ({ p, src: sourceOf(rootDir, p) }));
  await check(
    'S1: the five sales/purchasing create paths call normalizeNumericFields(input.lines) from the shared helper',
    serviceSources.every(
      ({ src }) => src.includes("from '../../lib/numberInput.js'") && src.includes('normalizeNumericFields(input.lines)')
    ),
    serviceSources.filter(({ src }) => !(src.includes('normalizeNumericFields(input.lines)'))).map(({ p }) => p).join(', ') ||
      undefined
  );

  // S2: the helper's rules, independently of any database
  const helperOk =
    coerceNumericField('١٢٥') === 125 &&
    coerceNumericField('١٢٫٥') === 12.5 &&
    coerceNumericField('١٬٢٥٠٫٧٥') === 1250.75 &&
    coerceNumericField('1,250') === 1250 &&
    coerceNumericField('12,5') === 12.5 &&
    coerceNumericField('') === null &&
    coerceNumericField('abc') === null &&
    coerceNumericField('٠') === 0 &&
    coerceNumericField('0') === 0 &&
    parseNumericInput('٣') === 3;
  await check('S2: coerceNumericField reads Arabic digits and returns null (never 0) for empty input', helperOk);

  const lines: Array<Record<string, unknown>> = [
    { itemId: 'I-1', qty: '٣', unitPrice: '١٢٥', taxRate: '١٤', discountRate: '٠', memo: '١٢٥' },
    { itemId: 'I-2', qty: '1', unitPrice: '', taxRate: 0 },
  ];
  normalizeNumericFields(lines);
  await check(
    'S3: normalizeNumericFields rewrites money/quantity fields and leaves an empty price empty',
    lines[0].qty === 3 &&
      lines[0].unitPrice === 125 &&
      lines[0].taxRate === 14 &&
      lines[0].discountRate === 0 &&
      lines[0].memo === '١٢٥' &&
      lines[1].unitPrice === ''
  );

  // S4: the forms no longer use type="number" for money or quantity, and no handler falls back to a silent zero
  const salesUi = sourceOf(rootDir, 'src/components/sales/SalesWorkspace.tsx');
  const purchUi = sourceOf(rootDir, 'src/components/purchasing/PurchasingWorkspace.tsx');
  const uiOk =
    salesUi.includes("from '../../lib/numberInput.js'") &&
    purchUi.includes("from '../../lib/numberInput.js'") &&
    salesUi.includes('parseNumericInput(e.target.value)') &&
    purchUi.includes('parseNumericInput(e.target.value)') &&
    !salesUi.includes('updated[idx].unitPrice = parseFloat(e.target.value) || 0') &&
    !salesUi.includes('updated[idx].qty = parseFloat(e.target.value) || 0') &&
    !purchUi.includes('const val = parseFloat(e.target.value) || 0');
  await check('S4: money/quantity inputs in both workspaces are text+decimal and never fall back to a silent zero', uiOk);

  // S5: phase 2 - the inventory money/quantity inputs share the same rule (Arabic digits typed into
  // a `type=number` field are dropped by the browser and saved as a silent zero).
  const phase2 = [
    'src/components/inventory/InventoryWorkspace.tsx',
    'src/components/inventory/StockDocumentModal.tsx',
    'src/components/inventory/NrvPanel.tsx',
    'src/components/inventory/StocktakePanel.tsx',
    'src/components/inventory/InventoryValuationPanel.tsx',
    'src/components/inventory/GroupTransfersPanel.tsx',
    'src/components/cash/CashCustodyWorkspace.tsx',
    'src/components/fleet/FleetDriverPortal.tsx',
    'src/components/fleet/FleetExpensesPanel.tsx',
    'src/components/fleet/FleetMaintenancePanel.tsx',
    'src/components/fleet/FleetTripsPanel.tsx',
    'src/components/fleet/FleetWorkspace.tsx',
    // Phase 3: the remaining money/quantity/rate fields outside inventory, cash and fleet.
    'src/components/purchasing/PurchasingWorkspace.tsx',
    'src/components/sales/SalesWorkspace.tsx',
    'src/components/sales/SalesDocumentsPanel.tsx',
    'src/components/sales/SalesReturnsPanel.tsx',
    'src/components/sales/TaxCodesPanel.tsx',
    'src/components/accounting/JournalWorkspace.tsx',
    'src/components/accounting/BankingReconcilePanel.tsx',
    'src/components/adjustments/AdjustmentNotesPanel.tsx',
    'src/components/companies/CompanySettingsPanel.tsx',
    'src/components/customization/DynamicFieldGroup.tsx',
  ].map((f) => sourceOf(rootDir, f));
  const phase2Ok =
    phase2.every((src) => !src.includes('type="number"')) &&
    phase2.every((src) => src.includes("from '../../lib/numberInput.js'")) &&
    phase2.every((src) => /(?:normalizeNumericInput|parseNumericInput)\(e\.target\.value\)/.test(src));
  await check('S5: every money/quantity/rate input (inventory, cash, fleet, sales, purchasing, accounting, adjustments, settings, custom fields) is text+decimal through the shared helper (static contract, not behavioural proof)', phase2Ok);

  // Live DB proof
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    blocked('DATABASE_URL is not set. Live Arabic numeric input verification is BLOCKED.');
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
      username: `num_usr_${unique}`,
      passwordHash: 'dummy_hash_num_1',
      role: 'platform_admin',
    });
    userIds.push(user.id);

    const comp = await companyRepo.create({
      code: `NUM-${unique}`.slice(0, 20),
      nameAr: `شركة اختبار الأرقام العربية ${unique}`,
      createdBy: user.id,
    });
    companyIds.push(comp.id);
    const companyId = comp.id;

    const arAcc = await defaultAccountService.createAccount(companyId, { code: `AR-${unique}`.slice(0, 20), nameAr: 'العملاء', accountType: 'asset', isPostable: true }, user.id);
    const invAcc = await defaultAccountService.createAccount(companyId, { code: `INV-${unique}`.slice(0, 20), nameAr: 'المخزون', accountType: 'asset', isPostable: true }, user.id);
    const clrAcc = await defaultAccountService.createAccount(companyId, { code: `CLR-${unique}`.slice(0, 20), nameAr: 'مشتريات معلقة', accountType: 'liability', isPostable: true }, user.id);
    const revAcc = await defaultAccountService.createAccount(companyId, { code: `REV-${unique}`.slice(0, 20), nameAr: 'إيراد المبيعات', accountType: 'revenue', isPostable: true }, user.id);
    const cogsAcc = await defaultAccountService.createAccount(companyId, { code: `COGS-${unique}`.slice(0, 20), nameAr: 'تكلفة البضاعة المباعة', accountType: 'expense', isPostable: true }, user.id);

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
            SET accounts_receivable_account_id = $2, sales_revenue_account_id = $3, cogs_account_id = $4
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
      { code: `${y}-${m}-NUM-${unique}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(lastDay).padStart(2, '0')}` },
      user.id
    );

    const warehouse = await defaultWarehouseService.createWarehouse(companyId, { code: `WH-${unique}`.slice(0, 20), nameAr: 'مخزن الأرقام', }, user.id);
    const item = await defaultItemService.createItem(companyId, { code: `ITM-${unique}`.slice(0, 20), nameAr: 'صنف الأرقام', uom: 'قطعة' }, user.id);
    await ensureTestCostingProfile(companyId, [item.id], user.id);
    const customer = await defaultCustomerService.createCustomer(companyId, { code: `CST-${unique}`.slice(0, 20), nameAr: 'عميل الأرقام' }, user.id);
    const supplier = await defaultSupplierService.createSupplier(companyId, { code: `SUP-${unique}`.slice(0, 20), nameAr: 'مورد الأرقام' }, user.id);

    const client = new pg.Client(buildPgConfig(adminPoolUrl, process.env));
    await client.connect();
    try {
      // D1: an Arabic-Indic price and quantity posted through the service reach the stored line as numbers
      const inv = await defaultSalesInvoiceService.createInvoice(
        companyId,
        { customerId: customer.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty: '٣', unitPrice: '١٢٥', taxRate: '٠' }] as any },
        user.id
      );
      const lineRow = await client.query<{ qty: string; unit_price: string; total_amount: string }>(
        `SELECT sil.qty::text AS qty, sil.unit_price::text AS unit_price, si.total_amount::text AS total_amount
           FROM sales_invoice_lines sil
           JOIN sales_invoices si ON si.id = sil.invoice_id AND si.company_id = sil.company_id
          WHERE sil.company_id = $1 AND sil.invoice_id = $2
          ORDER BY sil.line_no
          LIMIT 1`,
        [companyId, inv.id]
      );
      // 3 units x 125 = 375, derived from the posting rules and not from the code's own output
      await check(
        'D1: an Arabic-Indic price and quantity are stored as numbers (3 x 125 = 375.00)',
        Number(lineRow.rows[0]?.qty) === 3 &&
          Number(lineRow.rows[0]?.unit_price) === 125 &&
          Number(lineRow.rows[0]?.total_amount) === 375,
        `qty=${lineRow.rows[0]?.qty} price=${lineRow.rows[0]?.unit_price} total=${lineRow.rows[0]?.total_amount}`
      );

      // D2: an empty price is rejected with the Arabic line message, never saved as zero
      const emptyPriceMsg = await expectValidationError(
        () =>
          defaultSalesInvoiceService.createInvoice(
            companyId,
            { customerId: customer.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty: 1, unitPrice: '' }] as any },
            user.id
          ),
        'سعر الوحدة'
      );
      await check('D2: an empty price is rejected with an Arabic message instead of becoming zero', emptyPriceMsg !== null && emptyPriceMsg.includes('سعر الوحدة'), emptyPriceMsg ?? 'no error thrown');

      // D3: an omitted price is rejected too (missing is not zero)
      const missingPriceMsg = await expectValidationError(
        () =>
          defaultSalesInvoiceService.createInvoice(
            companyId,
            { customerId: customer.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty: 1 }] as any },
            user.id
          ),
        'سعر الوحدة'
      );
      await check('D3: a missing price is rejected, not silently treated as zero', missingPriceMsg !== null && missingPriceMsg.includes('سعر الوحدة'), missingPriceMsg ?? 'no error thrown');

      // D4: a deliberate zero price is legitimate and passes
      const zeroInv = await defaultSalesInvoiceService.createInvoice(
        companyId,
        { customerId: customer.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty: '٢', unitPrice: '٠' }] as any },
        user.id
      );
      const zeroRow = await client.query<{ total_amount: string }>(
        `SELECT total_amount::text AS total_amount FROM sales_invoices WHERE company_id = $1 AND id = $2`,
        [companyId, zeroInv.id]
      );
      await check('D4: a deliberate zero price is accepted (total 0.00)', Number(zeroRow.rows[0]?.total_amount) === 0, `total=${zeroRow.rows[0]?.total_amount}`);

      // D5: an Arabic quantity that is empty is rejected, and an Arabic zero quantity is rejected by the qty rule
      const emptyQtyMsg = await expectValidationError(
        () =>
          defaultSalesInvoiceService.createInvoice(
            companyId,
            { customerId: customer.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty: '', unitPrice: 10 }] as any },
            user.id
          ),
        'الكمية'
      );
      await check('D5: an empty quantity is rejected with the Arabic quantity message', emptyQtyMsg !== null && emptyQtyMsg.includes('الكمية'), emptyQtyMsg ?? 'no error thrown');

      // D6: the purchasing side reads an Arabic cost the same way
      const grn = await defaultGrnService.createGrn(
        companyId,
        { supplierId: supplier.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty: '٤', unitCost: '١٢٫٥' }] as any },
        user.id
      );
      const grnRow = await client.query<{ qty: string; unit_cost: string }>(
        `SELECT qty::text AS qty, unit_cost::text AS unit_cost
           FROM purch_grn_lines WHERE company_id = $1 AND grn_id = $2 ORDER BY line_no LIMIT 1`,
        [companyId, grn.id]
      );
      await check(
        'D6: an Arabic-Indic unit cost in a GRN is stored as 12.5 with quantity 4',
        Number(grnRow.rows[0]?.qty) === 4 && Number(grnRow.rows[0]?.unit_cost) === 12.5,
        `qty=${grnRow.rows[0]?.qty} cost=${grnRow.rows[0]?.unit_cost}`
      );
    } finally {
      await client.end();
    }
  } finally {
    if (companyIds.length > 0) {
      const client = new pg.Client(buildPgConfig(adminPoolUrl, process.env));
      try {
        await client.connect();
        await client.query('BEGIN');
        await client.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_immutable');
        await client.query('ALTER TABLE journal_entries DISABLE TRIGGER trg_journal_entries_immutability');
        await client.query('ALTER TABLE journal_lines DISABLE TRIGGER trg_journal_lines_immutability');
        await client.query('DELETE FROM inv_sales_cogs_reversals WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_sales_cogs_links WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_invoice_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_invoices WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_customers WHERE company_id = ANY($1::uuid[])', [companyIds]);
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
        await client.query('COMMIT');
      } catch (cleanupErr) {
        cleanupFailed = true;
        try {
          await client.query('ROLLBACK');
        } catch (rbErr) {
          console.error('[cleanup] Rollback failed:', rbErr);
        }
        console.error('[cleanup] Failed cleaning up verifyNumberInputArabic1:', cleanupErr);
      } finally {
        await client.end();
      }
    }
    await closeAllExecutors();
  }

  const { exitCode } = summary();
  if (cleanupFailed) {
    process.exit(1);
  }
  process.exit(exitCode);
}

run().catch((err) => {
  console.error('[verifyNumberInputArabic1] Fatal error:', err);
  process.exit(1);
});
