import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
import { defaultSupplierService } from '../src/server/purchasing/supplierService.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultGrnService } from '../src/server/purchasing/grnService.js';
import { defaultInvoiceService } from '../src/server/purchasing/invoiceService.js';
import { defaultPurchReturnService } from '../src/server/purchasing/purchReturnService.js';
import { defaultCashRegisterService } from '../src/server/cash/cashRegisterService.js';
import { defaultSupplierPaymentService } from '../src/server/purchasing/supplierPaymentService.js';
import { defaultApOpenItemsService } from '../src/server/purchasing/apOpenItemsService.js';
import { defaultSupplierCreditApplicationService } from '../src/server/purchasing/supplierCreditApplicationService.js';
import { ValidationError } from '../src/server/http/errors.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

console.log('========================================================================');
console.log('=== VERIFY AN-PURCH-CREDIT-REFUND-1: supplier credit refund voucher  ===');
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

async function expectValidation(promise: Promise<unknown>): Promise<boolean> {
  try {
    await promise;
    return false;
  } catch (err) {
    return err instanceof ValidationError;
  }
}

async function run() {
  const rootDir = process.cwd();

  const batterySrc = fs.readFileSync(path.join(rootDir, 'scripts/runFoundationBattery.ts'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  await check(
    'S0: verifySupplierCreditRefund1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifySupplierCreditRefund1.ts') &&
      pkgJson?.scripts?.['test:supplier-credit-refund-1'] === 'tsx scripts/verifySupplierCreditRefund1.ts'
  );

  const migPath = path.join(rootDir, 'database/migrations/111_supplier_credit_refunds.sql');
  const mig = fs.existsSync(migPath) ? fs.readFileSync(migPath, 'utf8') : '';
  const ownership = JSON.parse(fs.readFileSync(path.join(rootDir, 'database/table_ownership.json'), 'utf8')) as Array<{ table: string; scope: string }>;
  await check(
    'S1: migration 111 defines purch_supplier_credit_refunds append-only with RLS, registered as tenant in table_ownership.json',
    mig.includes('CREATE TABLE IF NOT EXISTS purch_supplier_credit_refunds') &&
      mig.includes('ENABLE ROW LEVEL SECURITY') &&
      mig.includes('FORCE ROW LEVEL SECURITY') &&
      mig.includes('app.current_tenant_id') &&
      mig.includes('BEFORE UPDATE OR DELETE') &&
      ownership.some((e) => e.table === 'purch_supplier_credit_refunds' && e.scope === 'tenant')
  );

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    blocked('DATABASE_URL is not set. Live supplier credit refund verification is BLOCKED.');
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
    blocked('Unable to connect to database executor. Live supplier credit refund verification is BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  if (!migrationUrl || migrationUrl.trim() === '') {
    blocked('MIGRATION_DATABASE_URL is not set. Direct journal verification is BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  const sql = new pg.Client(buildPgConfig(migrationUrl));
  await sql.connect();

  const unique = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const companyIds: string[] = [];
  const userIds: string[] = [];
  let cleanupFailed = false;

  try {
    const companyRepo = new CompanyRepository();
    const userRepo = new UserRepository();
    const user = await userRepo.createUser({ username: `crf_usr_${unique}`, passwordHash: 'dummy_hash_crf_1', role: 'platform_admin' });
    userIds.push(user.id);
    const comp = await companyRepo.create({ code: `CRF-${unique}`.slice(0, 20), nameAr: `شركة اختبار استرداد الائتمان ${unique}`, createdBy: user.id });
    companyIds.push(comp.id);
    const companyId = comp.id;
    const userId = user.id;

    const invAcc = await defaultAccountService.createAccount(companyId, { code: `INV-${unique}`.slice(0, 20), nameAr: 'المخزون', accountType: 'asset', isPostable: true }, userId);
    const clrAcc = await defaultAccountService.createAccount(companyId, { code: `CLR-${unique}`.slice(0, 20), nameAr: 'المشتريات المعلقة', accountType: 'liability', isPostable: true }, userId);
    const apAcc = await defaultAccountService.createAccount(companyId, { code: `AP-${unique}`.slice(0, 20), nameAr: 'الدائنين', accountType: 'liability', isPostable: true }, userId);
    const cashAcc = await defaultAccountService.createAccount(companyId, { code: `CSH-${unique}`.slice(0, 20), nameAr: 'الصندوق', accountType: 'asset', isPostable: true }, userId);
    const eqAcc = await defaultAccountService.createAccount(companyId, { code: `EQ-${unique}`.slice(0, 20), nameAr: 'رأس المال', accountType: 'equity', isPostable: true }, userId);
    await defaultCompanySettingsRepository.upsert(
      companyId,
      { inventoryAccountId: invAcc.id, purchasesClearingAccountId: clrAcc.id, accountsPayableAccountId: apAcc.id },
      userId
    );
    const now = new Date();
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const lastDay = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
    await defaultPeriodService.createPeriod(
      companyId,
      { code: `${y}-${m}-CRF-${unique}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(lastDay).padStart(2, '0')}` },
      userId
    );

    const cashReg = await defaultCashRegisterService.createRegister(
      companyId,
      { code: `REG-${unique}`.slice(0, 20), nameAr: 'صندوق الاسترداد', glAccountId: cashAcc.id, openingBalance: 5000, openingOffsetAccountId: eqAcc.id },
      userId
    );
    const supplier = await defaultSupplierService.createSupplier(companyId, { code: `SUP-${unique}`.slice(0, 20), nameAr: 'مورد الاسترداد' }, userId);
    const warehouse = await defaultWarehouseService.createWarehouse(companyId, { code: `WH-${unique}`.slice(0, 20), nameAr: 'مستودع الاسترداد' }, userId);
    const item = await defaultItemService.createItem(companyId, { code: `ITM-${unique}`.slice(0, 20), nameAr: 'صنف الاسترداد', uom: 'وحدة' }, userId);
    await ensureTestCostingProfile(companyId, [item.id], userId);

    const grn = await defaultGrnService.createGrn(
      companyId,
      { supplierId: supplier.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty: 10, unitCost: 100 }] },
      userId
    );
    await defaultGrnService.postGrn(companyId, grn.id, userId);
    const postedGrn = await defaultGrnService.getGrn(companyId, grn.id);
    const grnLineId = postedGrn.lines![0].id;
    const invDraft = await defaultInvoiceService.createInvoice(
      companyId,
      { supplierId: supplier.id, supplierInvoiceNo: `CRF-INV-${unique}`, lines: [{ grnLineId, qty: 10, unitCost: 100 }] },
      userId
    );
    const postedInv = await defaultInvoiceService.postInvoice(companyId, invDraft.id, userId);
    const payDraft = await defaultSupplierPaymentService.createPayment(
      companyId,
      { supplierId: supplier.id, invoiceId: postedInv.id, registerId: cashReg.id, amount: 1000 },
      userId
    );
    await defaultSupplierPaymentService.postPayment(companyId, payDraft.id, userId);
    const retDraft = await defaultPurchReturnService.createReturn(
      companyId,
      { supplierId: supplier.id, warehouseId: warehouse.id, grnId: grn.id, invoiceId: postedInv.id, lines: [{ grnLineId, qty: 2, unitCost: 100 }] },
      userId
    );
    await defaultPurchReturnService.postReturn(companyId, retDraft.id, userId);

    const ap0 = await defaultApOpenItemsService.listOpenItems(companyId, supplier.id);
    await check(
      'R1: invoice paid in full then partially returned shows supplier credit 200 (signed balance -200)',
      ap0.length === 1 && ap0[0].signedBalance === -200 && ap0[0].supplierCreditAmount === 200 && ap0[0].creditRefundedTotal === 0
    );

    await check(
      'R2: a refund larger than the available credit (999 > 200) is refused with a validation error',
      await expectValidation(
        defaultSupplierCreditApplicationService.refundCredit(companyId, { sourceInvoiceId: postedInv.id, registerId: cashReg.id, amount: 999 }, userId)
      )
    );

    const refund1 = await defaultSupplierCreditApplicationService.refundCredit(
      companyId,
      { sourceInvoiceId: postedInv.id, registerId: cashReg.id, amount: 80, memo: 'استرداد جزئي' },
      userId
    );
    await check('R3: refund voucher 80 is created with a SCRF number and a journal entry', Boolean(refund1.id) && Boolean(refund1.journalEntryId) && Boolean(refund1.refundNo));

    const jeLines = await sql.query(
      `SELECT jl.account_id, jl.debit::float8 AS debit, jl.credit::float8 AS credit
         FROM journal_lines jl WHERE jl.company_id = $1 AND jl.entry_id = $2 ORDER BY jl.debit DESC, jl.id`,
      [companyId, refund1.journalEntryId]
    );
    const dr = jeLines.rows.find((r: any) => r.debit === 80);
    const cr = jeLines.rows.find((r: any) => r.credit === 80);
    await check(
      'R4: refund journal is debit cash register account 80 / credit supplier control account 80, posted',
      Boolean(dr && dr.account_id === cashAcc.id && cr && cr.account_id === apAcc.id)
    );

    const ap1 = await defaultApOpenItemsService.listOpenItems(companyId, supplier.id);
    await check(
      'R5: after the refund the credit drops to 120 (signed -120, refunded total 80)',
      ap1.length === 1 && ap1[0].signedBalance === -120 && ap1[0].supplierCreditAmount === 120 && ap1[0].creditRefundedTotal === 80
    );

    // Double-refund guard: two concurrent refunds of 120 each on a credit of 120 -> exactly one succeeds
    const concurrent = await Promise.all(
      [120, 120].map((amount) =>
        defaultSupplierCreditApplicationService
          .refundCredit(companyId, { sourceInvoiceId: postedInv.id, registerId: cashReg.id, amount }, userId)
          .then(() => 'ok')
          .catch((err) => (err instanceof ValidationError ? 'refused' : `other:${String(err)}`))
      )
    );
    const refundRows = await sql.query(
      `SELECT COUNT(*)::int AS n, COALESCE(SUM(amount), 0)::float8 AS total FROM purch_supplier_credit_refunds WHERE company_id = $1 AND source_invoice_id = $2`,
      [companyId, postedInv.id]
    );
    await check(
      'R6: two concurrent refunds of the same credit: exactly one succeeds and stored refunds total 200 (80 + 120), never more',
      concurrent.filter((r) => r === 'ok').length === 1 &&
        concurrent.filter((r) => r === 'refused').length === 1 &&
        refundRows.rows[0].n === 2 &&
        refundRows.rows[0].total === 200
    );

    const ap2 = await defaultApOpenItemsService.listOpenItems(companyId, supplier.id);
    await check(
      'R7: fully refunded credit shows signed balance 0 and the invoice as paid',
      ap2.length === 1 && ap2[0].signedBalance === 0 && ap2[0].supplierCreditAmount === 0 && ap2[0].paymentStatus === 'paid'
    );

    await check(
      'R8: any further refund on the exhausted credit is refused',
      await expectValidation(
        defaultSupplierCreditApplicationService.refundCredit(companyId, { sourceInvoiceId: postedInv.id, registerId: cashReg.id, amount: 1 }, userId)
      )
    );

    const regBalance = await defaultCashRegisterService.getBalance(companyId, cashReg.id);
    await check(
      'R9: cash register balance is opening 5000 - payment 1000 + refunds 200 = 4200',
      regBalance.currentBalance === 4200
    );
  } finally {
    try { await sql.end(); } catch {}
    const cleanupUrl = process.env.MIGRATION_DATABASE_URL || dbUrl;
    if (cleanupUrl && companyIds.length > 0) {
      const client = new pg.Client(buildPgConfig(cleanupUrl));
      try {
        await client.connect();
        await client.query('BEGIN');
        await client.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_immutable');
        await client.query('ALTER TABLE journal_entries DISABLE TRIGGER trg_journal_entries_immutability');
        await client.query('ALTER TABLE journal_lines DISABLE TRIGGER trg_journal_lines_immutability');
        await client.query('ALTER TABLE purch_supplier_credit_refunds DISABLE TRIGGER trg_purch_credit_refund_append_only');
        await client.query('ALTER TABLE purch_supplier_credit_applications DISABLE TRIGGER trg_purch_credit_app_append_only');
        for (const t of [
          'purch_supplier_credit_refunds',
          'purch_supplier_credit_applications',
          'purch_supplier_payment_lines',
          'purch_supplier_payments',
          'purch_return_lines',
          'purch_returns',
          'purch_supplier_invoice_lines',
          'purch_supplier_invoices',
          'purch_grn_lines',
          'purch_grn',
          'cash_registers',
          'journal_lines',
          'journal_entries',
          'inv_stock_movements',
          'inv_stock_balances',
          'inv_cost_adjustments',
          'inv_ma_source_events',
          'inv_ma_source_balances',
          'inv_cost_allocations',
          'inv_cost_layers',
          'inv_valuation_movements',
          'inv_valuation_balances',
          'inv_item_costing_profiles',
          'inv_costing_profiles',
          'company_settings',
          'accounting_periods',
          'accounting_sequences',
          'accounts',
          'inv_items',
          'inv_warehouses',
          'purch_suppliers',
          'audit_logs',
        ]) {
          await client.query(`DELETE FROM ${t} WHERE company_id = ANY($1::uuid[])`, [companyIds]);
        }
        if (userIds.length > 0) {
          await client.query('DELETE FROM audit_logs WHERE actor_user_id = ANY($1::uuid[])', [userIds]);
          await client.query('DELETE FROM platform_users WHERE id = ANY($1::uuid[])', [userIds]);
        }
        await client.query('ALTER TABLE purch_supplier_credit_refunds ENABLE TRIGGER trg_purch_credit_refund_append_only');
        await client.query('ALTER TABLE purch_supplier_credit_applications ENABLE TRIGGER trg_purch_credit_app_append_only');
        await client.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_immutable');
        await client.query('ALTER TABLE journal_entries ENABLE TRIGGER trg_journal_entries_immutability');
        await client.query('ALTER TABLE journal_lines ENABLE TRIGGER trg_journal_lines_immutability');
        await client.query('COMMIT');
      } catch (cleanupErr) {
        cleanupFailed = true;
        try { await client.query('ROLLBACK'); } catch {}
        console.error('[cleanup] Failed cleaning up verifySupplierCreditRefund1:', cleanupErr);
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
  console.error('[verifySupplierCreditRefund1] Fatal error:', err);
  process.exit(1);
});
