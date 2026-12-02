import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PurchReturnService, resolvePostedInvoiceForGrnLines } from '../purchReturnService.js';
import { ValidationError } from '../../http/errors.js';

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: vi.fn((_c: string, cb: (tx: unknown) => Promise<unknown>) => cb(mockTx)),
}));

const COMP = '11111111-1111-4111-8111-111111111111';
const SUP = '22222222-2222-4222-8222-222222222222';
const WH = '33333333-3333-4333-8333-333333333333';
const GRN = '44444444-4444-4444-8444-444444444444';
const GL1 = '55555555-5555-4555-8555-555555555551';
const GL2 = '55555555-5555-4555-8555-555555555552';
const ITEM = '66666666-6666-4666-8666-666666666666';
const INV1 = '77777777-7777-4777-8777-777777777771';
const INV2 = '77777777-7777-4777-8777-777777777772';
const AP = 'AP-ACCOUNT';
const GRNI = 'GRNI-ACCOUNT';
const INVENTORY = 'INVENTORY-ACCOUNT';

let mockTx: { query: ReturnType<typeof vi.fn> };
let invoiceLinkRows: Array<{ grnLineId: string; invoiceId: string }>;

function buildService(lineIds: string[]) {
  const ret = {
    id: 'ret-1', status: 'draft', supplierId: SUP, grnId: GRN, warehouseId: WH, invoiceId: null as string | null,
    returnDate: '2026-12-02', supplierNameAr: 'مورد', grnNo: 'GRN-1', reason: 'تالف',
    lines: lineIds.map((g, i) => ({ id: `rl${i}`, grnLineId: g, itemId: ITEM, qty: 2, unitCost: 450 })),
  };
  const returnRepo: any = {
    findByIdForUpdate: vi.fn().mockResolvedValue({ id: 'ret-1', status: 'draft' }),
    findById: vi.fn().mockResolvedValue(ret),
    markPosted: vi.fn(),
  };
  const journalService: any = {
    createDraftEntry: vi.fn().mockResolvedValue({ id: 'je-draft' }),
    postEntry: vi.fn().mockResolvedValue({ id: 'je-1' }),
  };
  const journalRepo: any = { allocateSequenceNumber: vi.fn().mockResolvedValue('PRTN-000001') };
  const auditService: any = { record: vi.fn() };
  const stockRepo: any = {
    getBalanceForUpdate: vi.fn().mockResolvedValue({ qty: 10 }),
    decrementBalance: vi.fn().mockResolvedValue({ qty: 8 }),
    createMovement: vi.fn(),
  };
  const valuationService: any = {
    getItemCostingMethod: vi.fn(),
    resolveAndIssuePurchaseReturn: vi.fn().mockResolvedValue({ unitCost: '460', totalCost: '920', movement: { id: 'mv1' } }),
    linkValuationMovementJournal: vi.fn(),
  };
  const svc = new PurchReturnService(
    returnRepo, {} as any, {} as any, journalRepo, journalService, auditService, {} as any, {} as any, stockRepo, valuationService
  );
  vi.spyOn(svc as any, 'resolveGlMapping').mockResolvedValue({
    inventoryAccountId: INVENTORY, purchasesClearingAccountId: GRNI, accountsPayableAccountId: AP,
  });
  return { svc, ret, journalService };
}

describe('purchase return posts Dr AP when the goods were already invoiced', () => {
  beforeEach(() => {
    invoiceLinkRows = [];
    mockTx = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('FROM purch_supplier_invoice_lines')) return { rows: invoiceLinkRows };
        if (sql.includes('FROM inv_warehouses')) return { rows: [{ id: WH, is_active: true }] };
        if (sql.includes('FROM purch_grn_lines')) {
          return { rows: [GL1, GL2].map((id) => ({ id, grnId: GRN, qty: '10', unitCost: '460', itemId: ITEM })) };
        }
        if (sql.includes('FROM purch_return_lines')) return { rows: [{ total: '0' }] };
        if (sql.includes('FROM purch_supplier_invoices WHERE')) {
          return { rows: [{ id: INV1, status: 'posted', supplier_id: SUP }] };
        }
        return { rows: [] };
      }),
    };
  });

  it('GRN-only return of an invoiced GRN debits AP (not GRNI) and links the invoice so open items see it', async () => {
    invoiceLinkRows = [{ grnLineId: GL1, invoiceId: INV1 }];
    const { svc, journalService } = buildService([GL1]);
    await svc.postReturn(COMP, 'ret-1', 'actor');
    const je = journalService.createDraftEntry.mock.calls[0][1];
    expect(je.lines[0].accountId).toBe(AP);
    expect(je.lines[0].accountId).not.toBe(GRNI);
    const linkCall = mockTx.query.mock.calls.find((c) => String(c[0]).includes('UPDATE purch_returns SET invoice_id'));
    expect(linkCall).toBeTruthy();
    expect(linkCall![1]).toEqual([INV1, COMP, 'ret-1']);
  });

  it('a return of goods that are not invoiced yet still debits GRNI', async () => {
    invoiceLinkRows = [];
    const { svc, journalService } = buildService([GL1]);
    await svc.postReturn(COMP, 'ret-1', 'actor');
    expect(journalService.createDraftEntry.mock.calls[0][1].lines[0].accountId).toBe(GRNI);
    expect(mockTx.query.mock.calls.some((c) => String(c[0]).includes('UPDATE purch_returns SET invoice_id'))).toBe(false);
  });

  it('partly invoiced lines are refused with an Arabic message and nothing is posted', async () => {
    invoiceLinkRows = [{ grnLineId: GL1, invoiceId: INV1 }];
    const { svc, journalService } = buildService([GL1, GL2]);
    await expect(svc.postReturn(COMP, 'ret-1', 'actor')).rejects.toThrow(/مفوترة جزئيًا/);
    expect(journalService.createDraftEntry).not.toHaveBeenCalled();
  });

  it('resolver refuses lines spread over two invoices', async () => {
    const tx = { query: vi.fn().mockResolvedValue({ rows: [{ grnLineId: GL1, invoiceId: INV1 }, { grnLineId: GL2, invoiceId: INV2 }] }) };
    await expect(resolvePostedInvoiceForGrnLines(tx, COMP, SUP, [GL1, GL2])).rejects.toBeInstanceOf(ValidationError);
  });
});
