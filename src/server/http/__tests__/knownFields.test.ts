import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { assertOnlyKnownFields } from '../knownFields.js';
import { ValidationError } from '../errors.js';

const ALLOWED = ['companyId', 'customerId', 'lines'];
describe('assertOnlyKnownFields', () => {
  it('accepts known fields only', () => {
    expect(() => assertOnlyKnownFields({ companyId: 'c', customerId: 'x', lines: [] }, ALLOWED, 'الفاتورة')).not.toThrow();
  });
  it('rejects taxAmount and totalAmount with an Arabic message naming them (defect: 201 returned and fields ignored)', () => {
    try { assertOnlyKnownFields({ customerId: 'x', taxAmount: 5, totalAmount: 99 }, ALLOWED, 'الفاتورة'); throw new Error('no throw'); } catch (e: any) {
      expect(e).toBeInstanceOf(ValidationError);
      expect(e.message).toContain('taxAmount');
      expect(e.message).toContain('totalAmount');
      expect(e.message).toContain('تُحسب تلقائياً');
    }
  });
  it('the sales invoice route applies it to the invoice and to every line', () => {
    const src = fs.readFileSync('src/server/routes/salesRoutes.ts', 'utf8');
    expect(src).toContain("assertOnlyKnownFields(req.body || {}, ['companyId', 'customerId', 'deliveryId', 'warehouseId', 'invoiceDate', 'dueDate', 'memo', 'lines', 'orgUnitId']");
    expect(src).toContain("['itemId', 'deliveryLineId', 'qty', 'unitPrice', 'taxRate', 'discountRate']");
  });
});
