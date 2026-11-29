import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultCashRegisterService } from '../src/server/cash/cashRegisterService.js';
import { defaultSupplierPaymentService } from '../src/server/purchasing/supplierPaymentService.js';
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
console.log('=== VERIFYING AN-PURCH-PAY-1 (real supplier payment, service level) ===');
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
    batterySrc.includes('scripts/verifyPurchPay1.ts') &&
    pkgJson?.scripts?.['test:purch-pay-1'] === 'tsx scripts/verifyPurchPay1.ts';
  await check('P0: verifyPurchPay1.ts registered in runFoundationBattery.ts and package.json', regOk);

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    blocked('DATABASE_URL is not set. AN-PURCH-PAY-1 tests are BLOCKED.');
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
    blocked('Unable to connect to database executor. AN-PURCH-PAY-1 tests are BLOCKED.');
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

    const eqAcc = await defaultAccountService.createAccount(companyAId, { code: `EQ-${unique}`.slice(0, 20), nameAr: 'رأس المال (اختبار)', accountType: 'equity', isPostable: true }, userId);
    const bank = await defaultAccountService.createAccount(companyAId, { code: `BK-${unique}`.slice(0, 20), nameAr: 'حساب الصندوق (اختبار)', accountType: 'asset', isPostable: true }, userId);
    const reg = await defaultCashRegisterService.createRegister(companyAId, { code: `RG-${unique}`.slice(0, 20), nameAr: 'صندوق السداد', glAccountId: bank.id, openingBalance: 5000, openingOffsetAccountId: eqAcc.id }, userId);
    const mkGrn = async (qty: number) => {
      const g = await defaultGrnService.createGrn(companyAId, { supplierId: supplier.id, warehouseId: warehouse.id, lines: [{ itemId: item.id, qty, unitCost: 50 }] }, userId);
      await defaultGrnService.postGrn(companyAId, g.id, userId);
      return (await defaultGrnService.getGrn(companyAId, g.id)).lines![0].id as string;
    };
    const msgOf = async (fn: () => Promise<unknown>): Promise<string | null> => { try { await fn(); return null; } catch (e: any) { return e instanceof ValidationError ? `V:${e.message}` : `X:${e?.message}`; } };

    // Real supplier payment, service level: PO-less path (GRN -> invoice 300 -> payment)
    const g1 = await mkGrn(6);
    const inv = await defaultInvoiceService.createInvoice(companyAId, { supplierId: supplier.id, supplierInvoiceNo: 'PAY-1', invoiceDate: '2026-03-01', lines: [{ grnLineId: g1, qty: 6, unitCost: 50 }] }, userId);
    const invPosted = await defaultInvoiceService.postInvoice(companyAId, inv.id, userId);
    const bal0 = await defaultCashRegisterService.getBalance(companyAId, reg.id);
    await check('P1: register opening balance is 5000', Number(bal0.currentBalance) === 5000);

    const over = await msgOf(() => defaultSupplierPaymentService.createPayment(companyAId, { supplierId: supplier.id, registerId: reg.id, paymentDate: '2026-03-02', lines: [{ invoiceId: inv.id, amount: 400 }] }, userId));
    await check('P2: payment of 400 against an invoice of 300 is refused with the open balance (300.00)', Boolean(over && over.startsWith('V:') && over.includes('300.00')));
    const none = await defaultSupplierPaymentService.listPayments(companyAId);
    await check('P3: the refusal created no payment document', none.length === 0);

    const d1 = await defaultSupplierPaymentService.createPayment(companyAId, { supplierId: supplier.id, registerId: reg.id, paymentDate: '2026-03-02', lines: [{ invoiceId: inv.id, amount: 100 }] }, userId);
    await check('P4: a valid partial payment of 100 is saved as a draft with no journal entry and the register unchanged',
      d1.status === 'draft' && !d1.journalEntryId && Number((await defaultCashRegisterService.getBalance(companyAId, reg.id)).currentBalance) === 5000);
    const p1 = await defaultSupplierPaymentService.postPayment(companyAId, d1.id, userId);
    const bal1 = await defaultCashRegisterService.getBalance(companyAId, reg.id);
    await check('P5: posting makes it posted with a journal entry and the register drops 5000 to 4900', p1.status === 'posted' && Boolean(p1.journalEntryId) && Number(bal1.currentBalance) === 4900);

    const je = await defaultJournalRepository.findById(companyAId, p1.journalEntryId as string);
    const lines: any[] = (je as any)?.lines ?? [];
    const dr = lines.filter((l) => Number(l.debit) > 0), cr = lines.filter((l) => Number(l.credit) > 0);
    await check('P6: the journal entry debits payables 100 and credits the register account 100',
      dr.length === 1 && cr.length === 1 && Number(dr[0].debit) === 100 && Number(cr[0].credit) === 100 && dr[0].accountId === apAcc.id && cr[0].accountId === bank.id);

    const again = await msgOf(() => defaultSupplierPaymentService.postPayment(companyAId, d1.id, userId));
    await check('P7: posting the same payment twice is refused and the register stays 4900', Boolean(again && again.startsWith('V:')) && Number((await defaultCashRegisterService.getBalance(companyAId, reg.id)).currentBalance) === 4900);

    const over2 = await msgOf(() => defaultSupplierPaymentService.createPayment(companyAId, { supplierId: supplier.id, registerId: reg.id, paymentDate: '2026-03-02', lines: [{ invoiceId: inv.id, amount: 250 }] }, userId));
    await check('P8: after 100 paid, 250 is refused because only 200.00 is open', Boolean(over2 && over2.startsWith('V:') && over2.includes('200.00')));

    const d2 = await defaultSupplierPaymentService.createPayment(companyAId, { supplierId: supplier.id, registerId: reg.id, paymentDate: '2026-03-02', lines: [{ invoiceId: inv.id, amount: 200 }] }, userId);
    const p2 = await defaultSupplierPaymentService.postPayment(companyAId, d2.id, userId);
    await check('P9: the final 200 posts, register is 4700', p2.status === 'posted' && Number((await defaultCashRegisterService.getBalance(companyAId, reg.id)).currentBalance) === 4700);
    const over3 = await msgOf(() => defaultSupplierPaymentService.createPayment(companyAId, { supplierId: supplier.id, registerId: reg.id, paymentDate: '2026-03-02', lines: [{ invoiceId: inv.id, amount: 1 }] }, userId));
    await check('P10: a fully paid invoice accepts no further payment', Boolean(over3 && over3.startsWith('V:')));

    // Register shortage: a second invoice larger than the register balance
    const g2 = await mkGrn(100);
    const inv2 = await defaultInvoiceService.createInvoice(companyAId, { supplierId: supplier.id, supplierInvoiceNo: 'PAY-2', invoiceDate: '2026-03-01', lines: [{ grnLineId: g2, qty: 100, unitCost: 50 }] }, userId);
    await defaultInvoiceService.postInvoice(companyAId, inv2.id, userId);
    const d3 = await defaultSupplierPaymentService.createPayment(companyAId, { supplierId: supplier.id, registerId: reg.id, paymentDate: '2026-03-02', lines: [{ invoiceId: inv2.id, amount: 5000 }] }, userId);
    const short = await msgOf(() => defaultSupplierPaymentService.postPayment(companyAId, d3.id, userId));
    const d3r = await defaultSupplierPaymentService.getPayment(companyAId, d3.id);
    await check('P11: posting 5000 from a register holding 4700 is refused, stays a draft, register unchanged',
      Boolean(short && short.startsWith('V:')) && d3r.status === 'draft' && Number((await defaultCashRegisterService.getBalance(companyAId, reg.id)).currentBalance) === 4700);

    // A draft can be cancelled; a posted one cannot
    await defaultSupplierPaymentService.cancelPayment(companyAId, d3.id, userId);
    const noCancel = await msgOf(() => defaultSupplierPaymentService.cancelPayment(companyAId, d1.id, userId));
    await check('P12: a draft is cancelled, a posted payment cannot be deleted', Boolean(noCancel && noCancel.startsWith('V:')));
    void invPosted;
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

        await client.query('DELETE FROM purch_supplier_payments WHERE company_id = ANY($1::uuid[])', [companyIds]);
        await client.query('DELETE FROM cash_registers WHERE company_id = ANY($1::uuid[])', [companyIds]);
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
        console.error('[cleanup] Failed cleaning up verifyPurchPay1:', cleanupErr);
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
  console.error('[verifyPurchPay1] Fatal error:', err);
  process.exit(1);
});
