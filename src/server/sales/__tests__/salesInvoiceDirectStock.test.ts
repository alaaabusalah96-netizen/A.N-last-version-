import { describe, it, expect, vi } from 'vitest';

// The service opens its own tenant transaction; in a unit test the callback just receives the
// mocked executor so the transaction boundary itself is not what is under test here.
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
 * QA-M3-02: posting an invoice whose lines carry stock items but no delivery line used to post
 * revenue with no stock deduction and no COGS (SINV-000024 / JE-000070). Posting must now either
 * find a warehouse and create+post the delivery note inside the same transaction, or refuse with an
 * Arabic message — never post revenue without cost.
 */
describe('SalesInvoiceService — a direct invoice with stock lines must produce cost and stock movement', () => {
  const invoiceWithStockLine = (warehouseId: string | null) => ({
    id: INV_ID,
    companyId: COMP_ID,
    customerId: CUST_ID,
    status: 'draft',
    invoiceDate: '2026-12-02',
    deliveryId: null,
    warehouseId,
    subtotal: 100,
    taxAmount: 14,
    totalAmount: 114,
    cogsPostedAt: null,
    lines: [
      {
        id: 'line-1',
        itemId: 'item-1',
        qty: 2,
        unitPrice: 50,
        deliveryLineId: null,
      },
    ],
  });

  function build(warehouseId: string | null) {
    const invoiceRepo = {
      findByIdForUpdate: vi.fn().mockResolvedValue(invoiceWithStockLine(warehouseId)),
      findById: vi.fn().mockResolvedValue(invoiceWithStockLine(warehouseId)),
      linkLineToDelivery: vi.fn().mockResolvedValue(undefined),
      updateDraftTotals: vi.fn().mockResolvedValue(undefined),
      markPosted: vi.fn().mockResolvedValue(undefined),
    } as any;
    const customerRepo = {
      findById: vi.fn().mockResolvedValue({ id: CUST_ID, isActive: true, creditLimit: 0 }),
    } as any;
    const journalRepo = {} as any;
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
    tx.query.mockImplementation(async (sql: string) => {
        if (/FROM inv_items/.test(sql)) return { rows: [{ id: 'item-1', code: 'IT-1', is_active: true }] };
        if (/FROM sales_delivery_lines dl/.test(sql)) {
          return {
            rows: [
              {
                id: 'dl-1',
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
    return { service, deliveryService, invoiceRepo, tx };
  }

  it('refuses to post a stock line with no warehouse instead of posting revenue without cost', async () => {
    const { service, deliveryService } = build(null);
    await expect(service.postInvoice(COMP_ID, INV_ID, 'actor-1')).rejects.toThrow(/المستودع/);
    expect(deliveryService.createDelivery).not.toHaveBeenCalled();
  });

  it('creates and posts the delivery note inside the invoice transaction and links the line', async () => {
    const { service, deliveryService, invoiceRepo } = build(WH_ID);
    await service.postInvoice(COMP_ID, INV_ID, 'actor-1').catch(() => undefined);
    expect(deliveryService.createDelivery).toHaveBeenCalledTimes(1);
    expect(deliveryService.postDelivery).toHaveBeenCalledTimes(1);
    expect(invoiceRepo.linkLineToDelivery).toHaveBeenCalledWith(
      COMP_ID,
      'line-1',
      'dl-1',
      expect.anything()
    );
  });
});

/**
 * Revenue cut-off: before this guard nothing compared the invoice date with the date of the
 * delivery note it is linked to, so revenue could be recognised on a date unrelated to the
 * shipment. A mismatch must stop the posting before any revenue entry is created.
 */
describe('SalesInvoiceService — revenue cut-off guard on the invoice date', () => {
  const invoiceLinkedToDelivery = (invoiceDate: string) => ({
    id: INV_ID,
    companyId: COMP_ID,
    customerId: CUST_ID,
    status: 'draft',
    invoiceDate,
    deliveryId: 'dn-9',
    warehouseId: WH_ID,
    subtotal: 100,
    taxAmount: 14,
    totalAmount: 114,
    cogsPostedAt: null,
    lines: [
      {
        id: 'line-1',
        itemId: 'item-1',
        qty: 2,
        unitPrice: 50,
        taxRate: 14,
        deliveryLineId: 'dl-9',
      },
    ],
  });

  const ACCOUNTS = [
    { id: 'acc-ar', code: '1200', nameAr: 'عملاء', accountType: 'asset', isActive: true, isPostable: true },
    { id: 'acc-rev', code: '4100', nameAr: 'إيراد', accountType: 'revenue', isActive: true, isPostable: true },
    { id: 'acc-vat', code: '2200', nameAr: 'ضريبة', accountType: 'liability', isActive: true, isPostable: true },
    { id: 'acc-cogs', code: '5100', nameAr: 'تكلفة', accountType: 'expense', isActive: true, isPostable: true },
    { id: 'acc-inv', code: '1300', nameAr: 'مخزون', accountType: 'asset', isActive: true, isPostable: true },
  ];

  function buildWithDeliveryDate(deliveryDate: string, invoiceDate = '2026-12-02') {
    const invoiceRepo = {
      findByIdForUpdate: vi.fn().mockResolvedValue(invoiceLinkedToDelivery(invoiceDate)),
      findById: vi.fn().mockResolvedValue(invoiceLinkedToDelivery(invoiceDate)),
      linkLineToDelivery: vi.fn().mockResolvedValue(undefined),
      updateDraftTotals: vi.fn().mockResolvedValue(undefined),
      markPosted: vi.fn().mockResolvedValue(undefined),
    } as any;
    const customerRepo = {
      findById: vi.fn().mockResolvedValue({ id: CUST_ID, isActive: true, creditLimit: 0, nameAr: 'عميل' }),
    } as any;
    const journalRepo = {
      allocateSequenceNumber: vi.fn().mockResolvedValue('SINV-000001'),
    } as any;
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
      if (/FROM sales_delivery_notes/.test(sql)) return { rows: [{ delivery_date: deliveryDate, status: 'posted', customer_id: CUST_ID }] };
      if (/FROM company_settings/.test(sql)) {
        return {
          rows: [
            {
              arAccountId: 'acc-ar',
              revAccountId: 'acc-rev',
              taxAccountId: 'acc-tax',
              salesTaxAccountId: 'acc-tax',
              vatAccountId: 'acc-vat',
              cogsAccountId: 'acc-cogs',
              inventoryAccountId: 'acc-inv',
            },
          ],
        };
      }
      if (/FROM accounts/.test(sql)) {
        if (/id = \$2/.test(sql)) {
          const wanted = params?.[1];
          const row = ACCOUNTS.find((a) => a.id === wanted);
          return { rows: row ? [row] : [] };
        }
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
    return { service, journalService, invoiceRepo, tx };
  }

  it('refuses to post an invoice dated before its delivery note', async () => {
    const { service, journalService } = buildWithDeliveryDate('2026-12-05', '2026-12-02');
    const err: any = await service
      .postInvoice(COMP_ID, INV_ID, 'actor-1')
      .then(() => null)
      .catch((e: any) => e);
    expect(journalService.postEntry).not.toHaveBeenCalled();
    expect(err?.message ?? '').toMatch(/قبل تاريخ إذن التسليم/);
  });

  it('posts an invoice dated after its delivery note', async () => {
    const { service, journalService } = buildWithDeliveryDate('2026-12-02', '2026-12-05');
    const err: any = await service
      .postInvoice(COMP_ID, INV_ID, 'actor-1')
      .then(() => null)
      .catch((e: any) => e);
    expect(err?.message ?? '').not.toMatch(/قبل تاريخ إذن التسليم/);
    expect(journalService.postEntry).toHaveBeenCalled();
  });

  it('recognises the revenue on the delivery date, not the invoice date', async () => {
    const { service, journalService } = buildWithDeliveryDate('2026-12-02', '2026-12-05');
    await service.postInvoice(COMP_ID, INV_ID, 'actor-1').catch(() => undefined);
    const draftArgs: any[] = (journalService.createDraftEntry as any).mock.calls;
    expect(draftArgs.length).toBeGreaterThan(0);
    const header = draftArgs[0][1];
    expect(header.entryDate).toBe('2026-12-02');
  });
});

describe('SalesInvoiceService — the automatic delivery note carries the real delivery date', () => {
  it('stamps the automatic note with today, not with the invoice date', async () => {
    const invoiceDate = '2026-12-02';
    const directInvoice = {
      id: INV_ID,
      companyId: COMP_ID,
      customerId: CUST_ID,
      status: 'draft',
      invoiceDate,
      deliveryId: null,
      warehouseId: WH_ID,
      subtotal: 100,
      taxAmount: 14,
      totalAmount: 114,
      cogsPostedAt: null,
      lines: [{ id: 'line-1', itemId: 'item-1', qty: 2, unitPrice: 50, taxRate: 14, deliveryLineId: null }],
    };
    const invoiceRepo = {
      findByIdForUpdate: vi.fn().mockResolvedValue(directInvoice),
      findById: vi.fn().mockResolvedValue(directInvoice),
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
    tx.query.mockImplementation(async () => ({ rows: [] }));
    const service = new SalesInvoiceService(
      invoiceRepo,
      customerRepo,
      journalRepo,
      journalService,
      auditService,
      deliveryService
    );
    await service.postInvoice(COMP_ID, INV_ID, 'actor-1').catch(() => undefined);
    expect(deliveryService.createDelivery).toHaveBeenCalledTimes(1);
    const noteInput = (deliveryService.createDelivery as any).mock.calls[0][1];
    expect(noteInput.deliveryDate).not.toBe(invoiceDate);
    expect(noteInput.deliveryDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('SalesInvoiceService — revenue recognition basis setting', () => {
  it('refuses a basis other than DELIVERY_DATE with an Arabic message', async () => {
    const invoice = {
      id: INV_ID,
      companyId: COMP_ID,
      customerId: CUST_ID,
      status: 'draft',
      invoiceDate: '2026-12-02',
      deliveryId: 'dn-9',
      warehouseId: WH_ID,
      subtotal: 100,
      taxAmount: 0,
      totalAmount: 100,
      cogsPostedAt: null,
      lines: [{ id: 'line-1', itemId: 'item-1', qty: 2, unitPrice: 50, taxRate: 0, deliveryLineId: 'dl-1' }],
    };
    const invoiceRepo = {
      findByIdForUpdate: vi.fn().mockResolvedValue(invoice),
      findById: vi.fn().mockResolvedValue(invoice),
      linkLineToDelivery: vi.fn().mockResolvedValue(undefined),
      updateDraftTotals: vi.fn().mockResolvedValue(undefined),
      markPosted: vi.fn().mockResolvedValue(undefined),
    } as any;
    const customerRepo = {
      findById: vi.fn().mockResolvedValue({ id: CUST_ID, isActive: true, creditLimit: 0 }),
    } as any;
    const journalRepo = { allocateSequenceNumber: vi.fn().mockResolvedValue('JE-0001') } as any;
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
      if (/FROM company_settings/.test(sql)) {
        return {
          rows: [{
            basis: 'INVOICE_DATE',
            cogsAccountId: 'acc-cogs',
            inventoryAccountId: 'acc-inv',
            defaultVatAccountId: 'acc-vat',
          }],
        };
      }
      if (/FROM sales_delivery_notes/.test(sql)) return { rows: [{ delivery_date: '2026-12-02' }] };
      if (/FROM sales_delivery_lines dl/.test(sql)) {
        return {
          rows: [
            {
              id: 'dl-1',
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
      if (/FROM inv_items/.test(sql)) return { rows: [{ id: 'item-1', code: 'IT-1', is_active: true }] };
      if (/FROM accounts/.test(sql)) {
        const ids = Array.isArray(params?.[1]) && params[1].length ? (params[1] as string[]) : ['acc-ar'];
        return {
          rows: ids.map((id) => ({
            id,
            code: '5100',
            nameAr: 'حساب',
            accountType: id.includes('cogs') ? 'expense' : 'asset',
            isActive: true,
            isPostable: true,
          })),
        };
      }
      return { rows: [] };
    });
    const service = new SalesInvoiceService(
      invoiceRepo, customerRepo, journalRepo, journalService, auditService, deliveryService
    );
    await expect(service.postInvoice(COMP_ID, INV_ID, 'actor-1')).rejects.toThrow(
      /أساس الاعتراف بالإيراد \(INVOICE_DATE\) غير مدعوم/
    );
    expect(journalService.postEntry).not.toHaveBeenCalled();
  });
});
