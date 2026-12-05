import { beforeEach, describe, expect, it, vi } from 'vitest';

const holder: { tx: any } = { tx: null };
vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: async (_companyId: string, fn: (tx: any) => Promise<any>) => fn(holder.tx),
}));

import { BankReconcileService } from '../bankReconcileService.js';
import { ConflictError } from '../../http/errors.js';

/**
 * Regression guard: statement import used to take one exclusive advisory lock per
 * (company, bank account) for the whole insert loop, so a large statement blocked every
 * other import on that account. The lock is now per distinct statement date, which is the
 * exact scope a duplicate line can collide in, and dates are locked in sorted order.
 */
describe('bank statement import locking', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const accountId = '22222222-2222-4222-8222-222222222222';

  const accountRepo: any = {
    findById: vi.fn(async () => ({ id: accountId, isActive: true })),
  };
  const reconRepo: any = {
    insertStatementLines: vi.fn(async (_c: string, _a: string, lines: any[]) => lines.map((l, i) => ({ id: 'l' + i, ...l }))),
  };
  const auditService: any = { record: vi.fn(async () => undefined) };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeTx() {
    const locks: string[] = [];
    const tx: any = {
      query: vi.fn(async (sql: string, params?: any[]) => {
        if (sql.includes('pg_advisory_xact_lock')) {
          locks.push(params![0]);
          return { rows: [] };
        }
        return { rows: [] };
      }),
    };
    return { tx, locks };
  }

  it('locks each distinct statement date once, in sorted order, and not the whole account', async () => {
    const { tx, locks } = makeTx();
    holder.tx = tx;
    const service = new BankReconcileService(accountRepo, reconRepo, auditService);

    await service.addStatementLines(companyId, accountId, [
      { statementDate: '2026-03-02', description: 'a', reference: 'R1', debitAmount: 10, creditAmount: 0 } as any,
      { statementDate: '2026-03-01', description: 'b', reference: 'R2', debitAmount: 0, creditAmount: 20 } as any,
      { statementDate: '2026-03-02', description: 'c', reference: 'R3', debitAmount: 5, creditAmount: 0 } as any,
    ]);

    expect(locks).toEqual([
      `bank_stmt_import:${companyId}:${accountId}:2026-03-01`,
      `bank_stmt_import:${companyId}:${accountId}:2026-03-02`,
    ]);
    expect(locks.some((k) => k === `bank_stmt_import:${companyId}:${accountId}`)).toBe(false);
  });

  it('still rejects a reference duplicated inside the same batch', async () => {
    const { tx } = makeTx();
    holder.tx = tx;
    const service = new BankReconcileService(accountRepo, reconRepo, auditService);

    await expect(
      service.addStatementLines(companyId, accountId, [
        { statementDate: '2026-03-02', description: 'a', reference: 'R1', debitAmount: 10, creditAmount: 0 } as any,
        { statementDate: '2026-03-02', description: 'b', reference: 'R1', debitAmount: 10, creditAmount: 0 } as any,
      ])
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('rejects a line that already exists for the same account and date', async () => {
    const locks: string[] = [];
    const tx: any = {
      query: vi.fn(async (sql: string, params?: any[]) => {
        if (sql.includes('pg_advisory_xact_lock')) {
          locks.push(params![0]);
          return { rows: [] };
        }
        return { rows: [{ '?column?': 1 }] };
      }),
    };
    holder.tx = tx;
    const service = new BankReconcileService(accountRepo, reconRepo, auditService);

    await expect(
      service.addStatementLines(companyId, accountId, [
        { statementDate: '2026-03-02', description: 'a', reference: 'R1', debitAmount: 10, creditAmount: 0 } as any,
      ])
    ).rejects.toBeInstanceOf(ConflictError);
    expect(reconRepo.insertStatementLines).not.toHaveBeenCalled();
  });
});
