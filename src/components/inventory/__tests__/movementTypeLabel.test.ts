import { describe, it, expect } from 'vitest';
import { movementTypeLabel } from '../InventoryWorkspace';

describe('movementTypeLabel', () => {
  it('maps every stock and valuation code to plain Arabic (case-insensitive)', () => {
    for (const c of ['receive', 'issue', 'opening', 'adjustment', 'write_off', 'damage', 'internal_consumption', 'sales_delivery', 'purchase_return', 'transfer_out', 'transfer_in', 'transfer', 'RECEIVE', 'ISSUE', 'OPENING', 'ADJUSTMENT', 'RETURN', 'TRANSFER_IN', 'TRANSFER_OUT']) {
      const l = movementTypeLabel(c);
      expect(l, c).toMatch(/^[\u0600-\u06FF ]+$/);
    }
  });
  it('never shows an unknown code to the user', () => {
    expect(movementTypeLabel('SOME_NEW_CODE')).toBe('حركة مخزون');
    expect(movementTypeLabel(undefined)).toBe('حركة مخزون');
  });
});
