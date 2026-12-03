import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { ValidationError } from '../src/server/http/errors.js';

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
import { defaultSalesDeliveryService } from '../src/server/sales/salesDeliveryService.js';
import { defaultSalesInvoiceService } from '../src/server/sales/salesInvoiceService.js';
import { defaultSalesReturnService } from '../src/server/sales/salesReturnService.js';
import { defaultOrgUnitService } from '../src/server/org/orgUnitService.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';
import { getBusinessDateToday, DEFAULT_BUSINESS_TIMEZONE } from '../src/server/lib/calendarDate.js';

console.log('============================================================================');
console.log('=== VERIFYING QA-M3-02: DIRECT INVOICE STOCK + COGS (PG)           ===');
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

async function run() {
  const rootDir = process.cwd();

  // S0: registration
  const batterySrc = fs.readFileSync(path.join(rootDir, 'scripts/runFoundationBattery.ts'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  await check(
    'S0: verifySalesDirectInvoiceStock1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifySalesDirectInvoiceStock1.ts') &&
      pkgJson?.scripts?.['test:sales-direct-invoice-stock-1'] === 'tsx scripts/verifySalesDirectInvoiceStock1.ts'
  );

  // S1: static source checks
  const invSvcSrc = fs.readFileSync(path.join(rootDir, 'src/server/sales/salesInvoiceService.ts'), 'utf8');
  await check(
    'S1: postInvoice creates and posts a delivery for stock lines without a delivery line',
    invSvcSrc.includes('linkLineToDelivery') && invSvcSrc.includes('createDelivery') && invSvcSrc.includes('postDelivery')
  );

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    blocked('DATABASE_URL not set - skipping live PostgreSQL branch-inheritance tests');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  assertLoopbackUrl(dbUrl, 'DATABASE_URL');

  const unique = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const companyIds: string[] = [];
  const userIds: string[] = [];
  let cleanupFailed = false;

  try {
    const companyRepo = new CompanyRepository();
    const userRepo = new UserRepository();

    const user = await userRepo.createUser({
      username: `srb_usr_${unique}`,
      passwordHash: 'dummy_hash_srb_1',
      role: 'platform_admin',
    });
    userIds.push(user.id);

    const comp = await companyRepo.create({
      code: `SRB-${unique}`.slice(0, 20),
      nameAr: `شركة اختبار فرع المرتجع ${unique}`,
      createdBy: user.id,
    });
    companyIds.push(comp.id);
    const companyId = comp.id;

    const arAcc = await defaultAccountService.createAccount(companyId, { code: '1200', nameAr: 'العملاء', accountType: 'asset', isPostable: true }, user.id);
    const invAcc = await defaultAccountService.createAccount(companyId, { code: '1130', nameAr: 'المخزون', accountType: 'asset', isPostable: true }, user.id);
    const clrAcc = await defaultAccountService.createAccount(companyId, { code: '2120', nameAr: 'مشتريات معلقة', accountType: 'liability', isPostable: true }, user.id);
    const revAcc = await defaultAccountService.createAccount(companyId, { code: '4100', nameAr: 'إيراد المبيعات', accountType: 'revenue', isPostable: true }, user.id);
    const cogsAcc = await defaultAccountService.createAccount(companyId, { code: '5110', nameAr: 'تكلفة البضاعة المباعة', accountType: 'expense', isPostable: true }, user.id);

    await defaultCompanySettingsRepository.upsert(
      companyId,
      { inventoryAccountId: invAcc.id, purchasesClearingAccountId: clrAcc.id },
      user.id
    );
    const adminPoolUrl = process.env.MIGRATION_DATABASE_URL || dbUrl;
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
      { code: `${y}-${m}-SRB-${unique}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(lastDay).padStart(2, '0')}` },
      user.id
    );

    // Two branches; the sale happens on ALX, the return is keyed to CAI's warehouse
    const unitAlx = await defaultOrgUnitService.createUnit(companyId, { code: `ALX-${unique}`.slice(0, 18), nameAr: 'فرع الإسكندرية', unitType: 'branch' }, user.id);
    const unitCai = await defaultOrgUnitService.createUnit(companyId, { code: `CAI-${unique}`.slice(0, 18), nameAr: 'فرع القاهرة', unitType: 'branch' }, user.id);

    const supplier = await defaultSupplierService.createSupplier(companyId, { code: `SUP-${unique}`.slice(0, 20), nameAr: 'مورد الاختبار' }, user.id);
    const whAlx = await defaultWarehouseService.createWarehouse(companyId, { code: `WA-${unique}`.slice(0, 20), nameAr: 'مخزن إسكندرية', orgUnitId: unitAlx.id }, user.id);
    const whCai = await defaultWarehouseService.createWarehouse(companyId, { code: `WC-${unique}`.slice(0, 20), nameAr: 'مخزن القاهرة', orgUnitId: unitCai.id }, user.id);
    const item = await defaultItemService.createItem(companyId, { code: `ITM-${unique}`.slice(0, 20), nameAr: 'صنف اختبار', uom: 'قطعة' }, user.id);
    await ensureTestCostingProfile(companyId, [item.id], user.id);
    const customer = await defaultCustomerService.createCustomer(companyId, { code: `CUST-${unique}`.slice(0, 20), nameAr: 'عميل الاختبار' }, user.id);

    // Stock 10 units in ALX only; a second active warehouse (CAI) exists so there is no silent default
    const grn = await defaultGrnService.createGrn(
      companyId,
      { supplierId: supplier.id, warehouseId: whAlx.id, lines: [{ itemId: item.id, qty: 10, unitCost: 60 }] },
      user.id
    );
    await defaultGrnService.postGrn(companyId, grn.id, user.id);

    const checkClient = new pg.Client(buildPgConfig(adminPoolUrl, process.env));
    await checkClient.connect();
    try {
      const stockQty = async () => {
        const r = await checkClient.query<{ qty: string }>(
          'SELECT qty::text AS qty FROM inv_stock_balances WHERE company_id = $1 AND warehouse_id = $2 AND item_id = $3',
          [companyId, whAlx.id, item.id]
        );
        return Number(r.rows[0]?.qty ?? 0);
      };
      const lineFor = (qty: number) => [{ itemId: item.id, qty, unitPrice: 150, taxRate: 0 }];

      // D1: direct invoice (no delivery) with a chosen warehouse posts revenue AND cost AND stock decrement
      const d1 = await defaultSalesInvoiceService.createInvoice(
        companyId,
        { customerId: customer.id, warehouseId: whAlx.id, lines: lineFor(3) },
        user.id
      );
      const d1Posted = await defaultSalesInvoiceService.postInvoice(companyId, d1.id, user.id);
      const jeLines = await checkClient.query<{ code: string; debit: string; credit: string }>(
        `SELECT a.code, jl.debit::text AS debit, jl.credit::text AS credit
           FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
          WHERE jl.company_id = $1 AND jl.entry_id = $2`,
        [companyId, d1Posted.journalEntryId]
      );
      const codes = jeLines.rows.map((r) => r.code).sort();
      // COGS belongs to the day the goods leave, so the auto-delivery books it in its own entry and
      // the invoice entry carries revenue/AR only. Both halves are asserted: revenue on the invoice,
      // cost exactly once on the delivery, and never the same cost in both places.
      const invLink = await checkClient.query<{ delivery_id: string | null }>(
        `SELECT delivery_id FROM sales_invoices WHERE company_id = $1 AND id = $2`,
        [companyId, d1.id]
      );
      const invoiceDeliveryId = invLink.rows[0]?.delivery_id ?? null;
      // Fallback for rows posted before the invoice started recording its delivery: work the link out
      // from the COGS links this invoice wrote. New invoices must not need it.
      const fallbackLink = invoiceDeliveryId
        ? { rows: [] as Array<{ delivery_id: string | null }> }
        : await checkClient.query<{ delivery_id: string | null }>(
            `SELECT DISTINCT sdl.delivery_id
               FROM inv_sales_cogs_links l
               JOIN sales_delivery_lines sdl ON sdl.id = l.delivery_line_id AND sdl.company_id = l.company_id
              WHERE l.company_id = $1 AND l.invoice_id = $2
              LIMIT 1`,
            [companyId, d1.id]
          );
      const resolvedDeliveryId = invoiceDeliveryId ?? fallbackLink.rows[0]?.delivery_id ?? null;
      const delCogs = resolvedDeliveryId
        ? await checkClient.query<{ cogs_journal_entry_id: string | null }>(
            `SELECT cogs_journal_entry_id FROM sales_delivery_notes WHERE company_id = $1 AND id = $2`,
            [companyId, resolvedDeliveryId]
          )
        : { rows: [] as Array<{ cogs_journal_entry_id: string | null }> };
      const cogsEntryId = delCogs.rows[0]?.cogs_journal_entry_id ?? null;
      const cogsLines = cogsEntryId
        ? (
            await checkClient.query<{ code: string; debit: string; credit: string }>(
              `SELECT a.code, jl.debit::text AS debit, jl.credit::text AS credit
                 FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
                WHERE jl.company_id = $1 AND jl.entry_id = $2`,
              [companyId, cogsEntryId]
            )
          ).rows
        : [];
      const cogsCodes = cogsLines.map((r) => r.code).sort();
      await check(
        'D1: direct invoice records its delivery and posts revenue on its own entry and COGS once on that delivery entry (never both)',
        Boolean(invoiceDeliveryId) &&
          ['1200', '4100'].every((c) => codes.includes(c)) &&
          !codes.includes('5110') &&
          !codes.includes('1130') &&
          Boolean(cogsEntryId) &&
          ['1130', '5110'].every((c) => cogsCodes.includes(c)),
        `invoiceCodes=${codes.join(',')} invoiceDeliveryId=${invoiceDeliveryId ?? 'null'} resolvedDelivery=${resolvedDeliveryId ?? 'none'} deliveryCogsEntry=${cogsEntryId ?? 'none'} cogsCodes=${cogsCodes.join(',')}`
      );
      const cogsDebit = cogsLines.find((r) => r.code === '5110')?.debit;
      const inventoryCredit = cogsLines.find((r) => r.code === '1130')?.credit;
      await check(
        'D1b: delivery COGS entry debits 5110 by qty x cost (3 x 60 = 180) and credits inventory the same',
        Number(cogsDebit ?? 0) === 180 && Number(inventoryCredit ?? 0) === 180,
        `cogsDebit=${cogsDebit} inventoryCredit=${inventoryCredit}`
      );
      await check('D1c: stock decremented from the chosen warehouse (10 -> 7)', (await stockQty()) === 7, `qty=${await stockQty()}`);

      // D2: double post is blocked and does not move stock again
      let d2Blocked = false;
      try {
        await defaultSalesInvoiceService.postInvoice(companyId, d1.id, user.id);
      } catch {
        d2Blocked = true;
      }
      await check('D2: posting the same invoice twice is blocked and stock stays 7', d2Blocked && (await stockQty()) === 7);

      // D3: shortage is rejected, invoice stays draft, stock untouched
      const d3 = await defaultSalesInvoiceService.createInvoice(
        companyId,
        { customerId: customer.id, warehouseId: whAlx.id, lines: lineFor(100) },
        user.id
      );
      let d3Msg = '';
      try {
        await defaultSalesInvoiceService.postInvoice(companyId, d3.id, user.id);
      } catch (err) {
        d3Msg = String((err as Error)?.message || err);
      }
      const d3Status = await checkClient.query<{ status: string }>(
        'SELECT status FROM sales_invoices WHERE company_id = $1 AND id = $2',
        [companyId, d3.id]
      );
      await check(
        'D3: stock shortage rejects the post, invoice remains draft, stock unchanged',
        d3Msg.length > 0 && d3Status.rows[0]?.status === 'draft' && (await stockQty()) === 7,
        `msg=${d3Msg} status=${d3Status.rows[0]?.status}`
      );

      // D4: two active warehouses and no warehouse on the invoice -> refused (no silent default)
      const d4 = await defaultSalesInvoiceService.createInvoice(
        companyId,
        { customerId: customer.id, lines: lineFor(1) },
        user.id
      );
      let d4Msg = '';
      try {
        await defaultSalesInvoiceService.postInvoice(companyId, d4.id, user.id);
      } catch (err) {
        d4Msg = String((err as Error)?.message || err);
      }
      await check('D4: no warehouse + several warehouses -> Arabic refusal, stock unchanged', d4Msg.length > 0 && (await stockQty()) === 7, d4Msg);

      // D5: a warehouse from another company / unknown id is refused at creation
      let d5 = false;
      try {
        await defaultSalesInvoiceService.createInvoice(
          companyId,
          { customerId: customer.id, warehouseId: '00000000-0000-4000-8000-000000000000', lines: lineFor(1) },
          user.id
        );
      } catch {
        d5 = true;
      }
      await check('D5: unknown warehouse id is refused when creating the invoice', d5);

      // D6: a direct invoice dated before the posting day must post its journal on the DELIVERY date.
      // The goods leave today (the auto delivery note is dated today), so revenue is recognised today,
      // not on the backdated invoice date - IFRS 15 recognises revenue when control transfers.
      // "Today" here is the company business date (Africa/Cairo), the same clock the services use.
      // Comparing against the UTC date is wrong: between 22:00 and 24:00 UTC the UTC date is still
      // yesterday while the business date has already rolled over, and this check then fails on a
      // correct posting.
      const today = getBusinessDateToday(DEFAULT_BUSINESS_TIMEZONE);
      const yesterday = (() => {
        const [y, m, d] = today.split('-').map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d - 1));
        return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
      })();
      const d6 = await defaultSalesInvoiceService.createInvoice(
        companyId,
        { customerId: customer.id, warehouseId: whAlx.id, invoiceDate: yesterday, lines: lineFor(1) },
        user.id
      );
      const d6Posted = await defaultSalesInvoiceService.postInvoice(companyId, d6.id, user.id);
      const jeDateRow = await checkClient.query<{ d: string }>(
        'SELECT entry_date::text AS d FROM journal_entries WHERE company_id = $1 AND id = $2',
        [companyId, d6Posted.journalEntryId]
      );
      const noteDateRow = await checkClient.query<{ d: string }>(
        'SELECT max(delivery_date)::text AS d FROM sales_delivery_notes WHERE company_id = $1',
        [companyId]
      );
      await check(
        'D6: direct invoice journal is dated the delivery date (today), not the backdated invoice date',
        jeDateRow.rows[0]?.d === today && noteDateRow.rows[0]?.d === today && today !== yesterday,
        `je=${jeDateRow.rows[0]?.d} note=${noteDateRow.rows[0]?.d} invoice=${yesterday} today=${today}`
      );
      void whCai;
    } finally {
      await checkClient.end();
    }
  } finally {
    // cleanup
    const adminPoolUrl2 = process.env.MIGRATION_DATABASE_URL || dbUrl;
    if (companyIds.length > 0) {
      const client = new pg.Client(buildPgConfig(adminPoolUrl2, process.env));
      try {
        await client.connect();
        await client.query('BEGIN');
        await client.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_immutable');
        await client.query('ALTER TABLE journal_entries DISABLE TRIGGER trg_journal_entries_immutability');
        await client.query('ALTER TABLE journal_lines DISABLE TRIGGER trg_journal_lines_immutability');
        await client.query('DELETE FROM inv_sales_cogs_reversals WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM inv_sales_cogs_links WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_collections WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_return_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_returns WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_invoice_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_invoices WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_delivery_lines WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_delivery_notes WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM sales_customers WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query(
          `DELETE FROM inv_cost_allocations
           WHERE company_id = ANY($1::uuid[])`,
          [companyIds]
        );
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
        console.error('[cleanup] Failed cleaning up verifySalesDirectInvoiceStock1:', cleanupErr);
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
  console.error('[verifySalesDirectInvoiceStock1] Fatal error:', err);
  process.exit(1);
});
