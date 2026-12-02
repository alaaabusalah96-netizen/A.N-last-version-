import { describe, it, expect, vi } from 'vitest';
import { BankReconcileService } from '../bankReconcileService.js';
import { ValidationError } from '../../http/errors.js';

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: vi.fn((_companyId: string, callback: (tx: unknown) => Promise<unknown>) =>
    callback(mockTx)
  ),
}));

const mockTx = { query: vi.fn().mockResolvedValue({ rows: [] }) };

const COMP_ID = '11111111-1111-4111-8111-111111111111';
const BANK_ID = '22222222-2222-4222-8222-222222222222';
const GL_BANK_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '77777777-7777-4777-8777-777777777777';
const OTHER_USER = '88888888-8888-4888-8888-888888888888';

function buildService(options: {
  existingRecon?: { id: string } | null;
  matchedBy?: string | null;
  lineReconciliationId?: string | null;
  actorRole?: string;
}) {
  const accountRepo = {
    lockForUpdate: vi.fn().mockResolvedValue({
      id: BANK_ID,
      companyId: COMP_ID,
      glAccountId: GL_BANK_ID,
      openingBalance: '100.00',
      isActive: true,
    }),
    markReconciled: vi.fn().mockResolvedValue(undefined),
  } as any;

  const reconRepo = {
    listStatementLines: vi.fn().mockResolvedValue([
      {
        id: 'stmt-1',
        debitAmount: '0.00',
        creditAmount: '400.00',
        status: 'matched',
        matchedBy: options.matchedBy === undefined ? OTHER_USER : options.matchedBy,
        reconciliationId: options.lineReconciliationId ?? null,
      },
    ]),
    listPostedGlMovements: vi.fn().mockResolvedValue([
      { journalLineId: 'gl-1', debit: '400.00', credit: '0.00', isMatched: true },
    ]),
    findCompletedForPeriod: vi.fn().mockResolvedValue(options.existingRecon ?? null),
    createCompletedReconciliation: vi.fn().mockResolvedValue({
      id: 'recon-1',
      statementEndDate: '2026-11-30',
      statementEndingBalance: '500.00',
      bookBalance: '500.00',
      differenceAmount: '0.00',
      status: 'completed',
    }),
    linkMatchedLinesToReconciliation: vi.fn().mockResolvedValue(1),
  } as any;

  const auditService = { record: vi.fn().mockResolvedValue(undefined) } as any;
  const svc = new BankReconcileService(accountRepo, reconRepo, auditService);
  return { svc, accountRepo, reconRepo };
}

describe('Bank reconciliation guards: duplicate period, segregation of duties, last reconciled stamp', () => {
  it('G1: refuses a second completed reconciliation for the same bank account and statement date with an Arabic message', async () => {
    const { svc, reconRepo } = buildService({ existingRecon: { id: 'existing-recon' } });

    await expect(
      svc.completeReconciliation(
        COMP_ID,
        BANK_ID,
        { statementEndDate: '2026-11-30', statementEndingBalance: '500.00' },
        ACTOR_ID,
        'accountant'
      )
    ).rejects.toThrow(ValidationError);

    await expect(
      svc.completeReconciliation(
        COMP_ID,
        BANK_ID,
        { statementEndDate: '2026-11-30', statementEndingBalance: '500.00' },
        ACTOR_ID,
        'accountant'
      )
    ).rejects.toThrow(/تسوية معتمدة/);

    expect(reconRepo.createCompletedReconciliation).not.toHaveBeenCalled();
  });

  it('G2b: lines already settled by an earlier reconciliation do not block approving a new period', async () => {
    const { svc, reconRepo } = buildService({ matchedBy: ACTOR_ID, lineReconciliationId: 'earlier-recon' });
    const completed = await svc.completeReconciliation(
      COMP_ID,
      BANK_ID,
      { statementEndDate: '2026-11-30', statementEndingBalance: '500.00' },
      ACTOR_ID,
      'accountant'
    );
    expect(completed.status).toBe('completed');
    expect(reconRepo.createCompletedReconciliation).toHaveBeenCalled();
  });

  it('G2: refuses approval by the same user who matched the statement lines, unless a platform admin', async () => {
    const { svc, reconRepo } = buildService({ matchedBy: ACTOR_ID });

    await expect(
      svc.completeReconciliation(
        COMP_ID,
        BANK_ID,
        { statementEndDate: '2026-11-30', statementEndingBalance: '500.00' },
        ACTOR_ID,
        'accountant'
      )
    ).rejects.toThrow(/نفس المستخدم/);
    expect(reconRepo.createCompletedReconciliation).not.toHaveBeenCalled();

    const completed = await svc.completeReconciliation(
      COMP_ID,
      BANK_ID,
      { statementEndDate: '2026-11-30', statementEndingBalance: '500.00' },
      ACTOR_ID,
      'platform_admin'
    );
    expect(completed.status).toBe('completed');
  });

  it('G3: findById returns lastReconciledAt computed from the latest completed reconciliation', async () => {
    const { BankAccountRepository } = await import('../bankAccountRepository.js');
    const repo = new BankAccountRepository();
    const queries: string[] = [];
    const executor = {
      query: vi.fn().mockImplementation(async (sql: string) => {
        queries.push(String(sql));
        return { rows: [] };
      }),
    } as any;

    await repo.findById(COMP_ID, BANK_ID, executor);

    expect(queries.length).toBe(1);
    expect(queries[0]).toContain('lastReconciledAt');
    expect(queries[0]).toContain('MAX(r.completed_at)');
  });
});
