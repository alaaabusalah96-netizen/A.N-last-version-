import type { DbExecutor } from '../db/types.js';
import type { OutboxEvent, OutboxRepository } from './outboxRepository.js';
import type { OutboxWorker } from './worker.js';

export type TenantRunner = <T>(companyId: string, fn: (ex: DbExecutor) => Promise<T>) => Promise<T>;

/**
 * The retention sweep, as one statement. It carries no company predicate on purpose: outbox_events is FORCE RLS,
 * so the tenant transaction it runs inside is what limits it to that company's rows. Exported so the PG check runs
 * exactly this SQL rather than a copy of it.
 */
export const OUTBOX_RETENTION_DELETE_SQL = `WITH gone AS (
  DELETE FROM outbox_events
  WHERE status IN ('processed', 'dead')
    AND processed_at IS NOT NULL
    AND processed_at < now() - ($1 || ' days')::interval
  RETURNING 1
)
SELECT count(*)::text AS deleted FROM gone`;

export type OutboxPollerOptions = {
  /** claims per company per poll */
  batchSize?: number;
  /** how long a claim stays reserved for the worker that took it */
  leaseSeconds?: number;
  /** pause when no company had anything to do */
  idleSleepMs?: number;
  /** processed/dead events older than this are deleted; 0 disables the sweep */
  retentionDays?: number;
  /** how often the retention sweep runs */
  retentionEveryMs?: number;
};

/**
 * Drives the outbox from a web or worker process.
 *
 * Claiming under FORCE RLS: outbox_events is a tenant table, so a single claim query cannot see other
 * companies' rows unless the connection bypasses RLS. Rather than give the app a BYPASSRLS role (it would
 * defeat tenant isolation for every other table the same credential reaches), the poller lists the companies
 * and claims per company inside that company's tenant transaction. The claim commits before the handler runs,
 * so a crashed process leaves its rows leased, not lost: locked_until expires and another instance takes them.
 */
export class OutboxPoller {
  private readonly batchSize: number;
  private readonly leaseSeconds: number;
  private readonly idleSleepMs: number;
  private readonly retentionDays: number;
  private readonly retentionEveryMs: number;
  private lastRetentionAt = 0;

  constructor(
    private readonly repo: OutboxRepository,
    private readonly worker: OutboxWorker,
    /** executor with no tenant context, used only to list companies (companies is a global table) */
    private readonly catalogExecutor: () => Promise<DbExecutor | null>,
    private readonly runWithTenant: TenantRunner,
    options: OutboxPollerOptions = {}
  ) {
    this.batchSize = options.batchSize ?? 20;
    this.leaseSeconds = options.leaseSeconds ?? 120;
    this.idleSleepMs = options.idleSleepMs ?? 2000;
    this.retentionDays = options.retentionDays ?? 14;
    this.retentionEveryMs = options.retentionEveryMs ?? 3600_000;
  }

  /**
   * Company ids to poll. companies is a global catalog table, readable without a tenant context.
   *
   * This is O(companies) on purpose, and it is why the poller is off by default (OUTBOX_WORKER_ENABLED): the
   * worker has no consumer yet. A cross-tenant query of outbox_events cannot replace it — outbox_events is FORCE
   * RLS, and a SECURITY DEFINER helper needs a BYPASSRLS owner, which the deployment role is not. Narrowing the
   * poll to companies that actually have work is tracked separately, together with the first real consumer.
   */
  async listCompanyIds(): Promise<string[]> {
    const executor = await this.catalogExecutor();
    if (!executor) return [];
    const res = await executor.query<{ id: string }>(`SELECT id FROM companies ORDER BY created_at`);
    return (res.rows || []).map((r) => String(r.id));
  }

  /**
   * One poll across every company. Returns how many events were processed.
   * A failure in one company never stops the others: the loop records the error and continues.
   */
  async pollOnce(): Promise<number> {
    let processed = 0;
    const companyIds = await this.listCompanyIds();
    for (const companyId of companyIds) {
      let claimed: OutboxEvent[] = [];
      try {
        claimed = await this.runWithTenant(companyId, (tx) =>
          this.repo.claimBatch(tx, this.batchSize, this.leaseSeconds)
        );
      } catch (err) {
        console.error(`[outbox] claim failed for company ${companyId}:`, err instanceof Error ? err.message : err);
        continue;
      }
      if (claimed.length === 0) continue;
      try {
        processed += await this.worker.processClaimed(claimed);
      } catch (err) {
        console.error(`[outbox] dispatch failed for company ${companyId}:`, err instanceof Error ? err.message : err);
      }
    }
    await this.maybeSweep(companyIds);
    return processed;
  }

  /**
   * Retention: processed and dead events are deleted after retentionDays; pending events never are.
   *
   * The delete runs INSIDE each company's tenant transaction. It used to run once on the catalog executor,
   * which has no app.current_tenant_id: outbox_events is FORCE RLS, so the predicate matched no row, the
   * statement reported success and the table never shrank. A sweep that deletes nothing is worse than no sweep,
   * because it looks like it works.
   */
  private async maybeSweep(companyIds: string[]): Promise<void> {
    if (this.retentionDays <= 0) return;
    const now = Date.now();
    if (now - this.lastRetentionAt < this.retentionEveryMs) return;
    this.lastRetentionAt = now;
    let removed = 0;
    for (const companyId of companyIds) {
      try {
        removed += await this.runWithTenant(companyId, async (tx) => {
          const res = await tx.query<{ deleted: string }>(OUTBOX_RETENTION_DELETE_SQL, [
            String(this.retentionDays),
          ]);
          return Number(res.rows?.[0]?.deleted || 0);
        });
      } catch (err) {
        // a sweep that fails for one company (permissions, lock timeout) must never stop the others
        console.error(
          `[outbox] retention sweep failed for company ${companyId}:`,
          err instanceof Error ? err.message : err
        );
      }
    }
    if (removed > 0) console.log(`[outbox] retention removed ${removed} finished events`);
  }

  /** Long-running loop; stops on the signal. */
  async run(signal?: AbortSignal): Promise<void> {
    while (!signal?.aborted) {
      let processed = 0;
      try {
        processed = await this.pollOnce();
      } catch (err) {
        console.error('[outbox] poll failed:', err instanceof Error ? err.message : err);
      }
      if (processed === 0) await new Promise((r) => setTimeout(r, this.idleSleepMs));
    }
  }
}
