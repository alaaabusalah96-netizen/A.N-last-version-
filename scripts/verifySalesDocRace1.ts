import { check, blocked, summary } from './lib/testkit.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCustomerService } from '../src/server/sales/customerService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultSalesDocumentService as svc } from '../src/server/sales/salesDocumentService.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';

async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('REFUSED: NODE_ENV=test only'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) {
    blocked('DATABASE_URL missing or not loopback. Sales document race proof is BLOCKED.');
    process.exit(summary().exitCode);
  }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `sdr_${sfx}`, passwordHash: await hashPassword('Sdr-Race-Pass-12345'), role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `SDR_${sfx}`, nameAr: 'سباق مستندات المبيعات', createdBy: actor })).id;
  await defaultAccountService.createAccount(cid, { code: '1200', nameAr: 'العملاء', accountType: 'asset', isPostable: true }, actor);
  const now = new Date(); const y = now.getUTCFullYear(); const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const last = new Date(Date.UTC(y, now.getUTCMonth() + 1, 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-SDR`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, actor);
  const cust = await defaultCustomerService.createCustomer(cid, { code: 'C-SDR', nameAr: 'عميل' } as any, actor);
  const item = await defaultItemService.createItem(cid, { code: 'I-SDR', nameAr: 'صنف', uom: 'قطعة' }, actor);
  const today = `${y}-${m}-${String(now.getUTCDate()).padStart(2, '0')}`;
  const input = { customerId: cust.id, docDate: today, lines: [{ itemId: item.id, qty: 2, unitPrice: 50, discountRate: 0, taxRate: 0 }] };

  // 1. concurrent quotation -> order conversion: exactly one order
  const q = await svc.create(cid, 'quotation', input, actor);
  const conv = await Promise.allSettled([svc.convertQuotationToOrder(cid, q.id, actor), svc.convertQuotationToOrder(cid, q.id, actor), svc.convertQuotationToOrder(cid, q.id, actor)]);
  await check('R1: 3 concurrent conversions of one quotation -> exactly 1 succeeds', conv.filter((r) => r.status === 'fulfilled').length === 1, conv.map((r) => r.status).join(','));
  const cnt = async (type: string, col: string, id: string) => withTenantTransaction(cid, async (tx) => Number((await tx.query<any>(`SELECT count(*)::int n FROM sales_documents WHERE company_id = $1 AND doc_type = $2 AND ${col} = $3`, [cid, type, id])).rows[0].n));
  const n1 = await cnt('order', 'source_id', q.id);
  await check('R2: exactly one order row exists for the quotation', n1 === 1, `n=${n1}`);

  // 2. concurrent invoice creation from one order: exactly one invoice
  const okConv = conv.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<any>;
  const orderId = okConv.value.id;
  const inv = await Promise.allSettled([svc.createInvoiceFromOrder(cid, orderId, actor), svc.createInvoiceFromOrder(cid, orderId, actor), svc.createInvoiceFromOrder(cid, orderId, actor)]);
  await check('R3: 3 concurrent invoice creations from one order -> exactly 1 succeeds', inv.filter((r) => r.status === 'fulfilled').length === 1, inv.map((r) => r.status).join(','));
  const n2 = await withTenantTransaction(cid, async (tx) => Number((await tx.query<any>('SELECT count(*)::int n FROM sales_invoices WHERE company_id = $1', [cid])).rows[0].n));
  await check('R4: exactly one sales invoice row exists in the company', n2 === 1, `n=${n2}`);
  const au = await withTenantTransaction(cid, async (tx) => (await tx.query<any>("SELECT action FROM audit_logs WHERE company_id = $1 AND entity_type = 'sales_documents'", [cid])).rows.map((r: any) => r.action).sort());
  await check('R5: audit log has create, convert and invoice records, each exactly once', ['SALES_ORDER_INVOICE', 'SALES_QUOTATION_CONVERT', 'SALES_QUOTATION_CREATE'].every((a) => au.filter((x: string) => x === a).length === 1), au.join(','));
  console.log('[verify:sales-doc-race] done');
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
