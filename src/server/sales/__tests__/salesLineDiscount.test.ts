import { describe, it, expect } from 'vitest';
import { computeSalesInvoiceTotals } from '../salesInvoiceRepository.js';

const item = '11111111-1111-4111-8111-111111111111';

describe('sales invoice line discount', () => {
  it('keeps totals unchanged when there is no discount', () => {
    const r = computeSalesInvoiceTotals([{ itemId: item, qty: 4, unitPrice: 150, taxRate: 14 }]);
    expect(r.subtotal).toBe('600.00');
    expect(r.taxAmount).toBe('84.00');
    expect(r.totalAmount).toBe('684.00');
    expect(r.lines[0].discountRate).toBe(0);
    expect(r.lines[0].listPrice).toBeNull();
  });

  it('applies the percent discount to the price before tax and stores the net price', () => {
    const r = computeSalesInvoiceTotals([{ itemId: item, qty: 4, unitPrice: 150, taxRate: 14, discountRate: 10 }]);
    expect(r.lines[0].unitPrice).toBe(135);
    expect(r.lines[0].listPrice).toBe(150);
    expect(r.subtotal).toBe('540.00');
    expect(r.taxAmount).toBe('75.60');
    expect(r.totalAmount).toBe('615.60');
  });

  it('a 100 percent discount gives a zero line', () => {
    const r = computeSalesInvoiceTotals([{ itemId: item, qty: 2, unitPrice: 80, discountRate: 100 }]);
    expect(r.totalAmount).toBe('0.00');
  });

  it('mixes discounted and plain lines', () => {
    const r = computeSalesInvoiceTotals([
      { itemId: item, qty: 1, unitPrice: 100, discountRate: 25.5 },
      { itemId: item, qty: 1, unitPrice: 50 },
    ]);
    expect(r.subtotal).toBe('124.50');
  });
});
