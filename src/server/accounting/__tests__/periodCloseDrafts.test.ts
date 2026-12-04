import { describe, expect, it, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({ drafts: [] as Array<{ docType: string; count: string }>, tx: null as any }));
state.tx = {
  query: async (sql: string) => (/WITH drafts/i.test(sql) ? { rows: state.drafts } : { rows: [] }),
};
vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: async (_companyId: string, fn: (tx: any) => Promise<any>) => fn(state.tx),
}));

import { PeriodService } from '../periodService.js';
import { ValidationError } from '../../http/errors.js';

/**
 * 7ب: closing a period while drafts are still dated inside it. A draft dated in a closed period can never
 * be posted afterwards - posting is refused by the period guard - so the only way out is cancelling it.
 * The close must therefore refuse and name what is still open, instead of closing over it.
 */
const periodRepo: any = {
  findByIdForUpdate: vi.fn(async () => ({
    id: 'p1',
    code: '2026-12',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    isClosed: false,
  })),
  setClosed: vi.fn(async () => ({ id: 'p1', code: '2026-12', isClosed: true })),
};
const audit: any = { record: vi.fn(async () => undefined) };

describe('closePeriod and open drafts', () => {
  beforeEach(() => {
    state.drafts = [];
    periodRepo.setClosed.mockClear();
  });

  it('refuses to close a period that still has drafts dated inside it', async () => {
    state.drafts = [{ docType: 'sales_invoice', count: '2' }];
    const svc = new PeriodService(periodRepo, audit);
    await expect(svc.closePeriod('c1', 'p1', 'u1')).rejects.toBeInstanceOf(ValidationError);
    expect(periodRepo.setClosed).not.toHaveBeenCalled();
  });

  it('names the open document types and their counts in the refusal', async () => {
    state.drafts = [
      { docType: 'sales_invoice', count: '2' },
      { docType: 'journal_entry', count: '1' },
    ];
    const svc = new PeriodService(periodRepo, audit);
    await expect(svc.closePeriod('c1', 'p1', 'u1')).rejects.toThrow(/فواتير مبيعات: 2/);
    await expect(svc.closePeriod('c1', 'p1', 'u1')).rejects.toThrow(/قيود يومية: 1/);
  });

  it('closes normally when nothing inside the period is still a draft', async () => {
    const svc = new PeriodService(periodRepo, audit);
    await expect(svc.closePeriod('c1', 'p1', 'u1')).resolves.toMatchObject({ isClosed: true });
    expect(periodRepo.setClosed).toHaveBeenCalledTimes(1);
  });
});
