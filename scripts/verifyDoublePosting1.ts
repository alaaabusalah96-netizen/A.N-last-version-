import { check, blocked, summary } from './lib/testkit.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCustomerService } from '../src/server/sales/customerService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultSalesInvoiceService as inv } from '../src/server/sales/salesInvoiceService.js';
import { defaultSupplierService } from '../src/server/purchasing/supplierService.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultGrnService } from '../src/server/purchasing/grnService.js';
import { defaultCompanySettingsRepository } from '../src/server/org/companySettingsRepository.js';
import { ensureTestCostingProfile } from './helpers/ensureTestCostingProfile.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';

async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('REFUSED: NODE_ENV=test only'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) {
    blocked('DATABASE_URL missing or not loopback. Double posting proof is BLOCKED.');
    process.exit(summary().exitCode);
  }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `dpg_${sfx}`, passwordHash: await hashPassword('Dpg-Pass-12345'), role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `DPG_${sfx}`, nameAr: 'ترحيل مزدوج', createdBy: actor })).id;
  const accts: Array<[string, string, string]> = [['1200', 'العملاء', 'asset'], ['4000', 'إيرادات المبيعات', 'revenue'], ['1300', 'المخزون', 'asset'], ['5000', 'تكلفة المبيعات', 'expense']];
  for (const [code, nameAr, accountType] of accts) {
    await defaultAccountService.createAccount(cid, { code, nameAr, accountType: accountType as any, isPostable: true }, actor);
  }
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-DPG`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, actor);
  const cust = await defaultCustomerService.createCustomer(cid, { code: 'C-DPG', nameAr: 'عميل' } as any, actor);
  const item = await defaultItemService.createItem(cid, { code: 'I-DPG', nameAr: 'صنف', uom: 'قطعة' }, actor);
  const today = `${y}-${m}-${String(now.getUTCDate()).padStart(2, '0')}`;
  // QA-M3-02: a direct invoice ships from a chosen warehouse, so the item needs stock there
  const clr = await defaultAccountService.createAccount(cid, { code: '2120', nameAr: 'مشتريات معلقة', accountType: 'liability', isPostable: true }, actor);
  const invAcc = (await defaultAccountService.listAccounts(cid) as any[]).find((a: any) => a.code === '1300');
  await defaultCompanySettingsRepository.upsert(cid, { inventoryAccountId: invAcc.id, purchasesClearingAccountId: clr.id, cogsAccountId: ((await defaultAccountService.listAccounts(cid)) as any[]).find((a: any) => a.code === '5000').id } as any, actor);
  const sup = await defaultSupplierService.createSupplier(cid, { code: 'S-DPG', nameAr: 'مورد' }, actor);
  const wh = await defaultWarehouseService.createWarehouse(cid, { code: 'W-DPG', nameAr: 'مستودع' }, actor);
  await ensureTestCostingProfile(cid, [item.id], actor);
  const grn = await defaultGrnService.createGrn(cid, { supplierId: sup.id, warehouseId: wh.id, lines: [{ itemId: item.id, qty: 10, unitCost: 60 }] }, actor);
  await defaultGrnService.postGrn(cid, grn.id, actor);
  const draft = await inv.createInvoice(cid, { customerId: cust.id, warehouseId: wh.id, invoiceDate: today, lines: [{ itemId: item.id, qty: 2, unitPrice: 100, taxRate: 0 }] }, actor);

  const posts = await Promise.allSettled([inv.postInvoice(cid, draft.id, actor), inv.postInvoice(cid, draft.id, actor), inv.postInvoice(cid, draft.id, actor)]);
  await check('P1: 3 concurrent posts of one invoice -> exactly 1 succeeds', posts.filter((p) => p.status === 'fulfilled').length === 1, posts.map((p) => p.status === 'rejected' ? 'rejected:' + String((p as any).reason?.message).slice(0, 120) : p.status).join(','));

  const after = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT status, total_amount::text AS total FROM sales_invoices WHERE company_id = $1 AND id = $2', [cid, draft.id])).rows[0]);
  await check('P2: the invoice ends up posted once', after.status === 'posted', `status=${after.status}`);

  // Derived: the delivery note books the cost (2 x 60 = 120) on the day the goods leave, so the
  // invoice entry carries only AR debit = total and revenue credit = total, i.e. 2 lines.
  const ledger = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT COALESCE(SUM(l.debit),0)::text AS debit, count(*)::int AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.company_id = $1 AND l.entry_id = (SELECT journal_entry_id FROM sales_invoices WHERE company_id = $1 AND id = $2)', [cid, draft.id])).rows[0]);
  await check('P3: the invoice entry holds AR=total and revenue=total only (2 lines), cost lives on the delivery', Number(ledger.debit) === Number(after.total) && ledger.n === 2, `debit=${ledger.debit} total=${after.total} lines=${ledger.n}`);

  const entries = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT count(*)::int AS n FROM journal_entries WHERE company_id = $1', [cid])).rows[0].n);
  // Derived: three documents carry the movement - the GRN, the delivery note that books COGS for the
  // 2 units, and the invoice. Before item 4 the invoice carried the cost, so this was 2.
  await check('P4: exactly three journal entries exist for the posting', Number(entries) === 3, `(1 GRN + 1 delivery COGS + 1 invoice) entries=${entries}`);

  // Derived invariant for the bug this pins: 2 units at cost 60 must reach COGS exactly once (120),
  // not twice. Summed over the whole company so a second posting anywhere is caught.
  const cogs = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT COALESCE(SUM(l.debit),0)::text AS debit, COALESCE(SUM(l.credit),0)::text AS credit FROM journal_lines l JOIN accounts a ON a.id = l.account_id AND a.company_id = l.company_id WHERE l.company_id = $1 AND a.code = $2', [cid, '5000'])).rows[0]);
  await check('P5: cost of goods sold is posted exactly once (120 debit, 0 credit) for the direct invoice', Number(cogs.debit) === 120 && Number(cogs.credit) === 0, `cogs debit=${cogs.debit} credit=${cogs.credit}`);

  console.log('[verify:double-posting] done');
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
