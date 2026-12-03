import { check, blocked, summary } from './lib/testkit.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { defaultAccountService } from '../src/server/accounting/accountService.js';
import { defaultPeriodService } from '../src/server/accounting/periodService.js';
import { defaultCustomerService } from '../src/server/sales/customerService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { defaultWarehouseService } from '../src/server/inventory/warehouseService.js';
import { defaultSalesDocumentService as svc } from '../src/server/sales/salesDocumentService.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { resolveCompanyToday } from '../src/server/lib/calendarDate.js';

async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('REFUSED: NODE_ENV=test only'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) {
    blocked('DATABASE_URL missing or not loopback. Order date/reservation proof is BLOCKED.');
    process.exit(summary().exitCode);
  }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actor = (await new UserRepository().createUser({ username: `ord_${sfx}`, passwordHash: await hashPassword('Ord-Pass-12345'), role: 'platform_admin' as any })).id;
  const cid = (await new CompanyRepository().create({ code: `ORD_${sfx}`, nameAr: 'أوامر بيع', createdBy: actor })).id;
  await defaultAccountService.createAccount(cid, { code: '1200', nameAr: 'العملاء', accountType: 'asset' as any, isPostable: true }, actor);
  const now = new Date();
  // Business date in the company calendar (Africa/Cairo by default), never the runner's UTC date:
  // the quotation's validity is judged against the company's calendar day, so the past date below
  // must be the day before that business date.
  const today = await resolveCompanyToday(cid);
  const y = Number(today.slice(0, 4));
  const m = today.slice(5, 7);
  const last = new Date(Date.UTC(y, Number(m), 0)).getUTCDate();
  await defaultPeriodService.createPeriod(cid, { code: `${y}-${m}-ORD`, startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` }, actor);
  const cust = await defaultCustomerService.createCustomer(cid, { code: 'C-ORD', nameAr: 'عميل أوامر' } as any, actor);
  const item = await defaultItemService.createItem(cid, { code: 'I-ORD', nameAr: 'صنف أوامر', uom: 'قطعة' }, actor);
  await defaultWarehouseService.createWarehouse(cid, { code: 'WH-ORD', nameAr: 'مستودع أوامر' } as any, actor);
  const [ty, tm, td] = today.split('-').map(Number);
  const past = new Date(Date.UTC(ty, tm - 1, td - 1)).toISOString().slice(0, 10);
  const lines = [{ itemId: item.id, qty: 3, unitPrice: 40, discountRate: 0, taxRate: 0 }];

  const expired = await svc.create(cid, 'quotation', { customerId: cust.id, docDate: past, validUntil: past, lines }, actor);
  const expiredConv = await svc.convertQuotationToOrder(cid, expired.id, actor).then(() => null, (e) => e);
  await check('D1: a quotation whose valid_until has passed is refused for conversion', expiredConv instanceof Error, String(expiredConv?.message ?? 'converted'));

  // D5/D6: expiry follows the company's own calendar day (company_settings.timezone), not the database CURRENT_DATE.
  const zones = await withTenantTransaction(cid, async (tx) => (await tx.query<any>(
    `SELECT CURRENT_DATE::text AS db, (now() AT TIME ZONE 'Etc/GMT+12')::date::text AS behind, (now() AT TIME ZONE 'Pacific/Kiritimati')::date::text AS ahead`)).rows[0]);
  const useAhead = zones.ahead !== zones.db;
  const zone = useAhead ? 'Pacific/Kiritimati' : 'Etc/GMT+12';
  const localDay = useAhead ? zones.ahead : zones.behind;
  await withTenantTransaction(cid, async (tx) => { await tx.query(
    `INSERT INTO company_settings (company_id, timezone) VALUES ($1, $2) ON CONFLICT (company_id) DO UPDATE SET timezone = EXCLUDED.timezone`, [cid, zone]); });
  if (useAhead) {
    // company day is later than the database day: a quotation valid until the database day is already expired for the company
    const e2 = await svc.create(cid, 'quotation', { customerId: cust.id, docDate: past, validUntil: zones.db, lines }, actor);
    const r2 = await svc.convertQuotationToOrder(cid, e2.id, actor).then(() => null, (e) => e);
    await check('D5: company day is ahead of the database day, a quotation valid until the database day is refused', r2 instanceof Error, `zone=${zone} companyDay=${localDay} dbDay=${zones.db} ${String(r2?.message ?? 'converted')}`);
  } else {
    // company day is earlier than the database day: a quotation valid until the company day is still valid
    const e2 = await svc.create(cid, 'quotation', { customerId: cust.id, docDate: past, validUntil: localDay, lines }, actor);
    const r2 = await svc.convertQuotationToOrder(cid, e2.id, actor).then((o) => o, (e) => e);
    await check('D6: company day is behind the database day, a quotation valid until the company day still converts', !(r2 instanceof Error), `zone=${zone} companyDay=${localDay} dbDay=${zones.db} ${String((r2 as any)?.message ?? 'converted')}`);
  }
  await withTenantTransaction(cid, async (tx) => { await tx.query(`UPDATE company_settings SET timezone = 'Africa/Cairo' WHERE company_id = $1`, [cid]); });

  const q = await svc.create(cid, 'quotation', { customerId: cust.id, docDate: past, lines }, actor);
  const order = await svc.convertQuotationToOrder(cid, q.id, actor);
  const orderDate = String((order as any).docDate).slice(0, 10);
  await check('D2: the order is dated today, not the quotation date', orderDate === today, `orderDate=${orderDate} quotationDate=${past} today=${today}`);
  await check('D3: the order keeps the customer and line values of the quotation', order.customerId === cust.id && order.lines.length === 1 && Number(order.lines[0].qty) === 3 && Number(order.lines[0].unitPrice) === 40, `customer=${order.customerId} lines=${order.lines.length}`);
  const invoiced = await svc.createInvoiceFromOrder(cid, order.id, actor);
  const invRes = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT invoice_date::text AS d, status FROM sales_invoices WHERE company_id = $1 ORDER BY created_at DESC LIMIT 1', [cid])).rows[0]);
  await check('D4: the invoice created from the order is dated today and is a draft', String(invRes.d).slice(0, 10) === today && invRes.status === 'draft', `invoiceDate=${invRes.d} status=${invRes.status}`);

  const moves = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT count(*)::int AS n FROM inv_stock_movements WHERE company_id = $1', [cid])).rows[0].n);
  const balances = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT COALESCE(SUM(qty),0)::text AS q FROM inv_stock_balances WHERE company_id = $1', [cid])).rows[0].q);
  await check('S1: order + draft invoice create no stock movement (no reservation is held)', Number(moves) === 0, `movements=${moves}`);
  await check('S2: stock on hand stays zero until a stock document posts', Number(balances) === 0, `onHand=${balances}`);
  await check('S3: the order is marked invoiced and linked to the invoice', (invoiced as any).status === 'invoiced' && Boolean((invoiced as any).invoiceId), `status=${(invoiced as any).status}`);

  console.log('[verify:order-reservation] done');
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
