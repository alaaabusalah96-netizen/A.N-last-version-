import { describe, it, expect } from 'vitest';
import { validateAdjustmentNote, adjustmentNoteLabelAr } from '../adjustmentNoteGuards.js';

const inv = { id: 'inv-1', partyId: 'cus-1', partyType: 'customer' as const, status: 'posted', total: 1140, alreadyAdjustedDown: 0, alreadyAdjustedUp: 0 };
const base = { direction: 'decrease' as const, partyType: 'customer' as const, partyId: 'cus-1', originalInvoiceId: 'inv-1', netAmount: 100, taxAmount: 14, reason: 'تصحيح سعر', noteDate: '2026-12-02' };

describe('adjustment note guards (EG e-invoice naming: increase = اشعار اضافة, decrease = اشعار خصم)', () => {
  it('accepts a valid decrease note', () => {
    expect(validateAdjustmentNote(base, inv)).toEqual({ ok: true });
  });
  it('rejects a note without an original invoice', () => {
    const r = validateAdjustmentNote({ ...base, originalInvoiceId: '' }, null);
    expect(r).toEqual({ ok: false, code: 'NO_ORIGINAL_INVOICE', message: 'لا يمكن إصدار إشعار بدون فاتورة أصلية صحيحة' });
  });
  it('rejects a cancelled invoice', () => {
    const r = validateAdjustmentNote(base, { ...inv, status: 'cancelled' });
    expect(r.ok === false && r.code).toBe('INVOICE_CANCELLED');
  });
  it('rejects a party that differs from the invoice party', () => {
    const r = validateAdjustmentNote({ ...base, partyId: 'cus-2' }, inv);
    expect(r.ok === false && r.code).toBe('PARTY_MISMATCH');
  });
  it('rejects a decrease above the remaining adjustable invoice value', () => {
    const r = validateAdjustmentNote({ ...base, netAmount: 1100, taxAmount: 154 }, { ...inv, alreadyAdjustedDown: 100 });
    expect(r.ok === false && r.code).toBe('EXCEEDS_INVOICE');
  });
  it('rejects a missing reason and non-positive amounts', () => {
    expect((validateAdjustmentNote({ ...base, reason: '  ' }, inv) as any).code).toBe('REASON_REQUIRED');
    expect((validateAdjustmentNote({ ...base, netAmount: 0, taxAmount: 0 }, inv) as any).code).toBe('AMOUNT_INVALID');
  });
  it('labels direction by Egyptian convention', () => {
    expect(adjustmentNoteLabelAr('increase')).toBe('إشعار إضافة');
    expect(adjustmentNoteLabelAr('decrease')).toBe('إشعار خصم');
  });
});
