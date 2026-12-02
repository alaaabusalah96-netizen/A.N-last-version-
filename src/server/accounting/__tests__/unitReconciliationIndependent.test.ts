import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: async (_c: string, fn: any) => fn(mockExecutor),
}));
vi.mock('../../org/orgUnitService.js', () => ({
  defaultOrgUnitService: { listUserScopes: vi.fn().mockResolvedValue([]), assertUserOrgAccess: vi.fn() },
}));

let unitRows: any[] = [];
const mockExecutor = { query: async () => ({ rows: unitRows }) };

import { TrialBalanceService } from '../trialBalanceService';

function tb(debit: number, credit: number) {
  return { rows: [], grandTotalDebit: debit, grandTotalCredit: credit, isBalanced: debit === credit } as any;
}

describe('getUnitReconciliation uses an independent company total', () => {
  it('matches when the trial balance total equals units + unassigned', async () => {
    unitRows = [
      { orgUnitId: 'u1', nameAr: 'وحدة 1', totalDebit: '100.00', totalCredit: '40.00' },
      { orgUnitId: null, nameAr: null, totalDebit: '50.00', totalCredit: '110.00' },
    ];
    const svc = new TrialBalanceService();
    vi.spyOn(svc, 'getTrialBalance').mockResolvedValue(tb(150, 150));
    const r = await svc.getUnitReconciliation('c1', {}, undefined, true);
    expect(r.reconciled).toBe(true);
    expect(r.differenceDebit).toBe(0);
  });
  it('shows the real difference when the trial balance total differs from the units', async () => {
    unitRows = [{ orgUnitId: 'u1', nameAr: 'وحدة 1', totalDebit: '100.00', totalCredit: '100.00' }];
    const svc = new TrialBalanceService();
    vi.spyOn(svc, 'getTrialBalance').mockResolvedValue(tb(130, 100));
    const r = await svc.getUnitReconciliation('c1', {}, undefined, true);
    expect(r.reconciled).toBe(false);
    expect(r.differenceDebit).toBe(30);
    expect(r.differenceCredit).toBe(0);
  });
});
