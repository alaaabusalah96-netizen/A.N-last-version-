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

  it('turns a collision on the expected constraint into a conflict that names what collided', () => {
    const err: any = { code: '23505', constraint: 'uq_inv_stocktakes_open_warehouse' };
    const msg = 'يوجد كشف جرد مفتوح لهذا المستودع بالفعل؛ أغلقه أو ألغِه أولاً';
    expect(() => rethrowAsConflict(err, msg, 'uq_inv_stocktakes_open_warehouse')).toThrow(ConflictError);
    try { rethrowAsConflict(err, msg, 'uq_inv_stocktakes_open_warehouse'); } catch (e: any) {
      expect(e.statusCode).toBe(409);
      expect(e.message).toContain('كشف جرد مفتوح');
    }
  });

  it('accepts a list of acceptable constraint names', () => {
    const err: any = { code: '23505', constraint: 'idx_sales_documents_company_type_no' };
    expect(() =>
      rethrowAsConflict(err, 'رقم المستند مستخدم بالفعل', ['uq_sales_documents_no', 'idx_sales_documents_company_type_no'])
    ).toThrow(ConflictError);
  });

  it('never maps a collision on a DIFFERENT constraint to this message', () => {
    // A unique violation on some other column of the same table is not "the number is taken": telling the
    // user to retry would be wrong, and it would hide which field actually collided.
    const err: any = { code: '23505', constraint: 'uq_fleet_vehicles_company_plate' };
    expect(() => rethrowAsConflict(err, 'رقم المستند مستخدم بالفعل', 'idx_sales_documents_company_type_no')).toThrow(
      err
    );
  });

  it('never maps a 23505 that carries no constraint name', () => {
    const err: any = { code: '23505' };
    expect(() => rethrowAsConflict(err, 'x', 'idx_sales_documents_company_type_no')).toThrow(err);
  });

  it('never swallows a different database error', () => {
    const err: any = { code: '40001', message: 'deadlock detected' };
    expect(() => rethrowAsConflict(err, 'x', 'any_constraint')).toThrow('deadlock detected');
  });
});
