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
import { defaultStockService } from '../src/server/inventory/stockService.js';
import { defaultAdjustmentNoteService } from '../src/server/adjustments/adjustmentNoteService.js';
import { defaultInventoryValuationRepository } from '../src/server/inventory/inventoryValuationRepository.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';

console.log('========================================================================');
console.log('=== VERIFY AN-ADJ-VAL-1: supplier adjustment note keeps ledger = valuation ===');
console.log('========================================================================');

function assertLoopbackUrl(raw: string, varName: string): void {
  const parsed = new URL(raw);
  if (!['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
    throw new Error(`${varName} host '${parsed.hostname}' is not loopback. Refusing destructive test run.`);
  }
}

async function run() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    blocked('DATABASE_URL is not set. Live adjustment note valuation verification is BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  assertLoopbackUrl(dbUrl, 'DATABASE_URL');
  const executor = await getDefaultExecutor();
  if (!executor) {
    blocked('Unable to connect to database executor. Live adjustment note valuation verification is BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  if (!migrationUrl || migrationUrl.trim() === '') {
    blocked('MIGRATION_DATABASE_URL is not set. Direct ledger verification is BLOCKED.');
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
    const user = await userRepo.createUser({ username: `adjval_usr_${unique}`, passwordHash: 'dummy_hash_adjval_1', role: 'platform_admin' });
    userIds.push(user.id);
    const userId = user.id;

    // One company per scenario so every ledger balance is read in isolation.
    async function scenario(tag: string, issueQty: number, method: 'FIFO' | 'MA' = 'FIFO') {
      const comp = await companyRepo.create({ code: `AV${tag}-${unique}`.slice(0, 20), nameAr: `شركة اختبار تسوية المورد ${tag} ${unique}`, createdBy: userId });
      companyIds.push(comp.id);
      const companyId = comp.id;
      const mk = (code: string, nameAr: string, accountType: any) =>
        defaultAccountService.createAccount(companyId, { code: `${code}-${unique}`.slice(0, 20), nameAr, accountType, isPostable: true }, userId);
      const invAcc = await mk('INV', 'المخزون', 'asset');
      const clrAcc = await mk('CLR', 'المشتريات المعلقة', 'liability');
      const apAcc = await mk('AP', 'الدائنين', 'liability');
      const cogsAcc = await mk('COGS', 'تكلفة البضاعة المباعة', 'expense');
      const opAcc = await mk('OPX', 'استهلاك تشغيلي', 'expense');
      await defaultCompanySettingsRepository.upsert(
        companyId,
        {
          inventoryAccountId: invAcc.id,
          purchasesClearingAccountId: clrAcc.id,
          accountsPayableAccountId: apAcc.id,
          cogsAccountId: cogsAcc.id,
          operatingExpenseAccountId: opAcc.id,
        },
        userId
      );
      const now = new Date();
      const y = now.getUTCFullYear();
      const m = String(now.getUTCMonth() + 1).padStart(2, '0');
      const lastDay = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
      await defaultPeriodService.createPeriod(
        companyId,
        { code: `${y}-${m}-AV${tag}-${unique}`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(lastDay).padStart(2, '0')}` },
        userId
      );
      const supplier = await defaultSupplierService.createSupplier(companyId, { code: `SUP${tag}-${unique}`.slice(0, 20), nameAr: 'مورد التسوية' }, userId);
      const warehouse = await defaultWarehouseService.createWarehouse(companyId, { code: `WH${tag}-${unique}`.slice(0, 20), nameAr: 'مستودع التسوية' }, userId);
      const item = await defaultItemService.createItem(companyId, { code: `ITM${tag}-${unique}`.slice(0, 20), nameAr: 'صنف التسوية', uom: 'وحدة' }, userId);
      if (method === 'MA') {
        const maProfile = await defaultInventoryValuationRepository.createProfile(companyId, { name: 'MA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isDefault: true });
        await defaultInventoryValuationRepository.assignItemProfile(companyId, item.id, maProfile.id, userId);
      } else {
        await ensureTestCostingProfile(companyId, [item.id], userId);
      }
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
        { supplierId: supplier.id, supplierInvoiceNo: `AV-INV-${tag}-${unique}`, lines: [{ grnLineId, qty: 10, unitCost: 100 }] },
        userId
      );
      const postedInv = await defaultInvoiceService.postInvoice(companyId, invDraft.id, userId);
      if (issueQty > 0) {
        await defaultStockService.issueStock(companyId, { warehouseId: warehouse.id, itemId: item.id, qty: issueQty, reason: 'صرف اختبار' }, userId);
      }
      const ledger = async (accountId: string) => {
        const r = await sql.query(
          `SELECT COALESCE(SUM(l.debit - l.credit), 0)::float8 AS bal
             FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id AND e.company_id = l.company_id
            WHERE l.company_id = $1 AND l.account_id = $2 AND e.status = 'posted'`,
          [companyId, accountId]
        );
        return Number(r.rows[0].bal);
      };
      const valuation = async () => {
        const r = await sql.query(
          `SELECT COALESCE(SUM(total_cost), 0)::float8 AS v, COALESCE(SUM(quantity), 0)::float8 AS q FROM inv_valuation_balances WHERE company_id = $1`,
          [companyId]
        );
        return { value: Number(r.rows[0].v), qty: Number(r.rows[0].q) };
      };
      const postNote = async (direction: 'increase' | 'decrease', netAmount: number) => {
        const draft = await defaultAdjustmentNoteService.createDraft(
          companyId,
          { direction, partyType: 'supplier', invoiceId: postedInv.id, netAmount, taxAmount: 0, reason: 'تسوية سعر المورد' },
          userId
        );
        return await defaultAdjustmentNoteService.post(companyId, draft.id, userId);
      };
      return { companyId, invAcc, cogsAcc, apAcc, ledger, valuation, postNote };
    }

    // A: goods all on hand. The note reduces inventory only.
    const a = await scenario('A', 0);
    const a0 = { gl: await a.ledger(a.invAcc.id), val: await a.valuation() };
    await check('A0: before the note, ledger inventory 1000 equals valuation 1000', a0.gl === 1000 && a0.val.value === 1000, `gl=${a0.gl} val=${a0.val.value}`);
    await a.postNote('decrease', 100);
    const a1 = { gl: await a.ledger(a.invAcc.id), val: await a.valuation(), cogs: await a.ledger(a.cogsAcc.id) };
    await check('A1: decrease note 100 on goods all on hand: ledger inventory 900 and valuation 900 (equal)', a1.gl === 900 && a1.val.value === 900, `gl=${a1.gl} val=${a1.val.value}`);
    await check('A2: valuation quantity is unchanged by the note and no cost of sales is booked', a1.val.qty === 10 && a1.cogs === 0, `qty=${a1.val.qty} cogs=${a1.cogs}`);
    await a.postNote('increase', 50);
    const a3 = { gl: await a.ledger(a.invAcc.id), val: await a.valuation() };
    await check('A3: increase note 50 afterwards: ledger inventory 950 and valuation 950 (equal)', a3.gl === 950 && a3.val.value === 950, `gl=${a3.gl} val=${a3.val.value}`);

    // B: 4 of 10 units already issued. 6/10 of the note belongs to inventory, 4/10 to cost of sales.
    const b = await scenario('B', 4);
    const b0 = { gl: await b.ledger(b.invAcc.id), val: await b.valuation() };
    await check('B0: after issuing 4 of 10, ledger inventory 600 equals valuation 600', b0.gl === 600 && b0.val.value === 600, `gl=${b0.gl} val=${b0.val.value}`);
    await b.postNote('decrease', 100);
    const b1 = { gl: await b.ledger(b.invAcc.id), val: await b.valuation(), cogs: await b.ledger(b.cogsAcc.id), ap: await b.ledger(b.apAcc.id) };
    await check('B1: decrease note 100 with 4 of 10 issued: ledger inventory 540 and valuation 540 (equal)', b1.gl === 540 && b1.val.value === 540, `gl=${b1.gl} val=${b1.val.value}`);
    await check('B2: the consumed 4/10 of the note (40) is credited to cost of sales, not inventory', b1.cogs === -40, `cogs balance=${b1.cogs}`);
    await check('B3: the supplier control account is debited the full 100', b1.ap === -1000 + 100, `ap balance=${b1.ap}`);
    await b.postNote('increase', 50);
    const b4 = { gl: await b.ledger(b.invAcc.id), val: await b.valuation(), cogs: await b.ledger(b.cogsAcc.id) };
    await check('B4: increase note 50: ledger inventory 570 and valuation 570 (equal), cost of sales moves by +20 (from -40 to -20)', b4.gl === 570 && b4.val.value === 570 && b4.cogs === -20, `gl=${b4.gl} val=${b4.val.value} cogs=${b4.cogs}`);

    // D: the same 4-of-10 case with moving average costing.
    const d = await scenario('D', 4, 'MA');
    await d.postNote('decrease', 100);
    const d1 = { gl: await d.ledger(d.invAcc.id), val: await d.valuation(), cogs: await d.ledger(d.cogsAcc.id) };
    await check('D1: moving average, decrease note 100 with 4 of 10 issued: ledger inventory 540 and valuation 540 (equal), 40 to cost of sales', d1.gl === 540 && d1.val.value === 540 && d1.cogs === -40, `gl=${d1.gl} val=${d1.val.value} cogs=${d1.cogs}`);

    // C: everything issued. The whole note is cost of sales and inventory stays 0.
    const c = await scenario('C', 10);
    await c.postNote('decrease', 100);
    const c1 = { gl: await c.ledger(c.invAcc.id), val: await c.valuation(), cogs: await c.ledger(c.cogsAcc.id) };
    await check('C1: decrease note when all 10 are issued: inventory stays 0 in ledger and valuation, the 100 goes to cost of sales', c1.gl === 0 && c1.val.value === 0 && c1.cogs === -100, `gl=${c1.gl} val=${c1.val.value} cogs=${c1.cogs}`);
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
        await client.query('ALTER TABLE adjustment_notes DISABLE TRIGGER trg_adjustment_notes_posted_guard');
        await client.query('ALTER TABLE purch_supplier_credit_notes DISABLE TRIGGER trg_purch_credit_note_append_only');
        await client.query('ALTER TABLE purch_supplier_credit_refunds DISABLE TRIGGER trg_purch_credit_refund_append_only');
        await client.query('ALTER TABLE purch_supplier_credit_applications DISABLE TRIGGER trg_purch_credit_app_append_only');
        for (const t of [
          'purch_supplier_credit_notes',
          'inv_cost_adjustments',
          'inv_ma_source_events',
          'adjustment_notes',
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
        await client.query('ALTER TABLE adjustment_notes ENABLE TRIGGER trg_adjustment_notes_posted_guard');
        await client.query('COMMIT');
      } catch (cleanupErr) {
        cleanupFailed = true;
        try { await client.query('ROLLBACK'); } catch {}
        console.error('[cleanup] Failed cleaning up verifySupplierAdjustmentValuation1:', cleanupErr);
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
  console.error('[verifySupplierAdjustmentValuation1] Fatal error:', err);
  process.exit(1);
});
