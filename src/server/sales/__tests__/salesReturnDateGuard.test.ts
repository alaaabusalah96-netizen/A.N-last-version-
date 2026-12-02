import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SalesReturnService, assertReturnNotBeforeInvoice } from '../salesReturnService.js';
import { ValidationError } from '../../http/errors.js';

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: vi.fn((_c: string, cb: (tx: unknown) => Promise<unknown>) => cb(mockTx)),
}));

const COMP = '11111111-1111-4111-8111-111111111111';
const CUST = '22222222-2222-4222-8222-222222222222';
const WH = '33333333-3333-4333-8333-333333333333';
const INV = '66666666-6666-4666-8666-666666666666';
const INV_DATE = '2026-12-02';

let mockTx: { query: ReturnType<typeof vi.fn> };

function routeQuery(sql: string) {
  if (sql.includes('FROM inv_warehouses')) return { rows: [{ id: WH, is_active: true }] };
  if (sql.includes('FROM sales_invoices') && sql.includes('FOR UPDATE')) {
    return { rows: [{ id: INV, status: 'posted', customer_id: CUST, invoice_no: 'SINV-000024', invoice_date: INV_DATE }] };
  }
  return { rows: [] };
}

describe('sales return date guard (return can never precede its invoice)', () => {
  beforeEach(() => {
    mockTx = { query: vi.fn(async (sql: string) => routeQuery(sql)) };
  });

  it('helper rejects an earlier date with an Arabic message and accepts same or later dates', () => {
    expect(() => assertReturnNotBeforeInvoice('2026-11-01', INV_DATE)).toThrow(ValidationError);
    expect(() => assertReturnNotBeforeInvoice('2026-11-01', INV_DATE)).toThrow(/لا يمكن أن يسبق تاريخ فاتورة المبيعات/);
    expect(() => assertReturnNotBeforeInvoice(INV_DATE, INV_DATE)).not.toThrow();
    expect(() => assertReturnNotBeforeInvoice('2026-12-03', INV_DATE)).not.toThrow();
  });

  it('createReturn refuses a return dated 2026-11-01 for an invoice dated 2026-12-02, before anything is saved', async () => {
    const returnRepo: any = { createDraft: vi.fn() };
    const customerRepo: any = { findById: vi.fn().mockResolvedValue({ id: CUST, isActive: true }) };
    const svc = new SalesReturnService(returnRepo, customerRepo);
    await expect(
      svc.createReturn(COMP, {
        customerId: CUST,
        invoiceId: INV,
        warehouseId: WH,
        returnDate: '2026-11-01',
        lines: [{ invoiceLineId: 'l1', qty: 1 }],
      } as any)
    ).rejects.toThrow(/لا يمكن أن يسبق تاريخ فاتورة المبيعات/);
    expect(returnRepo.createDraft).not.toHaveBeenCalled();
  });

  it('postReturn refuses an already-saved draft whose date precedes the invoice (no journal is created)', async () => {
    const draft = {
      id: 'r1', status: 'draft', invoiceId: INV, customerId: CUST, warehouseId: WH,
      returnDate: '2026-11-01', lines: [{ id: 'rl1', invoiceLineId: 'l1', qty: 1 }],
    };
    const returnRepo: any = {
      findByIdForUpdate: vi.fn().mockResolvedValue(draft),
      findById: vi.fn().mockResolvedValue(draft),
    };
    const journalService: any = { createDraftEntry: vi.fn(), postEntry: vi.fn() };
    const svc = new SalesReturnService(returnRepo, {} as any, {} as any, {} as any, {} as any, journalService);
    await expect(svc.postReturn(COMP, 'r1')).rejects.toThrow(/لا يمكن أن يسبق تاريخ فاتورة المبيعات/);
    expect(journalService.createDraftEntry).not.toHaveBeenCalled();
  });
});
