import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SalesReturnService } from '../salesReturnService.js';

/**
 * Item 4 (B): the delivery note books its own COGS on the delivery date. A sales return must
 * reverse that cost exactly once, through the delivery-line link, and only for the quantity
 * actually returned — a second partial return must not reverse the first return's cost again.
 */
const hoisted = vi.hoisted(() => ({
  tx: { query: vi.fn() },
}));

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: vi.fn((_c: string, cb: (tx: unknown) => Promise<unknown>) => cb(hoisted.tx)),
}));

const COMP = '11111111-1111-4111-8111-111111111111';
const CUST = '22222222-2222-4222-8222-222222222222';
const WH = '33333333-3333-4333-8333-333333333333';
const INV = '66666666-6666-4666-8666-666666666666';
const RET = '77777777-7777-4777-8777-777777777777';

const ACC = {
  ar: 'acc-ar',
  rev: 'acc-rev',
  ret: 'acc-ret',
  vat: 'acc-vat',
  cogs: 'acc-cogs',
  inv: 'acc-inv',
};

const ACCOUNT_ROWS = [
  { id: ACC.ar, code: '1200', nameAr: 'عملاء', accountType: 'asset', isActive: true, isPostable: true },
  { id: ACC.rev, code: '4100', nameAr: 'إيراد', accountType: 'revenue', isActive: true, isPostable: true },
  { id: ACC.ret, code: '4200', nameAr: 'مردودات', accountType: 'revenue', isActive: true, isPostable: true },
  { id: ACC.vat, code: '2200', nameAr: 'ضريبة', accountType: 'liability', isActive: true, isPostable: true },
  { id: ACC.cogs, code: '5100', nameAr: 'تكلفة', accountType: 'expense', isActive: true, isPostable: true },
  { id: ACC.inv, code: '1300', nameAr: 'مخزون', accountType: 'asset', isActive: true, isPostable: true },
];

function build(opts: {
  qty: string;
  invoiceQty?: string;
  alreadyReturnedQty?: string;
  restoredCost: string;
  withReturnsAccount?: boolean;
}) {
  const invoiceQty = opts.invoiceQty ?? '2';
  const ret = {
    id: RET,
    status: 'draft',
    invoiceId: INV,
    invoiceNo: 'SINV-000001',
    customerId: CUST,
    customerNameAr: 'عميل',
    warehouseId: WH,
    returnDate: '2026-12-03',
    reason: 'مرتجع',
    lines: [{ id: 'rl-1', invoiceLineId: 'il-1', itemId: 'item-1', qty: opts.qty, deliveryLineId: 'dl-1' }],
  };

  const returnRepo: any = {
    findByIdForUpdate: vi.fn().mockResolvedValue({ ...ret, status: 'draft', lines: [] }),
    findById: vi.fn().mockResolvedValue(ret),
    updateLinesComputedValues: vi.fn().mockResolvedValue(undefined),
    markPosted: vi.fn().mockResolvedValue(undefined),
  };
  const customerRepo: any = { findById: vi.fn().mockResolvedValue({ id: CUST, isActive: true }) };
  const stockRepo: any = {
    getBalanceForUpdate: vi.fn().mockResolvedValue({ qty: 10 }),
    incrementBalance: vi.fn().mockResolvedValue({ qty: 12 }),
    createMovement: vi.fn().mockResolvedValue({ id: 'sm-1' }),
  };
  const valuationService: any = {
    getItemCostingMethod: vi.fn().mockResolvedValue('WAC'),
    restoreSalesReturnInventory: vi.fn().mockResolvedValue({
      movement: { id: 'vm-ret-1', totalCost: opts.restoredCost },
    }),
    linkValuationMovementJournal: vi.fn().mockResolvedValue(undefined),
  };
  const journalRepo: any = { allocateSequenceNumber: vi.fn().mockResolvedValue('SRTN-000001') };
  const journalService: any = {
    createDraftEntry: vi.fn().mockResolvedValue({ id: 'je-ret-1' }),
    postEntry: vi.fn().mockResolvedValue({ id: 'je-ret-1' }),
  };
  const auditService: any = { record: vi.fn().mockResolvedValue(undefined) };

  const tx = hoisted.tx;
  tx.query.mockReset();
  tx.query.mockImplementation(async (sql: string, params?: any[]) => {
    if (/FROM inv_warehouses/.test(sql)) return { rows: [{ id: WH, is_active: true }] };
    if (/FROM sales_invoices/.test(sql)) {
      return { rows: [{ id: INV, status: 'posted', customer_id: CUST, invoice_no: 'SINV-000001', invoice_date: '2026-12-02' }] };
    }
    if (/FROM sales_invoice_lines/.test(sql)) {
      return {
        rows: [
          {
            id: 'il-1',
            item_id: 'item-1',
            delivery_line_id: 'dl-1',
            qty: invoiceQty,
            tax_amount: '28',
            line_total: '228',
          },
        ],
      };
    }
    if (/FROM sales_return_lines srl/.test(sql)) {
      return {
        rows: opts.alreadyReturnedQty
          ? [{ invoice_line_id: 'il-1', returned_qty: opts.alreadyReturnedQty, returned_tax: '14', returned_total: '114' }]
          : [],
      };
    }
    if (/FROM sales_delivery_lines dl/.test(sql)) {
      return {
        rows: [
          {
            id: 'dl-1',
            item_id: 'item-1',
            qty: invoiceQty,
            frozen_total_cost: '60',
            valuation_movement_id: 'vm-1',
            dn_status: 'posted',
          },
        ],
      };
    }
    if (/FROM company_settings/.test(sql)) {
      if (/sales_returns_account_id/.test(sql)) {
        return { rows: opts.withReturnsAccount ? [{ id: ACC.ret }] : [] };
      }
      if (/accounts_receivable_account_id/.test(sql)) return { rows: [{ arAccountId: ACC.ar }] };
      if (/sales_revenue_account_id/.test(sql)) return { rows: [{ revAccountId: ACC.rev }] };
      if (/vat_payable_account_id/.test(sql)) return { rows: [{ vatAccountId: ACC.vat }] };
      if (/cogs_account_id/.test(sql)) return { rows: [{ cogsAccountId: ACC.cogs, inventoryAccountId: ACC.inv }] };
      return { rows: [{}] };
    }
    if (/FROM accounts/.test(sql)) {
      if (/id = \$2/.test(sql)) {
        const wanted = params?.[1];
        const row = ACCOUNT_ROWS.find((a) => a.id === wanted);
        return { rows: row ? [row] : [] };
      }
      if (/account_type = 'asset'/.test(sql) && /LIMIT 1/.test(sql) && !/name_ar/.test(sql)) {
        return { rows: [{ id: ACC.ar }] };
      }
      return { rows: ACCOUNT_ROWS };
    }
    if (/org_units/.test(sql)) return { rows: [] };
    return { rows: [] };
  });

  const service = new SalesReturnService(
    returnRepo,
    customerRepo,
    stockRepo,
    valuationService,
    journalRepo,
    journalService,
    auditService
  );
  return { service, journalService, valuationService, tx };
}

