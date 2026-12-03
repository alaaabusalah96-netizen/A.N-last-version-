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

describe('adjustment note tax follows the original invoice tax', () => {
  // The original invoice carried 14% VAT (140 on 1000).
  const taxedInv = { ...inv, netTotal: 1000, taxTotal: 140 };

  it('accepts a note whose tax matches the original invoice rate', () => {
    expect(validateAdjustmentNote(base, taxedInv)).toEqual({ ok: true });
  });
  it('accepts a note whose tax is within the 0.02 rounding tolerance', () => {
    expect(validateAdjustmentNote({ ...base, taxAmount: 14.01 }, taxedInv)).toEqual({ ok: true });
  });
  it('rejects a note whose tax does not match the original invoice rate', () => {
    const r = validateAdjustmentNote({ ...base, taxAmount: 5 }, taxedInv);
    expect(r.ok === false && r.code).toBe('TAX_MISMATCH');
  });
  it('rejects a note carrying tax when the original invoice carried none', () => {
    const r = validateAdjustmentNote(base, { ...inv, netTotal: 1000, taxTotal: 0 });
    expect(r.ok === false && r.code).toBe('TAX_NOT_ON_ORIGINAL');
  });
  it('accepts a zero-tax note on a zero-tax original invoice', () => {
    expect(validateAdjustmentNote({ ...base, taxAmount: 0 }, { ...inv, netTotal: 1000, taxTotal: 0 })).toEqual({ ok: true });
  });
  it('skips the tax check when the original document stores no tax detail', () => {
    // Supplier documents have no tax detail at all (taxTotal null), so no rate can be enforced.
    expect(validateAdjustmentNote(base, { ...inv, taxTotal: null })).toEqual({ ok: true });
    expect(validateAdjustmentNote(base, inv)).toEqual({ ok: true });
  });
});
