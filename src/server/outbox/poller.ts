import type { DbExecutor } from '../db/types.js';
import type { OutboxEvent, OutboxRepository } from './outboxRepository.js';
import type { OutboxWorker } from './worker.js';

export type TenantRunner = <T>(companyId: string, fn: (ex: DbExecutor) => Promise<T>) => Promise<T>;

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

  /** Company ids to poll. companies is a global catalog table, readable without a tenant context. */
  async listCompanyIds(): Promise<string[]> {
    const executor = await this.catalogExecutor();
    if (!executor) return [];
    const res = await executor.query<{ id: string }>(
      `SELECT id FROM companies ORDER BY created_at`
    );
    return (res.rows || []).map((r) => String(r.id));
  }

  /**
   * One poll across every company. Returns how many events were processed.
   * A failure in one company never stops the others: the loop records the error and continues.
   */
  async pollOnce(): Promise<number> {
    let processed = 0;
    for (const companyId of await this.listCompanyIds()) {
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
    await this.maybeSweep();
    return processed;
  }

  /** Retention: processed and dead events are deleted after retentionDays; pending events never are. */
  private async maybeSweep(): Promise<void> {
    if (this.retentionDays <= 0) return;
    const now = Date.now();
    if (now - this.lastRetentionAt < this.retentionEveryMs) return;
    this.lastRetentionAt = now;
    try {
      const executor = await this.catalogExecutor();
      if (!executor) return;
      const res = await executor.query<{ deleted: string }>(
        `WITH gone AS (
           DELETE FROM outbox_events
           WHERE status IN ('processed', 'dead')
             AND processed_at IS NOT NULL
             AND processed_at < now() - ($1 || ' days')::interval
           RETURNING 1
         )
         SELECT count(*)::text AS deleted FROM gone`,
        [String(this.retentionDays)]
      );
      const n = Number(res.rows?.[0]?.deleted || 0);
      if (n > 0) console.log(`[outbox] retention removed ${n} finished events`);
    } catch (err) {
      // a sweep that fails (permissions, lock timeout) must never stop event processing
      console.error('[outbox] retention sweep failed:', err instanceof Error ? err.message : err);
    }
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
