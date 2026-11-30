import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ calls: [] as string[], handler: (_s: string, _p: any[]): any[] => [], createInvoice: null as any }));
const calls = h.calls;
vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: async (_c: string, fn: any) => fn({ query: async (sql: string, p: any[]) => { h.calls.push(sql); return { rows: h.handler(sql, p) }; } }),
}));
const createInvoice = vi.hoisted(() => vi.fn(async () => ({ id: '44444444-4444-4444-8444-444444444444' })));
vi.mock('../salesInvoiceService.js', () => ({ defaultSalesInvoiceService: { createInvoice } }));

import { SalesDocumentService } from '../salesDocumentService.js';
import { ConflictError } from '../../http/errors.js';

const COMP = '11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';
const CUST = '33333333-3333-4333-8333-333333333333';
const docRow = (type: string, status: string) => ({
  id: ID, doc_type: type, doc_no: 'X-1', customer_id: CUST, customer_name: 'c', doc_date: '2026-01-01', valid_until: null, status,
  memo: null, total_amount: '10', source_id: null, invoice_id: null,
  lines: [{ lineNo: 1, itemId: CUST, qty: 1, unitPrice: 10, discountRate: 0, taxRate: 0 }],
});

describe('sales document concurrency guards', () => {
  beforeEach(() => { calls.length = 0; createInvoice.mockClear(); });

  it('does not create an invoice when the order was already claimed by another request', async () => {
    h.handler = (sql) => (sql.includes('SET status = \'invoiced\'') ? [] : sql.includes('FROM sales_documents d') ? [docRow('order', 'open')] : []);
    await expect(new SalesDocumentService().createInvoiceFromOrder(COMP, ID)).rejects.toThrow(ConflictError);
    expect(createInvoice).not.toHaveBeenCalled();
  });

  it('claims the order before creating the invoice, then links the invoice in the same transaction', async () => {
    h.handler = (sql) => (sql.includes('SET status = \'invoiced\'') ? [{ id: ID }] : sql.includes('FROM sales_documents d') ? [docRow('order', 'open')] : []);
    await new SalesDocumentService().createInvoiceFromOrder(COMP, ID);
    expect(createInvoice).toHaveBeenCalledTimes(1);
    const claimAt = calls.findIndex((s) => s.includes("SET status = 'invoiced'"));
    const linkAt = calls.findIndex((s) => s.includes('SET invoice_id'));
    expect(claimAt).toBeGreaterThan(-1);
    expect(linkAt).toBeGreaterThan(claimAt);
  });

  it('refuses a second conversion of the same quotation', async () => {
    h.handler = (sql) => (sql.includes("SET status = 'converted'") ? [] : sql.includes('FROM sales_documents d') ? [docRow('quotation', 'draft')] : []);
    await expect(new SalesDocumentService().convertQuotationToOrder(COMP, ID)).rejects.toThrow(ConflictError);
    expect(calls.some((s) => s.includes('INSERT INTO sales_documents'))).toBe(false);
  });

  it('refuses cancelling an order that is no longer open', async () => {
    h.handler = (sql) => (sql.includes('UPDATE sales_documents') ? [] : sql.includes('FROM sales_documents d') ? [docRow('order', 'invoiced')] : []);
    await expect(new SalesDocumentService().cancelOrder(COMP, ID)).rejects.toThrow(ConflictError);
  });
});
