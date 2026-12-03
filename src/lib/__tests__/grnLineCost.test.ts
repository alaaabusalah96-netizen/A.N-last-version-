import { describe, it, expect } from 'vitest';
import { grnLineCostProblem } from '../grnLineCost.js';

describe('GRN line unit cost (goods receipt without a purchase order)', () => {
  it('GLU-1 blocks a receipt with no PO when a line has no unit cost', () => {
    expect(grnLineCostProblem([{ qty: '1', unitCost: '' }], false)).toContain('تكلفة الوحدة');
  });
  it('GLU-2 blocks a zero or negative unit cost', () => {
    expect(grnLineCostProblem([{ qty: '1', unitCost: '0' }], false)).toContain('تكلفة الوحدة');
    expect(grnLineCostProblem([{ qty: '1', unitCost: '-5' }], false)).toContain('تكلفة الوحدة');
  });
  it('GLU-3 names the offending line number', () => {
    const msg = grnLineCostProblem([{ qty: '1', unitCost: '10' }, { qty: '2', unitCost: '' }], false);
    expect(msg).toContain('2');
  });
  it('GLU-4 accepts a positive unit cost on every line', () => {
    expect(grnLineCostProblem([{ qty: '1', unitCost: '12.5' }, { qty: '2', unitCost: 3 }], false)).toBeNull();
  });
  it('GLU-5 ignores unit cost when the receipt comes from a purchase order (cost comes from the PO)', () => {
    expect(grnLineCostProblem([{ qty: '1', unitCost: '' }], true)).toBeNull();
  });
});
