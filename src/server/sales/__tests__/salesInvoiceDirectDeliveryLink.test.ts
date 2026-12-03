import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * A direct sales invoice (lines with no delivery) makes postInvoice create and post an auto delivery
 * inside the same transaction. Until now the invoice never recorded which delivery it left through:
 * sales_invoices.delivery_id stayed null, so the COGS guard, reports, returns and aging each had to
 * rediscover the link through inv_sales_cogs_links. One of those lookups missed and the cost was
 * posted twice, so the invoice now persists the link before commit.
 *
 * This is a source contract, not a behaviour test: the behaviour needs PostgreSQL and is proven in
 * CI by verifySalesDirectInvoiceStock1 D1, which asserts sales_invoices.delivery_id is not null
 * after posting a direct invoice.
 */
describe('SalesInvoiceService — a direct invoice records the delivery it left through', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/server/sales/salesInvoiceService.ts'), 'utf8');

  it('persists the auto delivery id on the invoice inside the posting transaction', () => {
    expect(src).toMatch(/UPDATE\s+sales_invoices\s+SET\s+delivery_id\s*=\s*\$3/i);
    expect(src).toMatch(/autoDeliveryId\s*=\s*note\.id/);
  });

  it('keeps a fallback for invoices posted before the link was persisted', () => {
    // Old rows keep a null delivery_id, so the guard must still work out the delivery from the
    // invoice's own deliveryId, then from the auto delivery created in this transaction.
    expect(src).toMatch(/effectiveDeliveryId[^=]*=\s*invoice\.deliveryId\s*\?\?\s*autoDeliveryId/);
  });
});
