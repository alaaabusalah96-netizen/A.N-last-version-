import { describe, it, expect, vi } from 'vitest';

const queries: string[] = [];
let existing = false;
vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: async (_c: string, fn: any) =>
    fn({
      query: async (sql: string) => {
        queries.push(sql);
        if (/FROM fin_bank_statement_lines/.test(sql)) return { rows: existing ? [{ '?column?': 1 }] : [] };
        return { rows: [] };
      },
    }),
}));

import { BankReconcileService } from '../bankReconcileService.js';

const UUID = '11111111-1111-4111-8111-111111111111';
const mk = (existsAlready: boolean) => {
  existing = existsAlready;
  const inserted = vi.fn(async (_c: string, _a: string, lines: any[]) => lines);
  const svc = new BankReconcileService(
    { findById: async () => ({ isActive: true }) } as any,
    { insertStatementLines: inserted } as any,
    { record: async () => undefined } as any
  );
  return { svc, inserted };
};
const line = { statementDate: '2026-11-30', reference: 'R1', description: 'x', debitAmount: '5', creditAmount: '0' };

describe('bank statement duplicate import', () => {
  it('rejects a line already imported with the same reference', async () => {
    const { svc, inserted } = mk(true);
    await expect(svc.addStatementLines('c', UUID, [line] as any)).rejects.toThrow(/مستورد من قبل/);
    expect(inserted).not.toHaveBeenCalled();
  });
  it('rejects duplicates inside one batch', async () => {
    const { svc, inserted } = mk(false);
    await expect(svc.addStatementLines('c', UUID, [line, line] as any)).rejects.toThrow(/مكرر داخل نفس الملف/);
    expect(inserted).not.toHaveBeenCalled();
  });
  it('allows lines without reference even if identical', async () => {
    const { svc, inserted } = mk(false);
    const l = { ...line, reference: null };
    await svc.addStatementLines('c', UUID, [l, l] as any);
    expect(inserted).toHaveBeenCalled();
  });
});
