import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * A deadlock (40P01) or serialization failure (40001) rolls the whole transaction back and Postgres expects
 * the client to try again. Before this, both surfaced to the user as 500 INTERNAL; the tenant transaction
 * runner now retries them once, and only for a transaction it opened itself.
 */
const withTransaction = vi.fn();

vi.mock('../index.js', () => ({
  getExecutorForCompany: vi.fn(async () => ({ withTransaction })),
}));

const { withTenantTransaction, isRetryableTransactionError } = await import('../transactionManager.js');
const { tenantContextStorage } = await import('../tenantContext.js');

function fakeTx() {
  return { query: vi.fn(async () => ({ rows: [] })) };
}

const txError = (code: string) => Object.assign(new Error(`pg ${code}`), { code });

describe('tenant transaction retry', () => {
  beforeEach(() => {
    withTransaction.mockReset();
  });

  it('recognises only the two retryable SQLSTATEs', () => {
    expect(isRetryableTransactionError(txError('40001'))).toBe(true);
    expect(isRetryableTransactionError(txError('40P01'))).toBe(true);
    expect(isRetryableTransactionError(txError('23505'))).toBe(false);
    expect(isRetryableTransactionError(new Error('boom'))).toBe(false);
    expect(isRetryableTransactionError(null)).toBe(false);
  });

  it('retries once after a deadlock and returns the retry result', async () => {
    withTransaction
      .mockImplementationOnce(async () => {
        throw txError('40P01');
      })
      .mockImplementationOnce(async (cb: any) => cb(fakeTx()));

    const work = vi.fn(async () => 'done');
    await expect(withTenantTransaction('company-1', work)).resolves.toBe('done');
    expect(withTransaction).toHaveBeenCalledTimes(2);
    expect(work).toHaveBeenCalledTimes(1); // the first attempt died before the callback ran
  });

  it('retries once after a serialization failure', async () => {
    withTransaction
      .mockImplementationOnce(async (cb: any) => {
        await cb(fakeTx());
        throw txError('40001');
      })
      .mockImplementationOnce(async (cb: any) => cb(fakeTx()));

    const work = vi.fn(async () => 42);
    await expect(withTenantTransaction('company-1', work)).resolves.toBe(42);
    expect(work).toHaveBeenCalledTimes(2); // the rolled-back attempt is re-run from the start
  });

  it('gives up after one retry so a permanent conflict cannot loop', async () => {
    withTransaction.mockImplementation(async () => {
      throw txError('40001');
    });
    await expect(withTenantTransaction('company-1', async () => 'never')).rejects.toMatchObject({ code: '40001' });
    expect(withTransaction).toHaveBeenCalledTimes(2);
  });

  it('never retries an error that is not a lost race', async () => {
    withTransaction.mockImplementation(async () => {
      throw txError('23505');
    });
    await expect(withTenantTransaction('company-1', async () => 'never')).rejects.toMatchObject({ code: '23505' });
    expect(withTransaction).toHaveBeenCalledTimes(1);
  });

  it('honours retries: 0', async () => {
    withTransaction.mockImplementation(async () => {
      throw txError('40P01');
    });
    await expect(withTenantTransaction('company-1', async () => 'never', { retries: 0 })).rejects.toMatchObject({
      code: '40P01',
    });
    expect(withTransaction).toHaveBeenCalledTimes(1);
  });

  it('does not retry inside a transaction the caller already opened', async () => {
    // The caller's own earlier statements are part of that transaction; re-running only this callback would
    // repeat half a unit of work, so the decision belongs to the caller.
    withTransaction.mockReset();
    const work = vi.fn(async () => {
      throw txError('40001');
    });
    await expect(
      tenantContextStorage.run({ companyId: 'company-1', executor: fakeTx() as any }, () =>
        withTenantTransaction('company-1', work)
      )
    ).rejects.toMatchObject({ code: '40001' });
    expect(work).toHaveBeenCalledTimes(1);
    expect(withTransaction).not.toHaveBeenCalled();
  });
});
