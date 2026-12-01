import { check, blocked, summary } from './lib/testkit.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCustomerService } from '../src/server/sales/customerService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultSalesInvoiceService as inv } from '../src/server/sales/salesInvoiceService.js';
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
  const draft = await inv.createInvoice(cid, { customerId: cust.id, invoiceDate: today, lines: [{ itemId: item.id, qty: 2, unitPrice: 100, taxRate: 0 }] }, actor);

  const posts = await Promise.allSettled([inv.postInvoice(cid, draft.id, actor), inv.postInvoice(cid, draft.id, actor), inv.postInvoice(cid, draft.id, actor)]);
  await check('P1: 3 concurrent posts of one invoice -> exactly 1 succeeds', posts.filter((p) => p.status === 'fulfilled').length === 1, posts.map((p) => p.status).join(','));

  const after = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT status, total_amount::text AS total FROM sales_invoices WHERE company_id = $1 AND id = $2', [cid, draft.id])).rows[0]);
  await check('P2: the invoice ends up posted once', after.status === 'posted', `status=${after.status}`);

  const ledger = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT COALESCE(SUM(l.debit),0)::text AS debit, count(*)::int AS n FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id WHERE l.company_id = $1', [cid])).rows[0]);
  await check('P3: the ledger holds exactly one set of entries (debits equal the invoice total)', Number(ledger.debit) === Number(after.total), `debit=${ledger.debit} total=${after.total} lines=${ledger.n}`);

  const entries = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT count(*)::int AS n FROM journal_entries WHERE company_id = $1', [cid])).rows[0].n);
  await check('P4: only one journal entry document exists for the posting', Number(entries) === 1, `entries=${entries}`);

  console.log('[verify:double-posting] done');
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
