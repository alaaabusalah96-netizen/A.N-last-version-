import { describe, it, expect } from 'vitest';
import { TaxCodeService } from '../taxCodeService.js';
import { ValidationError, ConflictError, NotFoundError } from '../../http/errors.js';

const COMP = '11111111-1111-4111-8111-111111111111';
const ID = '22222222-2222-4222-8222-222222222222';

function exec(handler: (sql: string, p: any[]) => any[]) {
  return { query: async (sql: string, p: any[]) => ({ rows: handler(sql, p) }) } as any;
}

describe('TaxCodeService', () => {
  const svc = new TaxCodeService();

  it('lists codes with numeric rates', async () => {
    const r = await svc.list(COMP, exec(() => [{ id: ID, company_id: COMP, code: 'VAT14', name_ar: 'ضريبة 14', rate: '14.00', is_active: true }]));
    expect(r).toEqual([{ id: ID, companyId: COMP, code: 'VAT14', nameAr: 'ضريبة 14', rate: 14, isActive: true }]);
  });

  it('creates a code in upper case', async () => {
    let inserted: any[] = [];
    const ex = exec((sql, p) => {
      if (sql.startsWith('SELECT 1')) return [];
      inserted = p;
      return [{ id: ID, company_id: COMP, code: p[1], name_ar: p[2], rate: String(p[3]), is_active: true }];
    });
    const r = await svc.create(COMP, { code: ' vat14 ', nameAr: 'ضريبة 14', rate: 14 }, ex);
    expect(inserted[1]).toBe('VAT14');
    expect(r.rate).toBe(14);
  });

  it('rejects a duplicate code, a bad rate and a bad code', async () => {
    await expect(svc.create(COMP, { code: 'A', nameAr: 'x', rate: 5 }, exec(() => [{ x: 1 }]))).rejects.toThrow(ConflictError);
    await expect(svc.create(COMP, { code: 'A', nameAr: 'x', rate: 101 }, exec(() => []))).rejects.toThrow(ValidationError);
    await expect(svc.create(COMP, { code: 'ضريبة', nameAr: 'x', rate: 5 }, exec(() => []))).rejects.toThrow(ValidationError);
    await expect(svc.create(COMP, { code: 'A', nameAr: ' ', rate: 5 }, exec(() => []))).rejects.toThrow(ValidationError);
  });

  it('activates and deactivates, and reports a missing code', async () => {
    const ok = await svc.setActive(COMP, ID, false, exec(() => [{ id: ID, company_id: COMP, code: 'A', name_ar: 'x', rate: '5', is_active: false }]));
    expect(ok.isActive).toBe(false);
    await expect(svc.setActive(COMP, ID, true, exec(() => []))).rejects.toThrow(NotFoundError);
    await expect(svc.setActive(COMP, 'bad', true, exec(() => []))).rejects.toThrow(ValidationError);
  });
});
