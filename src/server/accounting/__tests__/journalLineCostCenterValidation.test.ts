import { describe, it, expect, vi } from 'vitest';
import { JournalService } from '../journalService.js';

const CC = '11111111-1111-4111-8111-111111111111';

const { txRef } = vi.hoisted(() => ({ txRef: { current: null as any } }));

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: vi.fn(async (_c: string, fn: (tx: any) => Promise<any>) => fn(txRef.current)),
}));
vi.mock('../../audit/auditService.js', () => ({
  defaultAuditService: { record: vi.fn(async () => undefined) },
  AuditService: vi.fn(() => ({ record: vi.fn(async () => undefined) })),
}));

function build(orgUnits: Record<string, { unitType: string; isActive: boolean }>) {
  const tx: any = {
    query: vi.fn(async (sql: string, params: any[]) => {
      if (/FROM org_units/.test(sql)) {
        const row = orgUnits[params[1]];
        return { rows: row ? [row] : [] };
      }
      return { rows: [] };
    }),
  };
  txRef.current = tx;
  const accountRepo: any = {
    findById: vi.fn(async (_c: string, id: string) => ({
      id,
      code: id === 'acct-a' ? '1100' : '5100',
      nameAr: 'حساب',
      isActive: true,
      isPostable: true,
    })),
  };
  const journalRepo: any = {
    createDraft: vi.fn(async () => ({ id: 'je-1', entryDate: '2026-12-04', lines: [] })),
  };
  return { svc: new JournalService(journalRepo, accountRepo, {} as any), journalRepo };
}

const entry = (costCenterId?: string) => ({
  entryDate: '2026-12-04',
  memo: 'قيد يدوي',
  lines: [
    { accountId: 'acct-a', debit: 100, credit: 0, costCenterId },
    { accountId: 'acct-b', debit: 0, credit: 100 },
  ],
} as any);

describe('a manual journal line validates its cost center exactly like a stock issue does', () => {
  it('JCC-M1 rejects a malformed cost center id with an Arabic message', async () => {
    const { svc, journalRepo } = build({});
    await expect(svc.createDraftEntry('c1', entry('not-a-uuid'))).rejects.toThrow(/مركز التكلفة غير صالح/);
    expect(journalRepo.createDraft).not.toHaveBeenCalled();
  });

  it('JCC-M2 rejects a unit that is not a cost centre (branch/department)', async () => {
    const { svc, journalRepo } = build({ [CC]: { unitType: 'branch', isActive: true } });
    await expect(svc.createDraftEntry('c1', entry(CC))).rejects.toThrow(/ليست مركز تكلفة/);
    expect(journalRepo.createDraft).not.toHaveBeenCalled();
  });

  it('JCC-M3 rejects an inactive cost centre', async () => {
    const { svc } = build({ [CC]: { unitType: 'cost_center', isActive: false } });
    await expect(svc.createDraftEntry('c1', entry(CC))).rejects.toThrow(/مركز التكلفة المحدد غير نشط/);
  });

  it('JCC-M4 rejects a cost centre that does not exist in this company with a 404-style error, not a raw FK failure', async () => {
    const { svc } = build({});
    await expect(svc.createDraftEntry('c1', entry(CC))).rejects.toThrow(/مركز التكلفة المحدد غير موجود/);
  });

  it('JCC-M5 accepts an active cost centre of the right type and still creates the draft', async () => {
    const { svc, journalRepo } = build({ [CC]: { unitType: 'cost_center', isActive: true } });
    const draft = await svc.createDraftEntry('c1', entry(CC));
    expect(draft.id).toBe('je-1');
    expect(journalRepo.createDraft).toHaveBeenCalledTimes(1);
  });

  it('JCC-M6 a line without a cost centre is untouched (no lookup, no failure)', async () => {
    const { svc, journalRepo } = build({});
    const draft = await svc.createDraftEntry('c1', entry(undefined));
    expect(draft.id).toBe('je-1');
    expect(journalRepo.createDraft).toHaveBeenCalledTimes(1);
  });
});
