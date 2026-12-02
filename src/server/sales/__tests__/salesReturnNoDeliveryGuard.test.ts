import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SalesReturnService } from '../salesReturnService.js';

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: vi.fn((_c: string, cb: (tx: unknown) => Promise<unknown>) => cb(mockTx)),
}));

const COMP = '11111111-1111-4111-8111-111111111111';
const CUST = '22222222-2222-4222-8222-222222222222';
const WH = '33333333-3333-4333-8333-333333333333';
const INV = '66666666-6666-4666-8666-666666666666';
const ITEM = '77777777-7777-4777-8777-777777777777';
const LINE = '88888888-8888-4888-8888-888888888888';

let mockTx: { query: ReturnType<typeof vi.fn> };
let deliveryLineId: string | null;

function routeQuery(sql: string) {
  if (sql.includes('FROM inv_warehouses')) return { rows: [{ id: WH, is_active: true }] };
  if (sql.includes('FROM sales_invoices') && sql.includes('FOR UPDATE')) {
    return { rows: [{ id: INV, status: 'posted', customer_id: CUST, invoice_no: 'SINV-000026', invoice_date: '2026-12-02' }] };
  }
  if (sql.includes('FROM sales_invoice_lines')) {
    return {
      rows: [{ id: LINE, item_id: ITEM, delivery_line_id: deliveryLineId, qty: '1', unit_price: '10', tax_rate: '0', tax_amount: '0', line_total: '10' }],
    };
  }
  return { rows: [] };
}

describe('sales return on an invoice line with no delivery line (stock would never be restored)', () => {
  beforeEach(() => {
    deliveryLineId = null;
    mockTx = { query: vi.fn(async (sql: string) => routeQuery(sql)) };
  });

  it('createReturn refuses a stock-item line without a delivery line, with an Arabic instruction, saving nothing', async () => {
    const returnRepo: any = { createDraft: vi.fn() };
    const customerRepo: any = { findById: vi.fn().mockResolvedValue({ id: CUST, isActive: true }) };
    const svc = new SalesReturnService(returnRepo, customerRepo);
    await expect(
      svc.createReturn(COMP, {
        customerId: CUST, invoiceId: INV, warehouseId: WH, returnDate: '2026-12-03',
        lines: [{ invoiceLineId: LINE, qty: 1 }],
      } as any)
    ).rejects.toThrow(/بدون إذن تسليم/);
    expect(returnRepo.createDraft).not.toHaveBeenCalled();
  });

  it('a line that has a delivery line is NOT refused by this guard', async () => {
    deliveryLineId = '99999999-9999-4999-8999-999999999999';
    const returnRepo: any = { createDraft: vi.fn().mockRejectedValue(new Error('REACHED_DRAFT')) };
    const customerRepo: any = { findById: vi.fn().mockResolvedValue({ id: CUST, isActive: true }) };
    const svc = new SalesReturnService(returnRepo, customerRepo);
    await expect(
      svc.createReturn(COMP, {
        customerId: CUST, invoiceId: INV, warehouseId: WH, returnDate: '2026-12-03',
        lines: [{ invoiceLineId: LINE, qty: 1 }],
      } as any)
    ).rejects.toThrow(/REACHED_DRAFT/);
  });
});
