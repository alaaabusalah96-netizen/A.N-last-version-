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
 * The defect: cancellation wrote an inv_sales_cogs_reversals row for every link, pointing at the
 * invoice's reversal entry, which carries no COGS lines. A row that claims a reversal that never
 * happened is worse than no row. A row may only exist when the entry being reversed really carried
 * the cost.
 */
describe('SalesInvoiceService — cancellation must not claim a COGS reversal that did not happen', () => {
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
    const sqlSeen: string[] = [];
    tx.query.mockImplementation(async (sql: string) => {
      sqlSeen.push(sql);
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
    return { service, journalService, invoiceRepo, sqlSeen };
  }

  it('writes no reversal row when the cost sits on the delivery entry', async () => {
    const { service, journalService, invoiceRepo, sqlSeen } = build('je-delivery-1');
    await service.cancelPostedInvoice(COMP_ID, INV_ID, 'سبب الإلغاء', 'actor-1');

    expect(journalService.reverseEntry).toHaveBeenCalledTimes(1);
    expect(sqlSeen.filter((s) => /INSERT INTO inv_sales_cogs_reversals/i.test(s))).toHaveLength(0);
    expect(invoiceRepo.markCancelled).toHaveBeenCalledTimes(1);
  });

  it('still writes the reversal row when the cost sits in the invoice entry being reversed', async () => {
    const { service, sqlSeen } = build('je-inv-1');
    await service.cancelPostedInvoice(COMP_ID, INV_ID, 'سبب الإلغاء', 'actor-1');

    expect(sqlSeen.filter((s) => /INSERT INTO inv_sales_cogs_reversals/i.test(s))).toHaveLength(1);
  });
});
