import { describe, it, expect, vi } from 'vitest';

// The service opens its own tenant transaction; the mocked executor is what the resolver sees.
const hoisted = vi.hoisted(() => ({ tx: { query: vi.fn() } as any }));
vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: async (_companyId: string, fn: any) => fn(hoisted.tx),
}));

import { SalesInvoiceService } from '../salesInvoiceService.js';

const COMP_ID = '11111111-1111-4111-8111-111111111111';
const CUST_ID = '22222222-2222-4222-8222-222222222222';
const INV_ID = '33333333-3333-4333-8333-333333333333';
const WH_ID = '44444444-4444-4444-8444-444444444444';

/**
 * The receivables resolver used to end in "first active postable asset account" when a company had
 * configured neither an AR account nor an account coded 1200 / named عملاء. That branch debits
 * whatever asset happens to sort first — cash, inventory, machinery — so an invoice could report
 * money as collected, or receivables as stock, without anyone being told. The revenue resolver never
 * guessed; this one did.
 *
 * These tests pin the rule: when receivables cannot be identified, posting refuses and says what to
 * configure. A company with an unset AR account must never get a silent posting to a non-AR asset.
 */
describe('AR resolver — an unconfigured receivables account must not fall back to an arbitrary asset', () => {
  const invoice = {
    id: INV_ID,
    companyId: COMP_ID,
    customerId: CUST_ID,
    status: 'draft',
    invoiceDate: '2026-12-02',
    deliveryId: 'dn-9',
    warehouseId: WH_ID,
    subtotal: 100,
    taxAmount: 14,
    totalAmount: 114,
    cogsPostedAt: null,
    lines: [{ id: 'line-1', itemId: 'item-1', qty: 2, unitPrice: 50, taxRate: 14, deliveryLineId: 'dl-9' }],
  };

  // No 1200 account and no account named عملاء/مدين: the name/code branch finds nothing.
  const ACCOUNTS = [
    { id: 'acc-cash', code: '1100', nameAr: 'النقدية بالصندوق', accountType: 'asset', isActive: true, isPostable: true },
    { id: 'acc-inv', code: '1300', nameAr: 'المخزون', accountType: 'asset', isActive: true, isPostable: true },
    { id: 'acc-rev', code: '4100', nameAr: 'إيراد المبيعات', accountType: 'revenue', isActive: true, isPostable: true },
    { id: 'acc-vat', code: '2200', nameAr: 'ضريبة القيمة المضافة', accountType: 'liability', isActive: true, isPostable: true },
    { id: 'acc-cogs', code: '5100', nameAr: 'تكلفة البضاعة المباعة', accountType: 'expense', isActive: true, isPostable: true },
  ];

  function build() {
    const invoiceRepo = {
      findByIdForUpdate: vi.fn().mockResolvedValue(invoice),
      findById: vi.fn().mockResolvedValue(invoice),
      linkLineToDelivery: vi.fn().mockResolvedValue(undefined),
      updateDraftTotals: vi.fn().mockResolvedValue(undefined),
      markPosted: vi.fn().mockResolvedValue(undefined),
    } as any;
    const customerRepo = {
      findById: vi.fn().mockResolvedValue({ id: CUST_ID, isActive: true, creditLimit: 0, nameAr: 'عميل' }),
    } as any;
    const journalRepo = { allocateSequenceNumber: vi.fn().mockResolvedValue('SINV-000001') } as any;
    const journalService = {
      createDraftEntry: vi.fn().mockResolvedValue({ id: 'je-1' }),
      postEntry: vi.fn().mockResolvedValue({ id: 'je-1' }),
    } as any;
    const auditService = { record: vi.fn().mockResolvedValue(undefined) } as any;
    const deliveryService = {
      createDelivery: vi.fn().mockResolvedValue({ id: 'dn-1', lines: [{ id: 'dl-1', itemId: 'item-1' }] }),
      postDelivery: vi.fn().mockResolvedValue({ id: 'dn-1', status: 'posted' }),
    } as any;

    const tx = hoisted.tx;
    tx.query.mockReset();
    tx.query.mockImplementation(async (sql: string, params?: any[]) => {
      if (/FROM sales_delivery_notes/.test(sql)) {
        return { rows: [{ delivery_date: '2026-12-02', status: 'posted', customer_id: CUST_ID, cogsJournalEntryId: 'je-delivery' }] };
      }
      if (/FROM company_settings/.test(sql)) {
        // Receivables deliberately unset; every other role is configured.
        return {
          rows: [
            {
              arAccountId: null,
              revAccountId: 'acc-rev',
              taxAccountId: 'acc-vat',
              salesTaxAccountId: 'acc-vat',
              vatAccountId: 'acc-vat',
              cogsAccountId: 'acc-cogs',
              inventoryAccountId: 'acc-inv',
            },
          ],
        };
      }
      if (/FROM accounts/.test(sql)) {
        if (/id = \$2/.test(sql)) {
          const row = ACCOUNTS.find((a) => a.id === params?.[1]);
          return { rows: row ? [row] : [] };
        }
        if (/code = '1200'/.test(sql)) return { rows: [] };
        if (/account_type = 'asset' ORDER BY code ASC/.test(sql)) return { rows: [{ id: 'acc-cash' }] };
        return { rows: ACCOUNTS };
      }
      if (/FROM inv_items/.test(sql)) return { rows: [{ id: 'item-1', code: 'IT-1', is_active: true }] };
      if (/FROM sales_delivery_lines dl/.test(sql)) {
        return {
          rows: [
            {
              id: 'dl-9',
              qty: '2',
              unit_cost: '30',
              frozen_total_cost: '60',
              valuation_movement_id: 'vm-1',
              dl_item_id: 'item-1',
              dn_customer_id: CUST_ID,
              dn_status: 'posted',
            },
          ],
        };
      }
      return { rows: [] };
    });

    const service = new SalesInvoiceService(
      invoiceRepo,
      customerRepo,
      journalRepo,
      journalService,
      auditService,
      deliveryService
    );
    return { service, journalService, tx };
  }

  it('refuses to post and names the receivables account instead of using the first asset account', async () => {
    const { service } = build();
    const err: any = await service
      .postInvoice(COMP_ID, INV_ID, 'actor-1')
      .then(() => null)
      .catch((e: any) => e);
    expect(err?.message ?? '').toMatch(/حساب العملاء/);
  });

  it('never debits receivables to a non-receivable asset account', async () => {
    const { service, journalService } = build();
    await service.postInvoice(COMP_ID, INV_ID, 'actor-1').catch(() => undefined);
    const drafts: any[] = (journalService.createDraftEntry as any).mock.calls.map((c: any[]) => c[1]);
    const debitedNonArAsset = drafts
      .flatMap((d: any) => d?.lines ?? [])
      .some((l: any) => l.accountId === 'acc-cash' && Number(l.debit ?? 0) > 0);
    expect(debitedNonArAsset).toBe(false);
  });
});
