import { describe, it, expect, vi } from 'vitest';
import { OutboxRepository } from '../outboxRepository.js';
import { OutboxWorker } from '../worker.js';

describe('outbox', () => {
  it('enqueue inserts inside the caller transaction', async () => {
    const calls: any[] = [];
    const ex = { query: vi.fn(async (t: string, p?: any[]) => { calls.push([t, p]); return { rows: [{ id: 'e1' }] }; }) } as any;
    const id = await new OutboxRepository().enqueue(ex, 'c1', 'eta.submit', 'agg1', { a: 1 });
    expect(id).toBe('e1');
    expect(calls[0][0]).toContain('INSERT INTO outbox_events');
    expect(calls[0][1]).toEqual(['c1', 'eta.submit', 'agg1', JSON.stringify({ a: 1 })]);
  });

  it('claimBatch uses FOR UPDATE SKIP LOCKED with a lease', async () => {
    const calls: any[] = [];
    const ex = { query: vi.fn(async (t: string, p?: any[]) => { calls.push([t, p]); return { rows: [{ id: 'e1', company_id: 'c1', event_type: 'eta.submit', aggregate_id: 'a1', payload: {}, attempts: 1 }] }; }) } as any;
    const rows = await new OutboxRepository().claimBatch(ex, 10, 120);
    expect(calls[0][0]).toContain('FOR UPDATE SKIP LOCKED');
    expect(calls[0][0]).toContain('locked_until');
    expect(rows).toHaveLength(1);
    expect(rows[0].companyId).toBe('c1');
  });

  it('markFailed dead-letters at maxAttempts and backs off otherwise', async () => {
    const calls: any[] = [];
    const ex = { query: vi.fn(async (t: string, p?: any[]) => { calls.push([t, p]); return { rows: [] }; }) } as any;
    await new OutboxRepository().markFailed(ex, 'e1', 'boom', 8);
    expect(calls[0][0]).toContain("THEN 'dead' ELSE 'pending'");
    expect(calls[0][1][1]).toBe(8);
  });

  it('worker marks processed on handler success and failed on error', async () => {
    const repo = {
      claimBatch: vi.fn(async () => [
        { id: 'e1', companyId: 'c1', eventType: 'ok', aggregateId: null, payload: {}, attempts: 1 },
        { id: 'e2', companyId: 'c1', eventType: 'bad', aggregateId: null, payload: {}, attempts: 1 },
      ]),
      markProcessed: vi.fn(async () => {}),
      markFailed: vi.fn(async () => {}),
    } as any;
    const w = new OutboxWorker(repo, {} as any, async (_c: string, fn: (tx: any) => Promise<any>) => fn({}));
    w.register('ok', async () => {});
    w.register('bad', async () => { throw new Error('x'); });
    const n = await w.runOnce();
    expect(n).toBe(1);
    expect(repo.markProcessed).toHaveBeenCalledWith(expect.anything(), 'e1');
    expect(repo.markFailed).toHaveBeenCalledWith(expect.anything(), 'e2', 'x', 8);
  });
});
