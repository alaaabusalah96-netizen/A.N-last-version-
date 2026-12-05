import type { DbExecutor } from '../db/types.js';

export type OutboxEvent = {
  id: string;
  companyId: string;
  eventType: string;
  aggregateId: string | null;
  payload: Record<string, unknown>;
  attempts: number;
};

/**
 * Transactional outbox. enqueue() runs inside the caller's tenant transaction,
 * so the event exists if and only if the document change committed.
 * claimBatch() is safe to run from many worker instances: FOR UPDATE SKIP LOCKED
 * hands each row to exactly one worker, and the lease (locked_until) makes a
 * crashed worker's rows available again after the lease expires.
 */
export class OutboxRepository {
  async enqueue(
    executor: DbExecutor,
    companyId: string,
    eventType: string,
    aggregateId: string | null,
    payload: Record<string, unknown> = {}
  ): Promise<string> {
    const res = await executor.query<{ id: string }>(
      `INSERT INTO outbox_events (company_id, event_type, aggregate_id, payload)
       VALUES ($1, $2, $3, $4::jsonb)
       RETURNING id`,
      [companyId, eventType, aggregateId, JSON.stringify(payload)]
    );
    return res.rows[0].id;
  }

  async claimBatch(executor: DbExecutor, limit: number, leaseSeconds = 120): Promise<OutboxEvent[]> {
    const res = await executor.query<any>(
      `WITH claimed AS (
         SELECT id FROM outbox_events
         WHERE status = 'pending' AND available_at <= now()
           AND (locked_until IS NULL OR locked_until < now())
         ORDER BY available_at
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE outbox_events e
       SET locked_until = now() + ($2 || ' seconds')::interval, attempts = e.attempts + 1
       FROM claimed c
       WHERE e.id = c.id
       RETURNING e.id, e.company_id, e.event_type, e.aggregate_id, e.payload, e.attempts`,
      [limit, String(leaseSeconds)]
    );
    return res.rows.map((r: any) => ({
      id: r.id,
      companyId: r.company_id,
      eventType: r.event_type,
      aggregateId: r.aggregate_id,
      payload: r.payload,
      attempts: r.attempts,
    }));
  }

  async markProcessed(executor: DbExecutor, id: string): Promise<void> {
    await executor.query(
      `UPDATE outbox_events SET status = 'processed', processed_at = now(), locked_until = NULL WHERE id = $1`,
      [id]
    );
  }

  /** Exponential backoff; after maxAttempts the event is dead-lettered for inspection. */
  async markFailed(executor: DbExecutor, id: string, error: string, maxAttempts = 8): Promise<void> {
    await executor.query(
      `UPDATE outbox_events
       SET status = CASE WHEN attempts >= $2 THEN 'dead' ELSE 'pending' END,
           last_error = $3,
           locked_until = NULL,
           available_at = now() + (power(2, LEAST(attempts, 8))::text || ' seconds')::interval
       WHERE id = $1`,
      [id, maxAttempts, error.slice(0, 2000)]
    );
  }
}
