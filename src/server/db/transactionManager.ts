import { getExecutorForCompany } from './index.js';
import { DbExecutor } from './types.js';
import { tenantContextStorage } from './tenantContext.js';
import { ValidationError } from '../http/errors.js';

/**
 * SQLSTATEs Postgres raises when a statement lost a race and the client is expected to try again:
 * serialization_failure and deadlock_detected. Everything in the transaction was rolled back, so re-running
 * the callback is safe; without this a deadlock surfaced to the user as a 500.
 */
const RETRYABLE_TRANSACTION_CODES = new Set(['40001', '40P01']);

export function isRetryableTransactionError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return typeof code === 'string' && RETRYABLE_TRANSACTION_CODES.has(code);
}

export type TenantTransactionOptions = {
  /** extra attempts after a serialization failure or deadlock. Default 1 (one retry). */
  retries?: number;
};

/**
 * Executes a function within a database transaction scoped to a specific tenant companyId.
 * Sets app.current_tenant_id locally via set_config(..., true).
 * Fails closed if companyId is blank or whitespace.
 *
 * Keep the callback to database work. Anything that leaves the process (an HTTP call, a notification, a payment)
 * must not run inside this transaction: it cannot be rolled back, it holds the connection for as long as the
 * remote end takes, and a retry after a deadlock would repeat it. Post-commit work belongs in the outbox
 * (src/server/outbox), which runs it after the commit, exactly once per event.
 */
export async function withTenantTransaction<T>(
  companyId: string,
  fn: (ex: DbExecutor) => Promise<T>,
  options: TenantTransactionOptions = {}
): Promise<T> {
  if (companyId !== undefined && companyId !== null && typeof companyId !== 'string') {
    // an array or object from the request body or query: a client mistake, not a server failure
    throw new ValidationError('Invalid or missing company ID format');
  }
  if (!companyId || !companyId.trim()) {
    throw new Error('TENANT_CONTEXT_REQUIRED: companyId must be provided for tenant transactions');
  }

  const normalizedCompanyId = companyId.trim();

  // If already inside an active tenant transaction for this company, reuse the existing executor
  const currentCtx = tenantContextStorage.getCurrent();
  if (currentCtx?.executor && currentCtx.companyId === normalizedCompanyId) {
    return await fn(currentCtx.executor);
  }

  const executor = await getExecutorForCompany(normalizedCompanyId);
  const maxRetries = Math.max(0, options.retries ?? 1);

  // Only a transaction this function opened is retried: when the caller already has one open, the retry
  // decision belongs to the caller (its own earlier statements are part of that transaction).
  for (let attempt = 0; ; attempt++) {
    try {
      return await executor.withTransaction(async (tx) => {
        // Set transaction-local tenant context variable for RLS
        await tx.query("SELECT set_config('app.current_tenant_id', $1, true)", [normalizedCompanyId]);

        // Run within AsyncLocalStorage tenant context as well, retaining active transaction executor
        return await tenantContextStorage.run(
          { companyId: normalizedCompanyId, userId: currentCtx?.userId, executor: tx },
          async () => {
            return await fn(tx);
          }
        );
      });
    } catch (err) {
      if (attempt >= maxRetries || !isRetryableTransactionError(err)) throw err;
      // Back off a little before retrying: two transactions that collided and are re-run at the same instant
      // collide again. The window is small and jittered so concurrent retriers spread out instead of syncing.
      const delayMs = 10 + Math.floor(Math.random() * 16); // 10-25ms
      console.warn(
        `[db] retrying tenant transaction for company ${normalizedCompanyId} after ${(err as { code?: string }).code} in ${delayMs}ms`
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
