import { describe, it, expect } from 'vitest';
import { parseSalesInvoiceCursor } from '../../routes/salesRoutes.js';
import { ValidationError } from '../../http/errors.js';

// The invoice list pages with a keyset cursor (createdAt + id). Before this the cursor went to SQL unchecked,
// so a garbage id surfaced as a generic invalid-uuid error instead of telling the caller the cursor is bad.
describe('sales invoice cursor validation', () => {
  it('accepts a well-formed cursor and passes both parts through', () => {
    const id = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
    expect(parseSalesInvoiceCursor({ cursorCreatedAt: '2026-12-05T07:00:00.000Z', cursorId: id }))
      .toEqual({ cursorCreatedAt: '2026-12-05T07:00:00.000Z', cursorId: id });
  });

  it('accepts no cursor at all', () => {
    expect(parseSalesInvoiceCursor({})).toEqual({ cursorCreatedAt: undefined, cursorId: undefined });
  });

  it('rejects a cursor id that is not a uuid with a clear 400 message', () => {
    expect(() => parseSalesInvoiceCursor({ cursorId: 'garbage' })).toThrow(ValidationError);
    try { parseSalesInvoiceCursor({ cursorId: 'garbage' }); } catch (e: any) {
      expect(e.message).toBe('مؤشر ترقيم الصفحات غير صالح');
      expect(e.statusCode).toBe(400);
    }
  });

  it('rejects a cursor date that is not a date', () => {
    expect(() => parseSalesInvoiceCursor({ cursorCreatedAt: 'not-a-date' })).toThrow(ValidationError);
  });

  it('ignores empty strings instead of treating them as a cursor', () => {
    expect(parseSalesInvoiceCursor({ cursorCreatedAt: '', cursorId: '' }))
      .toEqual({ cursorCreatedAt: undefined, cursorId: undefined });
  });

  it('ignores non-string values (arrays from repeated query params)', () => {
    expect(parseSalesInvoiceCursor({ cursorId: ['a', 'b'] })).toEqual({ cursorCreatedAt: undefined, cursorId: undefined });
  });
});