const cogsPair = (draft: any) => {
  const lines = draft?.lines ?? [];
  return {
    inventoryDebit: lines.filter((l: any) => l.accountId === ACC.inv && Number(l.debit) > 0),
    cogsCredit: lines.filter((l: any) => l.accountId === ACC.cogs && Number(l.credit) > 0),
  };
};

describe('sales return reverses the delivery COGS exactly once', () => {
  beforeEach(() => {
    hoisted.tx.query.mockReset();
  });

  it('reverses the full delivery cost once for a full return', async () => {
    const { service, journalService } = build({ qty: '2', restoredCost: '60' });
    await service.postReturn(COMP, RET, 'actor-1').catch(() => undefined);
    const draft = journalService.createDraftEntry.mock.calls[0]?.[1];
    const { inventoryDebit, cogsCredit } = cogsPair(draft);
    expect(inventoryDebit).toHaveLength(1);
    expect(cogsCredit).toHaveLength(1);
    expect(Number(inventoryDebit[0].debit)).toBe(60);
    expect(Number(cogsCredit[0].credit)).toBe(60);
  });

  it('reverses only the increment for a second partial return', async () => {
    const { service, journalService, valuationService } = build({
      qty: '1',
      invoiceQty: '2',
      alreadyReturnedQty: '1',
      restoredCost: '30',
    });
    await service.postReturn(COMP, RET, 'actor-1').catch(() => undefined);
    const draft = journalService.createDraftEntry.mock.calls[0]?.[1];
    const { inventoryDebit, cogsCredit } = cogsPair(draft);
    expect(inventoryDebit).toHaveLength(1);
    expect(cogsCredit).toHaveLength(1);
    expect(Number(inventoryDebit[0].debit)).toBe(30);
    // The reversal must go through the delivery line, so the valuation layer sees the delivered
    // quantity and cost it is reversing a part of — not an unlinked, invented cost.
    expect(valuationService.restoreSalesReturnInventory).toHaveBeenCalledWith(
      COMP,
      expect.objectContaining({ deliveryLineId: 'dl-1', deliveryQty: '2', deliveryFrozenTotalCost: '60', qty: '1' }),
      expect.anything(),
      expect.anything()
    );
  });

  it('reverses COGS once on the credit-note path and credits the returns account', async () => {
    const { service, journalService } = build({ qty: '2', restoredCost: '60', withReturnsAccount: true });
    await service.postReturn(COMP, RET, 'actor-1').catch(() => undefined);
    const draft = journalService.createDraftEntry.mock.calls[0]?.[1];
    const { inventoryDebit, cogsCredit } = cogsPair(draft);
    expect(inventoryDebit).toHaveLength(1);
    expect(cogsCredit).toHaveLength(1);
    // The returns account is debited: the return reduces revenue rather than crediting it.
    const returnsDebit = (draft?.lines ?? []).filter(
      (l: any) => l.accountId === ACC.ret && Number(l.debit) > 0
    );
    expect(returnsDebit).toHaveLength(1);
  });
});
