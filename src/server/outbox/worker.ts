import type { DbExecutor } from '../db/types.js';
import { OutboxRepository, type OutboxEvent } from './outboxRepository.js';

export type OutboxHandler = (event: {
  id: string;
  companyId: string;
  eventType: string;
  aggregateId: string | null;
  payload: Record<string, unknown>;
}) => Promise<void>;

export type OutboxWorkerOptions = {
  batchSize?: number;
  leaseSeconds?: number;
  maxAttempts?: number;
  idleSleepMs?: number;
};

/**
 * Outbox worker: claims pending events with FOR UPDATE SKIP LOCKED on its own
 * connection, dispatches each to its registered handler outside any document
 * transaction, and marks it processed or failed (exponential backoff, then
 * dead-letter). Handlers must be idempotent: a lease can expire and the same
 * event can be claimed again by another instance.
 */
export class OutboxWorker {
  private handlers = new Map<string, OutboxHandler>();

  constructor(
    private readonly repo: OutboxRepository,
    private readonly claimExecutor: DbExecutor,
    /** runs the bookkeeping UPDATE under the event's tenant context: outbox_events is a FORCE RLS table,
     *  so marking a row processed on a connection without app.current_tenant_id silently updates nothing
     *  and the event would be claimed again forever. */
    private readonly runWithTenant: <T>(companyId: string, fn: (tx: DbExecutor) => Promise<T>) => Promise<T>,
    private readonly options: OutboxWorkerOptions = {}
  ) {}

  register(eventType: string, handler: OutboxHandler): void {
    this.handlers.set(eventType, handler);
  }

  async runOnce(): Promise<number> {
    const claimed = await this.repo.claimBatch(
      this.claimExecutor,
      this.options.batchSize ?? 20,
      this.options.leaseSeconds ?? 120
    );
    return await this.processClaimed(claimed);
  }

  /**
   * Dispatch events another caller has already claimed (the poller claims per company inside a tenant
   * transaction, then hands them here). Each event is isolated: one failing handler never stops the batch.
   */
  async processClaimed(claimed: OutboxEvent[]): Promise<number> {
    let processed = 0;
    for (const event of claimed) {
      try {
        const handler = this.handlers.get(event.eventType);
        if (!handler) throw new Error(`no handler registered for ${event.eventType}`);
        await handler(event);
        await this.runWithTenant(event.companyId, (tx) => this.repo.markProcessed(tx, event.id));
        processed += 1;
      } catch (err: any) {
        try {
          await this.runWithTenant(event.companyId, (tx) =>
            this.repo.markFailed(tx, event.id, String(err?.message ?? err), this.options.maxAttempts ?? 8)
          );
        } catch (markErr) {
          // the row stays leased until locked_until expires and another instance retries it
          console.error(`[outbox] could not record the failure of event ${event.id}:`, markErr instanceof Error ? markErr.message : markErr);
        }
      }
    }
    return processed;
  }

  /** Long-running loop for the Cloud Run worker service; stops on the signal. */
  async run(signal?: AbortSignal): Promise<void> {
    const idle = this.options.idleSleepMs ?? 2000;
    while (!signal?.aborted) {
      const n = await this.runOnce();
      if (n === 0) await new Promise((r) => setTimeout(r, idle));
    }
  }
}
