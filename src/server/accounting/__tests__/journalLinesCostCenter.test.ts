import { describe, it, expect } from 'vitest';
import { JournalRepository } from '../journalRepository.js';

function fakeExec() {
  const calls: string[] = [];
  const exec: any = {
    query: async (sql: string) => {
      calls.push(sql);
      if (/FROM journal_entries/.test(sql)) {
        return { rows: [{ id: 'e1', companyId: 'c1', entryDate: '2026-12-03', entryNo: 'JE-1', status: 'posted', memo: null }] };
      }
      return { rows: [{ id: 'l1', entryId: 'e1', accountId: 'a1', debit: '10', credit: '0', lineMemo: null, accountCode: '5100', accountNameAr: 'مصروف', costCenterId: 'cc-1' }] };
    },
  };
  return { exec, calls };
}

describe('journal entry reads carry the cost center of every line', () => {
  it('JCC-1 findById selects cost_center_id and returns it on the line', async () => {
    const { exec, calls } = fakeExec();
    const entry = await new JournalRepository().findById('c1', 'e1', exec);
    const linesSql = calls.find((s) => /FROM journal_lines/.test(s)) || '';
    expect(linesSql).toMatch(/cost_center_id/);
    expect((entry as any).lines[0].costCenterId).toBe('cc-1');
  });
});
