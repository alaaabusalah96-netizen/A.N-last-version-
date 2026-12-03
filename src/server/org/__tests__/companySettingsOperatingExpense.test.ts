import { describe, it, expect, vi } from 'vitest';
import { CompanySettingsRepository } from '../companySettingsRepository.js';

const OPERATING = '44444444-4444-4444-8444-444444444444';
const SALES_RETURNS = '55555555-5555-4555-8555-555555555555';

describe('CompanySettingsRepository — operating expense account wiring', () => {
  it('binds operating_expense_account_id to $35 and its "was provided" flag to $36 (sales returns stays $34)', async () => {
    const captured: any[] = [];
    const exec: any = {
      query: vi.fn(async (_sql: string, params: any[]) => {
        captured.push(params);
        return { rows: [{ companyId: 'c1' }] };
      }),
    };

    await new CompanySettingsRepository().upsert(
      'c1',
      { operatingExpenseAccountId: OPERATING, salesReturnsAccountId: SALES_RETURNS } as any,
      'u1',
      exec
    );

    const p = captured[0];
    expect(p[33]).toBe(SALES_RETURNS);
    expect(p[34]).toBe(OPERATING);
    expect(p[35]).toBe(true);
  });

  it('keeps the operating account untouched when the field is absent (flag false)', async () => {
    const captured: any[] = [];
    const exec: any = {
      query: vi.fn(async (_sql: string, params: any[]) => {
        captured.push(params);
        return { rows: [{ companyId: 'c1' }] };
      }),
    };

    await new CompanySettingsRepository().upsert('c1', {} as any, 'u1', exec);

    const p = captured[0];
    expect(p[34]).toBeNull();
    expect(p[35]).toBe(false);
  });
});
