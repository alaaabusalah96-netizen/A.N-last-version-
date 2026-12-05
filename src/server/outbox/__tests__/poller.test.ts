import { describe, it, expect, vi } from 'vitest';
import { OutboxPoller } from '../poller.js';

/**
 * AN-OUTBOX-POLL-SCOPE-1
 *
 * Two defects this covers:
 *  - the retention DELETE ran on a connection with no tenant context, so on a FORCE RLS table it matched zero
 *    rows and still reported success: the table never shrank and nothing said so.
 *
 * Scope note: the poll walks every company, one claim transaction each. That is accepted only because the
 * poller ships OFF (OUTBOX_WORKER_ENABLED is false by default) and has no consumer yet. Narrowing the poll to
 * companies that have work needs either a cross-tenant read of a FORCE RLS table or a SECURITY DEFINER helper
 * owned by a BYPASSRLS role, and the deployment role is neither superuser nor bypassrls. It is tracked as its
 * own item ("تفعيل الـoutbox"), to be solved together with the first real consumer.
 */
function catalog(rows: any[]) {
  return {
    query: vi.fn(async (sql: string) => {
      if (/FROM companies/.test(sql)) return { rows: rows.map((r) => ({ id: r })) };
      return { rows: [] };
    }),
  } as any;
}

const noopWorker = { processClaimed: vi.fn(async () => 0) } as any;

describe('outbox poller scope', () => {
  it('claims per company from the company list, inside that company transaction', async () => {
    const ex = catalog(['c1', 'c2']);
    const repo = { claimBatch: vi.fn(async () => []) } as any;
    const tenants: string[] = [];
    const runWithTenant = vi.fn(async (company: string, fn: any) => {
      tenants.push(company);
      return fn({ query: async () => ({ rows: [] }) });
    });
    const poller = new OutboxPoller(repo, noopWorker, async () => ex, runWithTenant as any, { retentionDays: 0 });

    await poller.pollOnce();

    expect(repo.claimBatch).toHaveBeenCalledTimes(2);
    expect(tenants).toEqual(['c1', 'c2']);
  });

  it('depends on no SECURITY DEFINER helper', async () => {
    const ex = catalog(['c1']);
    const repo = { claimBatch: vi.fn(async () => []) } as any;
    const runWithTenant = vi.fn(async (_c: string, fn: any) => fn({ query: async () => ({ rows: [] }) }));
    const poller = new OutboxPoller(repo, noopWorker, async () => ex, runWithTenant as any, { retentionDays: 0 });

    await poller.pollOnce();

    const sqls = ex.query.mock.calls.map((c: any[]) => String(c[0]));
    expect(sqls.length).toBeGreaterThan(0);
    expect(sqls.some((s: string) => /outbox_(pending|finished)_company_ids|SECURITY DEFINER/.test(s))).toBe(false);
  });

  it('runs the retention delete inside each company tenant transaction', async () => {
    const ex = catalog(['c1', 'c2']);
    const repo = { claimBatch: vi.fn(async () => []) } as any;
    const deletes: Array<{ company: string; sql: string }> = [];
    const runWithTenant = vi.fn(async (company: string, fn: any) =>
      fn({
        query: async (sql: string) => {
          if (/DELETE FROM outbox_events/.test(sql)) deletes.push({ company, sql });
          return { rows: [{ deleted: '3' }] };
        },
      })
    );
    const poller = new OutboxPoller(repo, noopWorker, async () => ex, runWithTenant as any, {
      retentionDays: 14,
      retentionEveryMs: 0,
    });

    await poller.pollOnce();

    expect(deletes).toHaveLength(2);
    expect(deletes.map((d) => d.company)).toEqual(['c1', 'c2']);
    expect(
      ex.query.mock.calls.map((c: any[]) => String(c[0])).some((s: string) => /DELETE FROM outbox_events/.test(s))
    ).toBe(false);
  });

  it('deletes only finished events, and never touches the tenant id it is not in', async () => {
    const ex = catalog(['c1']);
    const repo = { claimBatch: vi.fn(async () => []) } as any;
    const seen: string[] = [];
    const runWithTenant = vi.fn(async (_c: string, fn: any) =>
      fn({
        query: async (sql: string) => {
          seen.push(String(sql));
          return { rows: [{ deleted: '0' }] };
        },
      })
    );
    const poller = new OutboxPoller(repo, noopWorker, async () => ex, runWithTenant as any, {
      retentionDays: 14,
      retentionEveryMs: 0,
    });

    await poller.pollOnce();

    const del = seen.find((s) => /DELETE FROM outbox_events/.test(s)) || '';
    expect(del).toMatch(/status IN \('processed', 'dead'\)/);
    expect(del).toMatch(/processed_at IS NOT NULL/);
    // tenant isolation is the RLS policy's job; the delete must not try to widen it itself
    expect(del).not.toMatch(/company_id\s*=/);
  });

  it('does not sweep on every poll', async () => {
    const ex = catalog(['c1']);
    const repo = { claimBatch: vi.fn(async () => []) } as any;
    const runWithTenant = vi.fn(async (_c: string, fn: any) =>
      fn({ query: async () => ({ rows: [{ deleted: '0' }] }) })
    );
    const poller = new OutboxPoller(repo, noopWorker, async () => ex, runWithTenant as any, {
      retentionDays: 14,
      retentionEveryMs: 3600_000,
    });

    await poller.pollOnce();
    const first = runWithTenant.mock.calls.length;
    await poller.pollOnce();
    // second poll claims again but must not open extra sweep transactions
    expect(runWithTenant.mock.calls.length).toBe(first + 1);
  });

  it('keeps sweeping when one company fails', async () => {
    const ex = catalog(['c1', 'c2']);
    const repo = { claimBatch: vi.fn(async () => []) } as any;
    const swept: string[] = [];
    const runWithTenant = vi.fn(async (company: string, fn: any) =>
      fn({
        query: async (sql: string) => {
          if (/DELETE FROM outbox_events/.test(sql)) {
            swept.push(company);
            if (company === 'c1') throw new Error('lock timeout');
          }
          return { rows: [{ deleted: '1' }] };
        },
      })
    );
    const poller = new OutboxPoller(repo, noopWorker, async () => ex, runWithTenant as any, {
      retentionDays: 14,
      retentionEveryMs: 0,
    });

    await expect(poller.pollOnce()).resolves.toBe(0);
    expect(swept).toEqual(['c1', 'c2']);
  });
});
