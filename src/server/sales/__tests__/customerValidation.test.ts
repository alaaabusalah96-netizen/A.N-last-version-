import { describe, it, expect, vi } from 'vitest';
import { CustomerService } from '../customerService.js';
import { ConflictError, ValidationError } from '../../http/errors.js';

const COMP = '11111111-1111-4111-8111-111111111111';

function build(existing: Array<Record<string, any>> = [], opts: { deleteError?: any } = {}) {
  const repo: any = {
    findByCode: vi.fn(async (_c: string, code: string) => existing.find((e) => e.code === code) || null),
    findConflict: vi.fn(async (_c: string, probe: any, excludeId?: string | null) => {
      return (
        existing.find(
          (e) =>
            e.id !== excludeId &&
            ((probe.taxNumber && e.taxNumber === probe.taxNumber) ||
              (probe.phone && e.phone === probe.phone) ||
              (probe.nameAr && String(e.nameAr).trim().toLowerCase() === probe.nameAr))
        ) || null
      );
    }),
    create: vi.fn(async (_c: string, input: any) => ({ id: 'new-1', companyId: COMP, ...input })),
    update: vi.fn(async (_c: string, id: string, input: any) => ({ id, companyId: COMP, code: 'C1', nameAr: 'x', ...input })),
    delete: vi.fn(async () => {
      if (opts.deleteError) throw opts.deleteError;
      return true;
    }),
  };
  const audit: any = { record: vi.fn() };
  return { svc: new CustomerService(repo, audit), repo };
}

const base = { code: 'C9', nameAr: 'عميل جديد', phone: '01000000009', taxNumber: '123456789' };

describe('C1/C3/C4 customer validation', () => {
  it('C1: rejects a duplicate tax number with 409 naming the existing customer and code', async () => {
    const { svc } = build([{ id: 'c-1', code: 'C1', nameAr: 'شركة الأمل', phone: '01111111111', taxNumber: '999888777' }]);
    await expect(svc.createCustomer(COMP, { ...base, taxNumber: '999888777' })).rejects.toBeInstanceOf(ConflictError);
    await expect(svc.createCustomer(COMP, { ...base, taxNumber: '999888777' })).rejects.toThrow(/شركة الأمل[\s\S]*C1/);
  });

  it('C1: rejects a duplicate phone with 409 naming the existing customer and code', async () => {
    const { svc } = build([{ id: 'c-1', code: 'C1', nameAr: 'شركة الأمل', phone: '01111111111', taxNumber: '999888777' }]);
    await expect(svc.createCustomer(COMP, { ...base, phone: '01111111111' })).rejects.toThrow(/شركة الأمل[\s\S]*C1/);
  });

  it('C1: rejects a duplicate customer name in the same company', async () => {
    const { svc } = build([{ id: 'c-1', code: 'C1', nameAr: 'شركة الأمل', phone: '01111111111', taxNumber: '999888777' }]);
    await expect(svc.createCustomer(COMP, { ...base, nameAr: ' شركة الأمل ' })).rejects.toBeInstanceOf(ConflictError);
  });

  it('C3: accepts exactly 9 digits and rejects anything else on create', async () => {
    const { svc } = build([]);
    for (const bad of ['12345678', '1234567890', '12345678a', '١٢٣٤٥٦٧٨٩']) {
      await expect(svc.createCustomer(COMP, { ...base, code: 'C' + bad.length, taxNumber: bad })).rejects.toBeInstanceOf(ValidationError);
    }
    await expect(svc.createCustomer(COMP, { ...base, taxNumber: '123456789' })).resolves.toBeTruthy();
  });

  it('C4: rejects a negative credit limit on create and update', async () => {
    const { svc } = build([]);
    await expect(svc.createCustomer(COMP, { ...base, creditLimit: -1 })).rejects.toBeInstanceOf(ValidationError);
    await expect(svc.updateCustomer(COMP, 'c-1', { creditLimit: -0.01 })).rejects.toBeInstanceOf(ValidationError);
  });

  it('C3/C1: applies the same rules on update, but lets a customer keep its own tax number', async () => {
    const { svc } = build([{ id: 'c-1', code: 'C1', nameAr: 'شركة الأمل', phone: '01111111111', taxNumber: '999888777' }]);
    await expect(svc.updateCustomer(COMP, 'c-1', { taxNumber: '12345678' })).rejects.toBeInstanceOf(ValidationError);
    await expect(svc.updateCustomer(COMP, 'c-1', { taxNumber: '999888777' })).resolves.toBeTruthy();
  });

  it('C3: rejects a bad tax number inside a bulk import row', async () => {
    const { svc } = build([]);
    await expect(
      svc.importCustomers(COMP, [{ code: 'C1', nameAr: 'أ', taxNumber: '123' } as any])
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('translates a 23503 foreign-key error on delete into an Arabic "linked to operations" message', async () => {
    const { svc } = build([], { deleteError: Object.assign(new Error('fk'), { code: '23503' }) });
    await expect(svc.deleteCustomer(COMP, 'c-1')).rejects.toThrow(/مرتبط بعمليات/);
  });
});
