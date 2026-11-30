import { describe, it, expect } from 'vitest';
import { buildSingleLineDocument, stripSingleLinePrefix } from '../singleLineDocument.js';

describe('single-line stock document', () => {
  it('receive becomes a one-line receipt with cost, source and expiry', () => {
    const d = buildSingleLineDocument('receipt', 'c1', { warehouseId: 'w', itemId: 'i', qty: '10', unitCost: '5', costSource: 'opening_count', reason: 'r', expiryDate: '2027-01-01' });
    expect(d.docType).toBe('receipt');
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0]).toMatchObject({ itemId: 'i', qty: 10, unitCost: 5, costSource: 'opening_count', expiryDate: '2027-01-01' });
    expect(d.warehouseId).toBe('w');
  });
  it('issue carries cost centre and expense account, no cost fields', () => {
    const d = buildSingleLineDocument('issue', 'c1', { warehouseId: 'w', itemId: 'i', qty: 2, reason: 'r', expenseAccountId: 'e', costCenterId: 'cc', unitCost: 9 });
    expect(d.docType).toBe('issue');
    expect(d.costCenterId).toBe('cc');
    expect(d.expenseAccountId).toBe('e');
    expect(d.lines[0].unitCost).toBeUndefined();
  });
  it('adjustment keeps direction and type', () => {
    const d = buildSingleLineDocument('adjustment', 'c1', { warehouseId: 'w', itemId: 'i', qty: 1, direction: 'decrease', adjustmentType: 'damage', reason: 'r' });
    expect(d.adjustmentType).toBe('damage');
    expect(d.lines[0].direction).toBe('decrease');
  });
  it('empty unit cost stays undefined, not 0', () => {
    const d = buildSingleLineDocument('adjustment', 'c1', { warehouseId: 'w', itemId: 'i', qty: 1, direction: 'decrease', adjustmentType: 'adjustment', reason: 'r', unitCost: '' });
    expect(d.lines[0].unitCost).toBeUndefined();
  });
  it('strips only a leading "line 1:" prefix', () => {
    expect(stripSingleLinePrefix('السطر 1: الكمية غير كافية')).toBe('الكمية غير كافية');
    expect(stripSingleLinePrefix('السطر 2: x')).toBe('السطر 2: x');
    expect(stripSingleLinePrefix('رسالة عادية')).toBe('رسالة عادية');
  });
});
