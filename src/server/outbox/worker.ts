import type { DbExecutor } from '../db/types.js';
import { OutboxRepository } from './outboxRepository.js';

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
    private readonly executorForCompany: (companyId: string) => Promise<DbExecutor>,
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
    let processed = 0;
    for (const event of claimed) {
      const executor = await this.executorForCompany(event.companyId);
      try {
        const handler = this.handlers.get(event.eventType);
        if (!handler) throw new Error(`no handler registered for ${event.eventType}`);
        await handler(event);
        await this.repo.markProcessed(executor, event.id);
        processed += 1;
      } catch (err: any) {
        await this.repo.markFailed(executor, event.id, String(err?.message ?? err), this.options.maxAttempts ?? 8);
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
