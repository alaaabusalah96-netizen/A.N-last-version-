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

  // 0. edit: a draft quotation can be edited (total recomputed), a converted one cannot
  const q0 = await svc.create(cid, 'quotation', input, actor);
  const edited = await svc.update(cid, 'quotation', q0.id, { ...input, lines: [{ itemId: item.id, qty: 3, unitPrice: 10, discountRate: 0, taxRate: 0 }], expectedUpdatedAt: q0.updatedAt }, actor);
  await check('E1: editing a draft quotation recomputes the total and replaces lines', edited.totalAmount === 30 && edited.lines.length === 1 && edited.lines[0].qty === 3, `total=${edited.totalAmount}`);
  await svc.convertQuotationToOrder(cid, q0.id, actor);
  const blockedEdit = await svc.update(cid, 'quotation', q0.id, { ...input, expectedUpdatedAt: edited.updatedAt }, actor).then(() => false, () => true);
  await check('E2: a converted quotation cannot be edited', blockedEdit);
  const badDoc = await svc.create(cid, 'quotation', input, actor);
  const badEdit = await svc
    .update(cid, 'quotation', badDoc.id, { ...input, lines: [{ itemId: item.id, qty: 0, unitPrice: 10 }], expectedUpdatedAt: badDoc.updatedAt }, actor)
    .then(() => 'ok', (e: any) => String(e?.message || e));
  await check('E3: an edit with qty 0 and a valid expectedUpdatedAt is refused for the quantity, not for a missing version', badEdit !== 'ok' && /الكمية/.test(badEdit) && !/expectedUpdatedAt/.test(badEdit), badEdit);

  // 0a2. optimistic locking is mandatory: an update without the loaded version is refused
  const noVersion = await svc.update(cid, 'quotation', (await svc.create(cid, 'quotation', input, actor)).id, { ...input, lines: [{ itemId: item.id, qty: 4, unitPrice: 10 }] }, actor).then(() => 'ok', (e: any) => String(e?.message || e));
  await check('L0: an update without expectedUpdatedAt is refused', noVersion !== 'ok' && /expectedUpdatedAt/.test(noVersion), noVersion);

  // 0b. lost update: two editors load the same draft; the second save is refused, not silently overwritten
  const qv = await svc.create(cid, 'quotation', input, actor);
  const loadedA = qv.updatedAt; const loadedB = qv.updatedAt;
  const lineQty = (n: number) => [{ itemId: item.id, qty: n, unitPrice: 10, discountRate: 0, taxRate: 0 }];
  const editA = await svc.update(cid, 'quotation', qv.id, { ...input, lines: lineQty(5), expectedUpdatedAt: loadedA }, actor);
  await check('L1: first editor saves with the version it loaded', editA.totalAmount === 50 && editA.updatedAt !== loadedA);
  const editB = await svc.update(cid, 'quotation', qv.id, { ...input, lines: lineQty(7), expectedUpdatedAt: loadedB }, actor).then(() => 'ok', (e: any) => String(e?.message || e));
  await check('L2: second editor with the stale version is refused with an Arabic message', editB !== 'ok' && /مستخدم آخر/.test(editB), editB);
  const afterB = await withTenantTransaction(cid, async (tx) => (await tx.query<any>('SELECT total_amount::float t FROM sales_documents WHERE company_id = $1 AND id = $2', [cid, qv.id])).rows[0].t);
  await check('L3: the first editor\'s data is kept (total 50, not overwritten by 70)', afterB === 50, `total=${afterB}`);
  const race = await Promise.allSettled([
    svc.update(cid, 'quotation', qv.id, { ...input, lines: lineQty(2), expectedUpdatedAt: editA.updatedAt }, actor),
    svc.update(cid, 'quotation', qv.id, { ...input, lines: lineQty(3), expectedUpdatedAt: editA.updatedAt }, actor),
  ]);
  await check('L4: two truly concurrent edits from the same version -> exactly one succeeds', race.filter((r) => r.status === 'fulfilled').length === 1, race.map((r) => r.status).join(','));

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
  await check('R5: audit log has three successful updates (E1, L1, one L4 winner; refused stale edits write none), two conversions and one invoice record', au.filter((x: string) => x === 'SALES_ORDER_INVOICE').length === 1 && au.filter((x: string) => x === 'SALES_QUOTATION_UPDATE').length === 3 && au.filter((x: string) => x === 'SALES_QUOTATION_CONVERT').length === 2, au.join(','));
  // 3. audit trail of cancel / reject: recorded with the right user, company, entity and data, and no secrets
  const qRej = await svc.create(cid, 'quotation', input, actor);
  await svc.rejectQuotation(cid, qRej.id, actor);
  const qOrd = await svc.create(cid, 'quotation', input, actor);
  const ordC = await svc.convertQuotationToOrder(cid, qOrd.id, actor);
  await svc.cancelOrder(cid, ordC.id, actor);
  const auditRow = async (action: string, entityId: string) => withTenantTransaction(cid, async (tx) => (await tx.query<any>(
    'SELECT actor_user_id, company_id, entity_type, entity_id, metadata FROM audit_logs WHERE company_id = $1 AND action = $2 AND entity_id = $3', [cid, action, entityId])).rows);
  const rej = await auditRow('SALES_QUOTATION_REJECT', qRej.id);
  const can = await auditRow('SALES_ORDER_CANCEL', ordC.id);
  await check('A1: rejecting a quotation records exactly one event with the actor, company, entity and from/to',
    rej.length === 1 && rej[0].actor_user_id === actor && rej[0].company_id === cid && rej[0].entity_type === 'sales_documents' && rej[0].metadata?.from === 'draft' && rej[0].metadata?.to === 'rejected', JSON.stringify(rej));
  await check('A2: cancelling an order records exactly one event with the actor, company, entity and from/to',
    can.length === 1 && can[0].actor_user_id === actor && can[0].company_id === cid && can[0].entity_type === 'sales_documents' && can[0].metadata?.from === 'open' && can[0].metadata?.to === 'cancelled', JSON.stringify(can));
  const again = await svc.cancelOrder(cid, ordC.id, actor).then(() => 'ok', () => 'refused');
  const can2 = await auditRow('SALES_ORDER_CANCEL', ordC.id);
  await check('A3: a refused second cancel leaves no extra audit event', again === 'refused' && can2.length === 1, `again=${again} n=${can2.length}`);
  const allMeta = JSON.stringify([...rej, ...can]).toLowerCase();
  await check('A4: the cancel/reject events hold no password, token or cookie', !/password|token|cookie|secret|authorization/.test(allMeta));
  console.log('[verify:sales-doc-race] done');
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
