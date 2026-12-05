import { describe, it, expect } from 'vitest';
import { isUniqueViolation, rethrowAsConflict } from '../pgErrors.js';
import { ConflictError } from '../errors.js';

describe('unique violation mapping', () => {
  it('recognises SQLSTATE 23505 and nothing else', () => {
    expect(isUniqueViolation({ code: '23505' })).toBe(true);
    expect(isUniqueViolation({ code: '23503' })).toBe(false);
    expect(isUniqueViolation(new Error('boom'))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation('23505')).toBe(false);
  });

  it('turns a collision into a conflict that names what collided', () => {
    const err: any = { code: '23505', constraint: 'uq_inv_stocktakes_open_warehouse' };
    expect(() => rethrowAsConflict(err, 'يوجد كشف جرد مفتوح لهذا المستودع بالفعل؛ أغلقه أو ألغِه أولاً')).toThrow(ConflictError);
    try { rethrowAsConflict(err, 'يوجد كشف جرد مفتوح لهذا المستودع بالفعل؛ أغلقه أو ألغِه أولاً'); } catch (e: any) {
      expect(e.statusCode).toBe(409);
      expect(e.message).toContain('كشف جرد مفتوح');
    }
  });

  it('never swallows a different database error', () => {
    const err: any = { code: '40001', message: 'deadlock detected' };
    expect(() => rethrowAsConflict(err, 'x')).toThrow('deadlock detected');
  });
});
