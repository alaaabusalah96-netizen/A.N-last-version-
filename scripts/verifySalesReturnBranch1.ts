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

console.log('============================================================================');
console.log('=== VERIFYING SALES-RETURN BRANCH INHERITANCE + PURCHASE-RETURN PREFILL   ===');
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
    'S0: verifySalesReturnBranch1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifySalesReturnBranch1.ts') &&
      pkgJson?.scripts?.['test:sales-return-branch-1'] === 'tsx scripts/verifySalesReturnBranch1.ts'
  );

  // S1: static source checks
  const retSvcSrc = fs.readFileSync(path.join(rootDir, 'src/server/sales/salesReturnService.ts'), 'utf8');
  await check(
    "S1: salesReturnService resolves the invoice's org unit and refuses a mismatched requested branch",
    retSvcSrc.includes("resolveDocOrgUnit(tx, companyId, 'sales_invoices', input.invoiceId)") &&
      retSvcSrc.includes('invoiceOrgUnit') &&
      retSvcSrc.includes('setDocOrgUnit')
  );
  const panelSrc = fs.readFileSync(path.join(rootDir, 'src/components/purchasing/PurchasingWorkspace.tsx'), 'utf8');
  await check(
    'S2: purchase-return prefill starts every line at qty 0 (no accidental full-GRN return on Save)',
    /selectReturnGrn[\s\S]{0,3000}qty:\s*0/.test(panelSrc)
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

    // Stock in ALX branch warehouse, then deliver + invoice from it
    const grn = await defaultGrnService.createGrn(
      companyId,
      { supplierId: supplier.id, warehouseId: whAlx.id, lines: [{ itemId: item.id, qty: 10, unitCost: 60 }] },
      user.id
    );
    await defaultGrnService.postGrn(companyId, grn.id, user.id);

    const del = await defaultSalesDeliveryService.createDelivery(
      companyId,
      { customerId: customer.id, warehouseId: whAlx.id, lines: [{ itemId: item.id, qty: 4, unitPrice: 150, unitCost: 60 }] },
      user.id
    );
    const postedDel = await defaultSalesDeliveryService.postDelivery(companyId, del.id, user.id);
    const delLineId = postedDel.lines![0].id;

    const invDraft = await defaultSalesInvoiceService.createInvoice(
      companyId,
      {
        customerId: customer.id,
        deliveryId: postedDel.id,
        lines: [{ itemId: item.id, deliveryLineId: delLineId, qty: 4, unitPrice: 150, taxRate: 0 }],
      },
      user.id
    );
    const postedInv = await defaultSalesInvoiceService.postInvoice(companyId, invDraft.id, user.id);
    const invLineId = postedInv.lines![0].id;

    const checkClient = new pg.Client(buildPgConfig(adminPoolUrl, process.env));
    await checkClient.connect();
    try {
      // B1: return keyed to the CAI branch while the invoice belongs to ALX -> refused
      let b1Msg = '';
      try {
        await defaultSalesReturnService.createReturn(
          companyId,
          {
            orgUnitId: unitCai.id,
            customerId: customer.id,
            invoiceId: postedInv.id,
            warehouseId: whCai.id,
            lines: [{ invoiceLineId: invLineId, qty: 1 }],
          },
          user.id
        );
      } catch (err) {
        if (err instanceof ValidationError) b1Msg = String(err.message || err);
      }
      await check('B1: a return that requests a different branch than the invoice is refused (Arabic)', b1Msg.length > 0, b1Msg || 'no refusal');

      // B2: no branch requested -> inherits the invoice branch (ALX), not the warehouse branch (CAI)
      const ret = await defaultSalesReturnService.createReturn(
        companyId,
        {
          customerId: customer.id,
          invoiceId: postedInv.id,
          warehouseId: whCai.id,
          lines: [{ invoiceLineId: invLineId, qty: 1 }],
        },
        user.id
      );
      const rowRes = await checkClient.query<{ org_unit_id: string | null }>(
        'SELECT org_unit_id FROM sales_returns WHERE company_id = $1 AND id = $2',
        [companyId, ret.id]
      );
      await check(
        "B2: a return without a requested branch inherits the invoice's branch on sales_returns.org_unit_id",
        rowRes.rows[0]?.org_unit_id === unitAlx.id,
        `org_unit_id=${rowRes.rows[0]?.org_unit_id}`
      );

      // B3: posting the return books its journal entry on the invoice branch and stocks back into the CAI warehouse
      await defaultSalesReturnService.postReturn(companyId, ret.id, user.id);
      const jeRes = await checkClient.query<{ org_unit_id: string | null }>(
        `SELECT je.org_unit_id
         FROM journal_entries je
         INNER JOIN sales_returns sr ON sr.journal_entry_id = je.id AND sr.company_id = je.company_id
         WHERE sr.company_id = $1 AND sr.id = $2`,
        [companyId, ret.id]
      );
      await check(
        "B3: the posted return's journal entry carries the invoice branch (ALX)",
        jeRes.rows[0]?.org_unit_id === unitAlx.id,
        `je.org_unit_id=${jeRes.rows[0]?.org_unit_id}`
      );
      const stockRes = await checkClient.query<{ qty: string }>(
        'SELECT qty::text AS qty FROM inv_stock_balances WHERE company_id = $1 AND warehouse_id = $2 AND item_id = $3',
        [companyId, whCai.id, item.id]
      );
      await check(
        'B3b: the returned qty is stocked back into the warehouse chosen on the return (CAI)',
        Number(stockRes.rows[0]?.qty ?? 0) === 1,
        `qty=${stockRes.rows[0]?.qty}`
      );

      // B4: explicitly requesting the invoice branch itself is accepted
      const ret2 = await defaultSalesReturnService.createReturn(
        companyId,
        {
          orgUnitId: unitAlx.id,
          customerId: customer.id,
          invoiceId: postedInv.id,
          warehouseId: whCai.id,
          lines: [{ invoiceLineId: invLineId, qty: 1 }],
        },
        user.id
      );
      await check('B4: explicitly requesting the invoice branch is accepted', Boolean(ret2.id));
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
        console.error('[cleanup] Failed cleaning up verifySalesReturnBranch1:', cleanupErr);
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
  console.error('[verifySalesReturnBranch1] Fatal error:', err);
  process.exit(1);
});
