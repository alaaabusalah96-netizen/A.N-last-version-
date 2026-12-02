import { describe, it, expect, vi } from 'vitest';
import { planFiscalYearPeriods, seedCompanyAccountingPeriods } from '../companyAccountingPeriods';
import { CompanyService } from '../companyService';

const COMP = '11111111-1111-4111-8111-111111111111';

describe('planFiscalYearPeriods', () => {
  it('January start: twelve periods of the current calendar year', () => {
    const p = planFiscalYearPeriods(new Date(Date.UTC(2026, 11, 2)), 1);
    expect(p).toHaveLength(12);
    expect(p[0]).toEqual({ code: '2026-01', startDate: '2026-01-01', endDate: '2026-01-31' });
    expect(p[1].endDate).toBe('2026-02-28');
    expect(p[11]).toEqual({ code: '2026-12', startDate: '2026-12-01', endDate: '2026-12-31' });
  });
  it('July start, today in December: year runs July 2026 to June 2027', () => {
    const p = planFiscalYearPeriods(new Date(Date.UTC(2026, 11, 2)), 7);
    expect(p[0].code).toBe('2026-07');
    expect(p[11]).toEqual({ code: '2027-06', startDate: '2027-06-01', endDate: '2027-06-30' });
  });
  it('July start, today in March: the year began the previous July', () => {
    const p = planFiscalYearPeriods(new Date(Date.UTC(2026, 2, 5)), 7);
    expect(p[0].code).toBe('2025-07');
    expect(p[11].code).toBe('2026-06');
  });
  it('leap year February ends on the 29th', () => {
    const p = planFiscalYearPeriods(new Date(Date.UTC(2028, 5, 1)), 1);
    expect(p[1].endDate).toBe('2028-02-29');
  });
});

describe('seedCompanyAccountingPeriods', () => {
  function tx(existing: number, month: number | null) {
    const inserts: any[][] = [];
    const t: any = {
      query: vi.fn(async (sql: string, params: any[]) => {
        if (sql.includes('count(*)')) return { rows: [{ n: String(existing) }] };
        if (sql.includes('fiscal_year_start_month')) return { rows: month ? [{ m: month }] : [] };
        inserts.push(params);
        return { rows: [] };
      }),
    };
    return { t, inserts };
  }
  it('creates twelve open periods for a new company', async () => {
    const { t, inserts } = tx(0, null);
    const r = await seedCompanyAccountingPeriods(t, COMP, new Date(Date.UTC(2026, 11, 2)));
    expect(r.createdCount).toBe(12);
    expect(inserts).toHaveLength(12);
    expect(inserts[0].slice(0, 2)).toEqual([COMP, '2026-01']);
  });
  it('uses the company fiscal year start month', async () => {
    const { t, inserts } = tx(0, 7);
    await seedCompanyAccountingPeriods(t, COMP, new Date(Date.UTC(2026, 11, 2)));
    expect(inserts[0][1]).toBe('2026-07');
  });
  it('never touches a company that already has periods', async () => {
    const { t, inserts } = tx(3, null);
    const r = await seedCompanyAccountingPeriods(t, COMP);
    expect(r.createdCount).toBe(0);
    expect(inserts).toHaveLength(0);
  });
  it('company creation runs the period seeding in the same transaction', async () => {
    const txx: any = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    const executor: any = { withTransaction: async (fn: any) => fn(txx) };
    const seedP = vi.fn().mockResolvedValue({ createdCount: 12 });
    await new CompanyService().createCompanyWithAdmin({ code: 'NEW2', nameAr: 'جديدة' }, 'u1', '1.1.1.1', {
      companyRepo: { create: vi.fn().mockResolvedValue({ id: COMP, code: 'NEW2', nameAr: 'جديدة' }) } as any,
      membershipRepo: { addMember: vi.fn() } as any,
      auditService: { record: vi.fn() } as any,
      getExecutor: async () => executor,
      seedAccountingDefaults: vi.fn().mockResolvedValue({ createdCount: 1, accounts: [] }),
      seedAccountingPeriods: seedP,
    });
    expect(seedP).toHaveBeenCalledWith(txx, COMP);
  });
  it('a failing period insert rejects creation (the transaction wrapper rolls everything back)', async () => {
    const txx: any = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    const executor: any = { withTransaction: async (fn: any) => fn(txx) };
    await expect(
      new CompanyService().createCompanyWithAdmin({ code: 'NEW3', nameAr: 'جديدة' }, 'u1', '1.1.1.1', {
        companyRepo: { create: vi.fn().mockResolvedValue({ id: COMP, code: 'NEW3', nameAr: 'جديدة' }) } as any,
        membershipRepo: { addMember: vi.fn() } as any,
        auditService: { record: vi.fn() } as any,
        getExecutor: async () => executor,
        seedAccountingDefaults: vi.fn().mockResolvedValue({ createdCount: 1, accounts: [] }),
        seedAccountingPeriods: vi.fn().mockRejectedValue(new Error('period insert failed')),
      })
    ).rejects.toThrow(/period insert failed/);
  });
});
