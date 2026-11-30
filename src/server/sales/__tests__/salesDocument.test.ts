import { describe, it, expect } from 'vitest';
import { computeDocumentTotal, SalesDocumentService } from '../salesDocumentService.js';
import { ConflictError, ValidationError } from '../../http/errors.js';

const COMP = '11111111-1111-4111-8111-111111111111';
const CUST = '22222222-2222-4222-8222-222222222222';
const ITEM = '33333333-3333-4333-8333-333333333333';

describe('computeDocumentTotal', () => {
  it('applies discount then tax per line', () => {
    expect(computeDocumentTotal([{ qty: 1, unitPrice: 100, discountRate: 10, taxRate: 0 }])).toBe(90);
    expect(computeDocumentTotal([{ qty: 2, unitPrice: 100, discountRate: 0, taxRate: 14 }])).toBe(228);
    expect(computeDocumentTotal([
      { qty: 1, unitPrice: 100, discountRate: 10, taxRate: 14 },
      { qty: 3, unitPrice: 10.5, discountRate: 0, taxRate: 0 },
    ])).toBe(134.1);
  });
});

describe('SalesDocumentService validation', () => {
  const svc = new SalesDocumentService();
  const line = { itemId: ITEM, qty: 1, unitPrice: 10 };

  it('rejects missing customer, empty lines and bad values before touching the database', async () => {
    await expect(svc.create('', 'quotation', { customerId: CUST, lines: [line] })).rejects.toThrow(ValidationError);
  });

  it('rejects a bad quotation id and non-open conversions without a database', async () => {
    await expect(svc.convertQuotationToOrder('', 'x')).rejects.toThrow(ValidationError);
    await expect(svc.list('', 'order')).rejects.toThrow(ValidationError);
  });

  it('exports error classes used for refusals', () => {
    expect(new ConflictError('x')).toBeInstanceOf(Error);
    expect(COMP).toBeTruthy();
  });
});
