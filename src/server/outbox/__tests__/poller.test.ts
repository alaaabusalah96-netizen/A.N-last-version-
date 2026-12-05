import { describe, it, expect, vi } from 'vitest';
import { OutboxPoller } from '../poller.js';
import { OutboxWorker } from '../worker.js';

// The poller exists because outbox_events is a FORCE RLS tenant table: one claim query cannot see every
// company's rows without a BYPASSRLS role, and giving the app such a role would weaken tenant isolation for
// every table that credential reaches. So it claims per company inside that company's tenant transaction,
// and the bookkeeping UPDATE runs under the same tenant context (otherwise it updates nothing and the event
// is re-claimed forever).

function event(id: string, companyId: string, eventType = 'test.event') {
  return { id, companyId, eventType, aggregateId: null, payload: {}, attempts: 1 };
}

function build(opts: { companies?: string[]; claim?: (companyId: string) => any[]; retentionDays?: number } = {}) {
  const companies = opts.companies ?? ['c1', 'c2'];
  const claimCalls: string[] = [];
  const repo: any = {
    claimBatch: vi.fn(async (_tx: any, _limit: number, _lease: number) => []),
    markProcessed: vi.fn(async () => {}),
    markFailed: vi.fn(async () => {}),
  };
  const catalog: any = {
    query: vi.fn(async (sql: string) => {
      if (/FROM companies/.test(sql)) return { rows: companies.map((id) => ({ id })) };
      if (/DELETE FROM outbox_events/.test(sql)) return { rows: [{ deleted: '3' }] };
      throw new Error('unexpected catalog SQL: ' + sql);
    }),
  };
  const tenantCalls: string[] = [];
  const runWithTenant: any = async (companyId: string, fn: (tx: any) => Promise<any>) => {
    tenantCalls.push(companyId);
    if (/claim/.test(String(repo.claimBatch.getMockImplementation()))) { /* noop */ }
    return fn({ tenant: companyId });
  };
  const worker: any = { processClaimed: vi.fn(async (evs: any[]) => evs.length) };
  const poller = new OutboxPoller(repo, worker, async () => catalog, runWithTenant, {
    retentionDays: opts.retentionDays ?? 14,
    retentionEveryMs: 0,
    batchSize: 5,
  });
  return { poller, repo, worker, catalog, tenantCalls, claimCalls };
}

describe('outbox poller', () => {
  it('claims per company inside that company tenant context, never across companies', async () => {
    const { poller, repo, tenantCalls } = build({ companies: ['c1', 'c2', 'c3'] });
    await poller.pollOnce();
    expect(repo.claimBatch).toHaveBeenCalledTimes(3);
    expect(tenantCalls).toEqual(['c1', 'c2', 'c3']);
    // the claim receives the tenant-scoped executor, never the catalog one
    expect(repo.claimBatch.mock.calls[0][0]).toEqual({ tenant: 'c1' });
  });

  it('dispatches the claimed events and counts what was processed', async () => {
    const { poller, repo, worker } = build({ companies: ['c1'] });
    repo.claimBatch.mockImplementation(async () => [event('e1', 'c1'), event('e2', 'c1')]);
    worker.processClaimed.mockImplementation(async (evs: any[]) => evs.length);
    const n = await poller.pollOnce();
    expect(n).toBe(2);
    expect(worker.processClaimed).toHaveBeenCalledWith([expect.objectContaining({ id: 'e1' }), expect.objectContaining({ id: 'e2' })]);
  });

  it('a claim failure in one company does not stop the other companies', async () => {
    const { poller, repo, worker } = build({ companies: ['c1', 'c2'] });
    repo.claimBatch.mockImplementation(async (tx: any) => {
      if (tx.tenant === 'c1') throw new Error('pool timeout');
      return [event('e2', 'c2')];
    });
    const n = await poller.pollOnce();
    expect(n).toBe(1);
    expect(worker.processClaimed).toHaveBeenCalledTimes(1);
  });

  it('a dispatch failure does not stop the poll', async () => {
    const { poller, repo, worker } = build({ companies: ['c1', 'c2'] });
    repo.claimBatch.mockImplementation(async (tx: any) => [event('e-' + tx.tenant, tx.tenant)]);
    worker.processClaimed.mockImplementationOnce(async () => { throw new Error('boom'); }).mockImplementationOnce(async () => 1);
    const n = await poller.pollOnce();
    expect(n).toBe(1);
  });

  it('retention deletes only finished events, never pending ones', async () => {
    const { poller, catalog } = build({ companies: [] });
    await poller.pollOnce();
    const sql = catalog.query.mock.calls.map((c: any[]) => String(c[0])).join('\n');
    expect(sql).toContain("status IN ('processed', 'dead')");
    expect(sql).not.toContain("status = 'pending'");
    expect(sql).toContain('processed_at IS NOT NULL');
  });

  it('retention can be switched off', async () => {
    const { poller, catalog } = build({ companies: [], retentionDays: 0 });
    await poller.pollOnce();
    const sql = catalog.query.mock.calls.map((c: any[]) => String(c[0])).join('\n');
    expect(sql).not.toContain('DELETE FROM outbox_events');
  });
});

describe('outbox worker bookkeeping under tenant context', () => {
  it('marks processed inside the event company tenant transaction', async () => {
    const repo: any = {
      claimBatch: vi.fn(),
      markProcessed: vi.fn(async () => {}),
      markFailed: vi.fn(async () => {}),
    };
    const tenantCalls: string[] = [];
    const runWithTenant: any = async (companyId: string, fn: (tx: any) => Promise<any>) => {
      tenantCalls.push(companyId);
      return fn({ tenant: companyId });
    };
    const w = new OutboxWorker(repo, {} as any, runWithTenant);
    w.register('test.event', async () => {});
    const n = await w.processClaimed([event('e1', 'c1')] as any);
    expect(n).toBe(1);
    expect(tenantCalls).toEqual(['c1']);
    expect(repo.markProcessed).toHaveBeenCalledWith({ tenant: 'c1' }, 'e1');
  });

  it('an unregistered event type is a failure with a clear message, not a silent success', async () => {
    const repo: any = { markProcessed: vi.fn(), markFailed: vi.fn(async () => {}) };
    const w = new OutboxWorker(repo, {} as any, async (_c: string, fn: (tx: any) => Promise<any>) => fn({}));
    const n = await w.processClaimed([event('e1', 'c1', 'nobody.listens')] as any);
    expect(n).toBe(0);
    expect(repo.markFailed).toHaveBeenCalledWith({}, 'e1', 'no handler registered for nobody.listens', 8);
  });

  it('a failure while recording the failure does not throw out of the batch', async () => {
    const repo: any = {
      markProcessed: vi.fn(),
      markFailed: vi.fn(async () => { throw new Error('db down'); }),
    };
    const w = new OutboxWorker(repo, {} as any, async (_c: string, fn: (tx: any) => Promise<any>) => fn({}));
    w.register('test.event', async () => { throw new Error('handler failed'); });
    const n = await w.processClaimed([event('e1', 'c1')] as any);
    expect(n).toBe(0);
  });
});
