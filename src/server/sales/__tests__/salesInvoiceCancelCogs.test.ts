import { describe, it, expect, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({ tx: { query: vi.fn() } as any }));
vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: async (_companyId: string, fn: any) => fn(hoisted.tx),
}));

import { SalesInvoiceService } from '../salesInvoiceService.js';

const COMP_ID = '11111111-1111-4111-8111-111111111111';
const INV_ID = '33333333-3333-4333-8333-333333333333';

/**
 * Cancelling a sales invoice reverses revenue and AR only. The goods left the warehouse, so the
 * delivery note keeps its cost, and COGS reverses when the goods come back (a sales return), not
 * when the paper is cancelled.
 *
 * Two things must both hold, and they are easy to confuse:
 *  1. The link release row (inv_sales_cogs_reversals) is still written for every link, because it
 *     is what frees the delivery line's quantity and cost so the goods can be invoiced again.
 *  2. That row must not claim a GL reversal that never happened: it names the invoice's reversal
 *     entry only when the cost really sat in the invoice entry being reversed (invoice-side COGS
 *     from before migration 130). Delivery-side cost keeps its own entry, so the row names none.
 */
describe('SalesInvoiceService — cancellation releases the delivery line without claiming a COGS reversal', () => {
  const postedInvoice = {
    id: INV_ID,
    companyId: COMP_ID,
    status: 'posted',
    invoiceNo: 'SINV-000001',
    journalEntryId: 'je-inv-1',
    customerId: 'cust-1',
  };

  function build(cogsEntryId: string) {
    const invoiceRepo = {
      findByIdForUpdate: vi.fn().mockResolvedValue({ ...postedInvoice }),
      findById: vi.fn().mockResolvedValue({ ...postedInvoice }),
      markCancelled: vi.fn().mockResolvedValue(undefined),
    } as any;
    const journalService = { reverseEntry: vi.fn().mockResolvedValue({ id: 'je-rev-1' }) } as any;
    const auditService = { record: vi.fn().mockResolvedValue(undefined) } as any;
    const tx = hoisted.tx;
    tx.query.mockReset();
    const calls: Array<{ sql: string; params: any[] }> = [];
    tx.query.mockImplementation(async (sql: string, params: any[]) => {
      calls.push({ sql, params });
      if (/collection_id/i.test(sql)) return { rows: [] };
      if (/FROM sales_returns/i.test(sql)) return { rows: [] };
      if (/FROM inv_sales_cogs_links/i.test(sql)) {
        return {
          rows: [
            {
              id: 'link-1',
              invoice_id: INV_ID,
              invoice_line_id: 'line-1',
              delivery_line_id: 'dl-1',
              invoiced_qty: '2',
              cogs_amount: '120',
              journal_entry_id: cogsEntryId,
            },
          ],
        };
      }
      return { rows: [] };
    });
    const service = new SalesInvoiceService(invoiceRepo, {} as any, {} as any, journalService, auditService, {} as any);
    return { service, journalService, invoiceRepo, calls };
  }

  it('writes the release row with no journal entry when the cost sits on the delivery entry', async () => {
    const { service, journalService, invoiceRepo, calls } = build('je-delivery-1');
    await service.cancelPostedInvoice(COMP_ID, INV_ID, 'سبب الإلغاء', 'actor-1');

    expect(journalService.reverseEntry).toHaveBeenCalledTimes(1);
    const inserts = calls.filter((c) => /INSERT INTO inv_sales_cogs_reversals/i.test(c.sql));
    expect(inserts).toHaveLength(1);
    // $9 is reversal_journal_entry_id: the delivery's cost was not reversed, so the row names none.
    expect(inserts[0].params[8]).toBeNull();
    // The release still carries the quantity and the cost it frees.
    expect(inserts[0].params[5]).toBe('2');
    expect(inserts[0].params[6]).toBe('120');
    expect(invoiceRepo.markCancelled).toHaveBeenCalledTimes(1);
  });

  it('names the reversal entry when the cost sits in the invoice entry being reversed', async () => {
    const { service, calls } = build('je-inv-1');
    await service.cancelPostedInvoice(COMP_ID, INV_ID, 'سبب الإلغاء', 'actor-1');

    const inserts = calls.filter((c) => /INSERT INTO inv_sales_cogs_reversals/i.test(c.sql));
    expect(inserts).toHaveLength(1);
    expect(inserts[0].params[8]).toBe('je-rev-1');
  });
});
