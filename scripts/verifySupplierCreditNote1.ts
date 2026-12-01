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
import { defaultCashRegisterService } from '../src/server/cash/cashRegisterService.js';
import { defaultSupplierPaymentService } from '../src/server/purchasing/supplierPaymentService.js';
import { defaultApOpenItemsService } from '../src/server/purchasing/apOpenItemsService.js';
import { defaultSupplierCreditApplicationService } from '../src/server/purchasing/supplierCreditApplicationService.js';
import { ValidationError } from '../src/server/http/errors.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

console.log('========================================================================');
console.log('=== VERIFY AN-PURCH-CREDIT-NOTE-1: standalone supplier credit note   ===');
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
    'S0: verifySupplierCreditNote1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifySupplierCreditNote1.ts') &&
      pkgJson?.scripts?.['test:supplier-credit-note-1'] === 'tsx scripts/verifySupplierCreditNote1.ts'
  );

  const migPath = path.join(rootDir, 'database/migrations/112_supplier_credit_notes.sql');
  const mig = fs.existsSync(migPath) ? fs.readFileSync(migPath, 'utf8') : '';
  const ownership = JSON.parse(fs.readFileSync(path.join(rootDir, 'database/table_ownership.json'), 'utf8')) as Array<{ table: string; scope: string }>;
  await check(
    'S1: migration 112 defines purch_supplier_credit_notes append-only with RLS, registered as tenant in table_ownership.json',
    mig.includes('CREATE TABLE IF NOT EXISTS purch_supplier_credit_notes') &&
      mig.includes('ENABLE ROW LEVEL SECURITY') &&
      mig.includes('FORCE ROW LEVEL SECURITY') &&
      mig.includes('app.current_tenant_id') &&
      mig.includes('BEFORE UPDATE OR DELETE') &&
      ownership.some((e) => e.table === 'purch_supplier_credit_notes' && e.scope === 'tenant')
  );

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    blocked('DATABASE_URL is not set. Live supplier credit note verification is BLOCKED.');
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
    blocked('Unable to connect to database executor. Live supplier credit note verification is BLOCKED.');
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
    const user = await userRepo.createUser({ username: `scn_usr_${unique}`, passwordHash: 'dummy_hash_scn_1', role: 'platform_admin' });
    userIds.push(user.id);
    const comp = await companyRepo.create({ code: `SCN-${unique}`.slice(0, 20), nameAr: `شركة اختبار إشعار دائن المورد ${unique}`, createdBy: user.id });
    companyIds.push(comp.id);
    const companyId = comp.id;
    const userId = user.id;

    const invAcc = await defaultAccountService.createAccount(companyId, { code: `INV-${unique}`.slice(0, 20), nameAr: 'المخزون', accountType: 'asset', isPostable: true }, userId);
    const clrAcc = await defaultAccountService.createAccount(companyId, { code: `CLR-${unique}`.slice(0, 20), nameAr: 'المشتريات المعلقة', accountType: 'liability', isPostable: true }, userId);
    const apAcc = await defaultAccountService.createAccount(companyId, { code: `AP-${unique}`.slice(0, 20), nameAr: 'الدائنين', accountType: 'liability', isPostable: true }, userId);
    const cashAcc = await defaultAccountService.createAccount(companyId, { code: `CSH-${unique}`.slice(0, 20), nameAr: 'الصندوق', accountType: 'asset', isPostable: true }, userId);
    const eqAcc = await defaultAccountService.createAccount(companyId, { code: `EQ-${unique}`.slice(0, 20), nameAr: 'رأس المال', accountType: 'equity', isPostable: true }, userId);
    const discAcc = await defaultAccountService.createAccount(companyId, { code: `DSC-${unique}`.slice(0, 20), nameAr: 'خصومات الموردين', accountType: 'revenue', isPostable: true }, userId);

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
      { code: `${y}-${m}-SCN-${unique}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(lastDay).padStart(2, '0')}` },
      userId
    );

    const cashReg = await defaultCashRegisterService.createRegister(
      companyId,
      { code: `REG-${unique}`.slice(0, 20), nameAr: 'صندوق الاختبار', glAccountId: cashAcc.id, openingBalance: 5000, openingOffsetAccountId: eqAcc.id },
      userId
    );
    const supplier = await defaultSupplierService.createSupplier(companyId, { code: `SUP-${unique}`.slice(0, 20), nameAr: 'مورد الإشعارات' }, userId);
    const warehouse = await defaultWarehouseService.createWarehouse(companyId, { code: `WH-${unique}`.slice(0, 20), nameAr: 'مستودع الإشعارات' }, userId);
    const item = await defaultItemService.createItem(companyId, { code: `ITM-${unique}`.slice(0, 20), nameAr: 'صنف الإشعار', uom: 'وحدة' }, userId);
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
      { supplierId: supplier.id, supplierInvoiceNo: `SCN-INV-${unique}`, lines: [{ grnLineId, qty: 10, unitCost: 100 }] },
      userId
    );
    const postedInv = await defaultInvoiceService.postInvoice(companyId, invDraft.id, userId);

    const ap0 = await defaultApOpenItemsService.listOpenItems(companyId, supplier.id);
    await check(
      'N1: newly posted invoice shows invoice total 1000 and remaining open amount 1000',
      ap0.length === 1 && ap0[0].invoiceTotal === 1000 && ap0[0].remainingOpenAmount === 1000 && ap0[0].creditedReturnTotal === 0
    );

    await check(
      'N2: credit note larger than invoice total (1500 > 1000) is refused with validation error',
      await expectValidation(
        defaultSupplierCreditApplicationService.issueCreditNote(companyId, { invoiceId: postedInv.id, amount: 1500, counterAccountId: discAcc.id }, userId)
      )
    );

    const notesBeforeAp = await sql.query(`SELECT COUNT(*)::int AS n FROM purch_supplier_credit_notes WHERE company_id = $1`, [companyId]);
    const apRefused = await expectValidation(
      defaultSupplierCreditApplicationService.issueCreditNote(companyId, { invoiceId: postedInv.id, amount: 10, counterAccountId: apAcc.id }, userId)
    );
    const notesAfterAp = await sql.query(`SELECT COUNT(*)::int AS n FROM purch_supplier_credit_notes WHERE company_id = $1`, [companyId]);
    await check(
      'N2b: a credit note whose counter account is the supplier control (AP) account is refused and nothing is stored (it would be balanced with zero accounting effect)',
      apRefused && notesAfterAp.rows[0].n === notesBeforeAp.rows[0].n
    );
    const note1 = await defaultSupplierCreditApplicationService.issueCreditNote(
      companyId,
      { invoiceId: postedInv.id, amount: 150, counterAccountId: discAcc.id, reason: 'خصم تجاري' },
      userId
    );
    await check(
      'N3: credit note 150 is created with SCN number and journal entry',
      Boolean(note1.id) && Boolean(note1.noteNo) && Boolean(note1.journalEntryId) && note1.amount === 150
    );

    const jeLines = await sql.query(
      `SELECT jl.account_id, jl.debit::float8 AS debit, jl.credit::float8 AS credit
         FROM journal_lines jl WHERE jl.company_id = $1 AND jl.entry_id = $2 ORDER BY jl.debit DESC, jl.id`,
      [companyId, note1.journalEntryId]
    );
    const dr = jeLines.rows.find((r: any) => r.debit === 150);
    const cr = jeLines.rows.find((r: any) => r.credit === 150);
    await check(
      'N4: credit note journal is debit supplier control (AP) 150 / credit counter account 150',
      Boolean(dr && dr.account_id === apAcc.id && cr && cr.account_id === discAcc.id)
    );

    const ap1 = await defaultApOpenItemsService.listOpenItems(companyId, supplier.id);
    await check(
      'N5: after credit note 150, credited total is 150 and remaining open is 850',
      ap1.length === 1 && ap1[0].creditedReturnTotal === 150 && ap1[0].remainingOpenAmount === 850 && ap1[0].signedBalance === 850
    );

    // Pay remaining 850
    const payDraft = await defaultSupplierPaymentService.createPayment(
      companyId,
      { supplierId: supplier.id, invoiceId: postedInv.id, registerId: cashReg.id, amount: 850 },
      userId
    );
    await defaultSupplierPaymentService.postPayment(companyId, payDraft.id, userId);

    const ap2 = await defaultApOpenItemsService.listOpenItems(companyId, supplier.id);
    await check(
      'N6: after paying 850, invoice is fully settled (remaining 0, signed balance 0, status paid)',
      ap2.length === 1 && ap2[0].remainingOpenAmount === 0 && ap2[0].signedBalance === 0 && ap2[0].paymentStatus === 'paid'
    );

    // Now issue another credit note of 200 on the paid invoice -> creates supplier credit of 200
    const note2 = await defaultSupplierCreditApplicationService.issueCreditNote(
      companyId,
      { invoiceId: postedInv.id, amount: 200, counterAccountId: discAcc.id, reason: 'تسوية لاحقة' },
      userId
    );
    await check('N7: post-payment credit note 200 is issued successfully', Boolean(note2.id) && note2.amount === 200);

    const ap3 = await defaultApOpenItemsService.listOpenItems(companyId, supplier.id);
    await check(
      'N8: post-payment credit note creates supplier credit of 200 (signed balance -200)',
      ap3.length === 1 && ap3[0].signedBalance === -200 && ap3[0].supplierCreditAmount === 200
    );

    // The created supplier credit can be refunded as cash (migration 111)
    const refund = await defaultSupplierCreditApplicationService.refundCredit(
      companyId,
      { sourceInvoiceId: postedInv.id, registerId: cashReg.id, amount: 200, memo: 'استرداد رصيد إشعار دائن' },
      userId
    );
    await check('N9: credit created by credit note can be refunded as cash', Boolean(refund.id) && refund.amount === 200);

    const ap4 = await defaultApOpenItemsService.listOpenItems(companyId, supplier.id);
    await check(
      'N10: after refunding the credit, signed balance returns to 0',
      ap4.length === 1 && ap4[0].signedBalance === 0 && ap4[0].supplierCreditAmount === 0
    );

    // N11: two credit notes issued at the same moment must not both consume the same remaining value.
    const beforeRace = await sql.query(
      `SELECT COALESCE(SUM(amount), 0)::float8 AS noted FROM purch_supplier_credit_notes WHERE company_id = $1 AND invoice_id = $2`,
      [companyId, postedInv.id]
    );
    const notedBefore = Number(beforeRace.rows[0].noted);
    const race = await Promise.allSettled([
      defaultSupplierCreditApplicationService.issueCreditNote(companyId, { invoiceId: postedInv.id, amount: 400, counterAccountId: discAcc.id, reason: 'سباق أ' }, userId),
      defaultSupplierCreditApplicationService.issueCreditNote(companyId, { invoiceId: postedInv.id, amount: 400, counterAccountId: discAcc.id, reason: 'سباق ب' }, userId),
    ]);
    const raceOk = race.filter((r) => r.status === 'fulfilled').length;
    const raceFailed = race.filter((r) => r.status === 'rejected');
    const afterRace = await sql.query(
      `SELECT COALESCE(SUM(amount), 0)::float8 AS noted, count(*)::int AS n FROM purch_supplier_credit_notes WHERE company_id = $1 AND invoice_id = $2`,
      [companyId, postedInv.id]
    );
    const notedAfter = Number(afterRace.rows[0].noted);
    await check(
      'C1: two concurrent credit notes for the same value — exactly one succeeds',
      raceOk === 1 && raceFailed.length === 1,
      `ok=${raceOk} failed=${raceFailed.length}`
    );
    await check(
      'C2: the rejected concurrent note is refused for exceeding the available value, not by a database error',
      raceFailed.length === 1 &&
        String((raceFailed[0] as PromiseRejectedResult).reason?.message || '').includes('أكبر من القيمة المتاحة'),
      String((raceFailed[0] as PromiseRejectedResult)?.reason?.message || '')
    );
    await check(
      'C3: the invoice total credited by notes grew by exactly one note (no double consumption)',
      notedAfter - notedBefore === 400,
      `before=${notedBefore} after=${notedAfter}`
    );

    // Direct UPDATE/DELETE blocked by append-only trigger
    let updateBlocked = false;
    try {
      await sql.query(`UPDATE purch_supplier_credit_notes SET amount = 999 WHERE id = $1`, [note1.id]);
    } catch (triggerErr: any) {
      updateBlocked = triggerErr.message.includes('إشعار دائن المورد لا يُعدَّل ولا يُحذف');
    }
    await check('N11: purch_supplier_credit_notes is append-only (direct UPDATE rejected by trigger)', updateBlocked);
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
        await client.query('ALTER TABLE purch_supplier_credit_notes DISABLE TRIGGER trg_purch_credit_note_append_only');
        await client.query('ALTER TABLE purch_supplier_credit_refunds DISABLE TRIGGER trg_purch_credit_refund_append_only');
        await client.query('ALTER TABLE purch_supplier_credit_applications DISABLE TRIGGER trg_purch_credit_app_append_only');
        for (const t of [
          'purch_supplier_credit_notes',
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
        await client.query('ALTER TABLE purch_supplier_credit_notes ENABLE TRIGGER trg_purch_credit_note_append_only');
        await client.query('ALTER TABLE purch_supplier_credit_refunds ENABLE TRIGGER trg_purch_credit_refund_append_only');
        await client.query('ALTER TABLE purch_supplier_credit_applications ENABLE TRIGGER trg_purch_credit_app_append_only');
        await client.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_immutable');
        await client.query('ALTER TABLE journal_entries ENABLE TRIGGER trg_journal_entries_immutability');
        await client.query('ALTER TABLE journal_lines ENABLE TRIGGER trg_journal_lines_immutability');
        await client.query('COMMIT');
      } catch (cleanupErr) {
        cleanupFailed = true;
        try { await client.query('ROLLBACK'); } catch {}
        console.error('[cleanup] Failed cleaning up verifySupplierCreditNote1:', cleanupErr);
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
  console.error('[verifySupplierCreditNote1] Fatal error:', err);
  process.exit(1);
});
