import { describe, it, expect, beforeEach, vi } from 'vitest';
import { JournalService } from '../journalService.js';

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: vi.fn((_companyId: string, callback: (tx: unknown) => Promise<unknown>) => callback(mockTx)),
}));

const COMP_ID = '11111111-1111-4111-8111-111111111111';
const ENTRY_ID = '22222222-2222-4222-8222-222222222222';
const ACTOR_ID = '55555555-5555-4555-8555-555555555555';

let mockTx: { query: ReturnType<typeof vi.fn> };

function postedEntry() {
  return {
    id: ENTRY_ID,
    companyId: COMP_ID,
    entryNo: 'JE-000007',
    status: 'posted',
    memo: 'قيد إقفال',
    orgUnitId: null,
    reversedByEntryId: null,
    lines: [{ accountId: '66666666-6666-4666-8666-666666666666', debit: 100, credit: 0, lineMemo: null }],
  };
}

describe('a fiscal-year closing entry cannot be reversed from the journal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Y1: reversing the closing entry of a fiscal year is refused with an Arabic message and nothing is written', async () => {
    // The only query the guard makes is the lookup in the fiscal year closes register.
    mockTx = { query: vi.fn().mockResolvedValue({ rows: [{ fiscal_year_code: 'FY-2025' }] }) };
    const journalRepo = {
      findByIdForUpdate: vi.fn().mockResolvedValue(postedEntry()),
      createDraft: vi.fn(),
      linkReversal: vi.fn(),
    } as any;
    const svc = new JournalService(journalRepo, {} as any, {} as any);

    await expect(svc.reverseEntry(COMP_ID, ENTRY_ID, ACTOR_ID, 'سبب مكتوب', true, mockTx as any)).rejects.toThrow(
      /قيد إقفال السنة المالية/
    );
    expect(journalRepo.createDraft).not.toHaveBeenCalled();
    expect(journalRepo.linkReversal).not.toHaveBeenCalled();
  });

  it('Y2: the lookup targets the register by company and entry id', async () => {
    mockTx = { query: vi.fn().mockResolvedValue({ rows: [{ fiscal_year_code: 'FY-2025' }] }) };
    const journalRepo = { findByIdForUpdate: vi.fn().mockResolvedValue(postedEntry()) } as any;
    const svc = new JournalService(journalRepo, {} as any, {} as any);
    await svc.reverseEntry(COMP_ID, ENTRY_ID, ACTOR_ID, 'سبب', true, mockTx as any).catch(() => undefined);
    const call = mockTx.query.mock.calls[0];
    expect(String(call[0])).toContain('fin_fiscal_year_closes');
    expect(call[1]).toEqual([COMP_ID, ENTRY_ID]);
  });
});
