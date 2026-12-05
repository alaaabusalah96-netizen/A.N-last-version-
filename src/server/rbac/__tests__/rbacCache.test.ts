import { describe, it, expect, vi } from 'vitest';
import { RbacService } from '../rbacService.js';

// Permission cache: keyed by company, user AND role, so a user who is moved to another role (or another instance
// that missed the invalidate call) never gets the old role's permissions from the cache.
function build() {
  const calls: string[] = [];
  const perms: Record<string, string[]> = { 'role-a': ['ACCOUNTING_ACCOUNTS_READ'], 'role-b': ['ACCOUNTING_ACCOUNTS_READ', 'ACCOUNTING_ACCOUNTS_CREATE'] };
  const roleRepo: any = {
    findById: async (_c: string, roleId: string) => ({ id: roleId, isActive: true }),
    listPermissions: async (roleId: string) => { calls.push(roleId); return perms[roleId] || []; },
  };
  const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => fn({});
  const svc = new RbacService({} as any, roleRepo, run);
  const m = (companyId: string, roleId: string): any => ({ companyId, roleId, role: 'viewer', isActive: true });
  return { svc, calls, m };
}

describe('RbacService permission cache', () => {
  it('serves a repeat lookup from the cache (one database read)', async () => {
    const { svc, calls, m } = build();
    await svc.resolveMembershipPermissions('u1', m('c1', 'role-a'));
    await svc.resolveMembershipPermissions('u1', m('c1', 'role-a'));
    expect(calls).toEqual(['role-a']);
  });

  it('a user moved to another role gets the new role permissions without waiting for the TTL', async () => {
    const { svc, m } = build();
    const before = await svc.resolveMembershipPermissions('u1', m('c1', 'role-a'));
    const after = await svc.resolveMembershipPermissions('u1', m('c1', 'role-b'));
    expect(before).toEqual(['ACCOUNTING_ACCOUNTS_READ']);
    expect(after).toContain('ACCOUNTING_ACCOUNTS_CREATE');
  });

  it('the same user in two companies never shares a cache entry', async () => {
    const { svc, calls, m } = build();
    await svc.resolveMembershipPermissions('u1', m('c1', 'role-a'));
    await svc.resolveMembershipPermissions('u1', m('c2', 'role-a'));
    expect(calls).toEqual(['role-a', 'role-a']);
  });

  it('invalidate(company, user) drops every cached role of that user in that company only', async () => {
    const { svc, calls, m } = build();
    await svc.resolveMembershipPermissions('u1', m('c1', 'role-a'));
    await svc.resolveMembershipPermissions('u1', m('c1', 'role-b'));
    await svc.resolveMembershipPermissions('u1', m('c2', 'role-a'));
    svc.invalidate('c1', 'u1');
    calls.length = 0;
    await svc.resolveMembershipPermissions('u1', m('c1', 'role-a'));
    await svc.resolveMembershipPermissions('u1', m('c1', 'role-b'));
    await svc.resolveMembershipPermissions('u1', m('c2', 'role-a'));
    expect(calls).toEqual(['role-a', 'role-b']);
  });
});

describe('RbacService cache hands out copies', () => {
  it('a caller that mutates the returned array cannot reorder or empty the cached permission set', async () => {
    const roleRepo: any = {
      findById: async () => ({ id: 'role-a', isActive: true }),
      listPermissions: async () => ['A', 'B'],
    };
    const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => fn({});
    const svc = new RbacService({} as any, roleRepo, run);
    const m: any = { companyId: 'c1', roleId: 'role-a', role: 'viewer', isActive: true };
    const first = await svc.resolveMembershipPermissions('u1', m);
    first.length = 0;
    const second = await svc.resolveMembershipPermissions('u1', m);
    expect(second).toEqual(['A', 'B']);
  });
});

// Membership is cached with the permissions, so a repeated company-scoped check costs zero database round trips.
// The cache must still respect invalidation and must never answer from inside a caller's open transaction.
function buildCompanyAccess() {
  const stats = { runs: 0, memberships: 0, listByUser: 0 };
  const roleRepo: any = {
    findById: async (_c: string, roleId: string) => ({
      id: roleId,
      isActive: true,
      permissions: roleId === 'role-a' ? ['ACCOUNTING_ACCOUNTS_READ'] : ['ACCOUNTING_ACCOUNTS_CREATE'],
    }),
    listPermissions: async () => {
      throw new Error('listPermissions must not be called when findById already returned the permission set');
    },
  };
  const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => {
    stats.runs += 1;
    return fn({});
  };
  const membershipStore: any = {
    getMembership: async (_u: string, companyId: string) => {
      stats.memberships += 1;
      if (companyId === 'c-none') return null;
      return { companyId, userId: 'u1', roleId: companyId === 'c2' ? 'role-b' : 'role-a', role: 'viewer', isActive: true };
    },
    listByUser: async () => {
      stats.listByUser += 1;
      return [
        { companyId: 'c1', userId: 'u1', roleId: 'role-a', role: 'viewer', isActive: true },
        { companyId: 'c2', userId: 'u1', roleId: 'role-b', role: 'viewer', isActive: true },
      ];
    },
  };
  const svc = new RbacService(membershipStore, roleRepo, run);
  const user: any = { id: 'u1', role: 'accountant' };
  return { svc, stats, user };
}

describe('RbacService membership-aware access cache', () => {
  it('a repeated company-scoped permission check opens no transaction at all', async () => {
    const { svc, stats, user } = buildCompanyAccess();
    expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1')).toBe(true);
    expect(stats.runs).toBe(1);
    expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1')).toBe(true);
    expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_CREATE' as any, 'c1')).toBe(false);
    expect(stats.runs).toBe(1);
    expect(stats.memberships).toBe(1);
  });

  it('a user with no membership in the company is cached as a negative answer', async () => {
    const { svc, stats, user } = buildCompanyAccess();
    expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c-none')).toBe(false);
    expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c-none')).toBe(false);
    expect(stats.runs).toBe(1);
  });

  it('invalidate(company, user) forces the next check to re-read the membership', async () => {
    const { svc, stats, user } = buildCompanyAccess();
    await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1');
    svc.invalidate('c1', 'u1');
    await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1');
    expect(stats.runs).toBe(2);
  });

  it('a check made inside the caller transaction is never served from the cache', async () => {
    const { svc, stats, user } = buildCompanyAccess();
    const { tenantContextStorage } = await import('../../db/tenantContext.js');
    await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1');
    expect(stats.runs).toBe(1);
    const fakeTx: any = { query: async () => ({ rows: [] }) };
    await tenantContextStorage.run({ companyId: 'c1', executor: fakeTx } as any, async () => {
      // c2 is not cached: it must be read, and inside an open transaction the read reuses the caller executor
      expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_CREATE' as any, 'c2')).toBe(true);
    });
    expect(stats.runs).toBe(2);
  });
});

describe('RbacService effective access (GET /api/auth/me)', () => {
  it('reads every company once, concurrently, and serves a repeat call from the cache', async () => {
    const { svc, stats, user } = buildCompanyAccess();
    const first = await svc.resolveEffectiveAccessForUser(user);
    expect(first.degraded).toBe(false);
    expect(first.permissions.sort()).toEqual(['ACCOUNTING_ACCOUNTS_CREATE', 'ACCOUNTING_ACCOUNTS_READ']);
    expect(first.memberships.map((m) => m.companyId)).toEqual(['c1', 'c2']);
    expect(stats.runs).toBe(2);
    expect(stats.listByUser).toBe(1);

    const second = await svc.resolveEffectiveAccessForUser(user);
    expect(second.permissions.sort()).toEqual(['ACCOUNTING_ACCOUNTS_CREATE', 'ACCOUNTING_ACCOUNTS_READ']);
    expect(stats.runs).toBe(2);
    expect(stats.listByUser).toBe(1);
  });

  it('hands out copies so a caller cannot mutate the cached answer', async () => {
    const { svc, user } = buildCompanyAccess();
    const first = await svc.resolveEffectiveAccessForUser(user);
    first.permissions.length = 0;
    first.memberships.length = 0;
    const second = await svc.resolveEffectiveAccessForUser(user);
    expect(second.permissions.length).toBe(2);
    expect(second.memberships.length).toBe(2);
  });

  it('a platform admin keeps the full static permission set without any read', async () => {
    const { svc, stats } = buildCompanyAccess();
    const access = await svc.resolveEffectiveAccessForUser({ id: 'admin', role: 'platform_admin' } as any);
    expect(access.permissions.length).toBeGreaterThan(10);
    expect(access.memberships).toEqual([]);
    expect(stats.listByUser).toBe(0);
  });
});

// Hardening after review: bounded concurrency, bounded cache size, short-lived negative answers, and a cache that
// is only ever keyed by the company the platform resolved for the request.
describe('RbacService access cache hardening', () => {
  function harness(options: { companies: string[]; delayMs?: number }) {
    const stats = { runs: 0, active: 0, maxActive: 0, memberships: 0 };
    const roleRepo: any = {
      findById: async (_c: string, roleId: string) => ({ id: roleId, isActive: true, permissions: ['ACCOUNTING_ACCOUNTS_READ'] }),
      listPermissions: async () => ['ACCOUNTING_ACCOUNTS_READ'],
    };
    const run: any = async (companyId: string, fn: (tx: any) => Promise<any>) => {
      stats.runs += 1;
      stats.active += 1;
      stats.maxActive = Math.max(stats.maxActive, stats.active);
      try {
        if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
        return await fn({ id: `tx-${companyId}` });
      } finally {
        stats.active -= 1;
      }
    };
    const membershipStore: any = {
      getMembership: async (_u: string, companyId: string) => {
        stats.memberships += 1;
        if (companyId === 'c-none') return null;
        return { companyId, userId: 'u1', roleId: 'role-a', role: 'viewer', isActive: true };
      },
      listByUser: async () =>
        options.companies.map((companyId) => ({ companyId, userId: 'u1', roleId: 'role-a', role: 'viewer', isActive: true })),
    };
    const svc = new RbacService(membershipStore, roleRepo, run);
    const user: any = { id: 'u1', role: 'accountant' };
    return { svc, stats, user };
  }

  it('never opens more than three company transactions at the same time', async () => {
    const { svc, stats, user } = harness({ companies: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'], delayMs: 5 });
    const access = await svc.resolveEffectiveAccessForUser(user);
    expect(access.permissions).toEqual(['ACCOUNTING_ACCOUNTS_READ']);
    expect(stats.runs).toBe(6);
    expect(stats.maxActive).toBeLessThanOrEqual(3);
  });

  it('keeps the (company, user) cache bounded and drops the least recently used entry', async () => {
    const { svc, stats } = harness({ companies: [] });
    const map: Map<string, unknown> = (svc as any).companyAccessCache;
    for (let i = 0; i < 700; i++) {
      await svc.hasPermission({ id: `user-${i}`, role: 'accountant' } as any, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1');
    }
    expect(stats.runs).toBe(700);
    expect(map.size).toBeLessThanOrEqual(500);
  });

  it('a cached negative answer expires in seconds, not in the permission TTL', async () => {
    const { svc, stats, user } = harness({ companies: [] });
    expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c-none')).toBe(false);
    expect(stats.runs).toBe(1);
    // 12s later the negative entry is gone: a membership granted meanwhile is seen without waiting 30s
    const realNow = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(realNow + 12_000);
    try {
      expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c-none')).toBe(false);
      expect(stats.runs).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('an infrastructure failure is never cached', async () => {
    const roleRepo: any = { findById: async () => { throw new Error('pool timeout'); }, listPermissions: async () => [] };
    let runs = 0;
    const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => { runs += 1; return fn({}); };
    const membershipStore: any = {
      getMembership: async (_u: string, companyId: string) => ({ companyId, roleId: 'role-a', role: 'viewer', isActive: true }),
    };
    const svc = new RbacService(membershipStore, roleRepo, run);
    const user: any = { id: 'u1', role: 'accountant' };
    await expect(svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1')).rejects.toThrow();
    await expect(svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1')).rejects.toThrow();
    expect(runs).toBe(2); // the failure was not remembered as a denial
  });

  it('a company that disagrees with the established tenant context never touches the cache', async () => {
    const { svc, stats, user } = harness({ companies: [] });
    const { tenantContextStorage } = await import('../../db/tenantContext.js');
    // warm the cache for c1 outside any transaction
    await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1');
    expect(stats.runs).toBe(1);
    await tenantContextStorage.run({ companyId: 'c2' } as any, async () => {
      // c1 is cached, but the request context says c2: the cached entry must not be used
      await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1');
    });
    expect(stats.runs).toBe(2);
  });

  it('the permission path without a company never answers from the company cache', async () => {
    const state = { memberships: [{ companyId: 'c1', userId: 'u1', roleId: 'role-a', role: 'viewer', isActive: true }] };
    const roleRepo: any = {
      findById: async (_c: string, roleId: string) => ({ id: roleId, isActive: true, permissions: ['ACCOUNTING_ACCOUNTS_READ'] }),
      listPermissions: async () => ['ACCOUNTING_ACCOUNTS_READ'],
    };
    let runs = 0;
    const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => { runs += 1; return fn({}); };
    const membershipStore: any = {
      getMembership: async (_u: string, companyId: string) =>
        state.memberships.find((m) => m.companyId === companyId) || null,
      listByUser: async () => state.memberships,
    };
    const svc = new RbacService(membershipStore, roleRepo, run);
    const user: any = { id: 'u1', role: 'accountant' };
    // warm the (company, user) entry with a positive answer
    expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1')).toBe(true);
    expect(runs).toBe(1);
    // the membership is revoked; the no-company path reads the membership again and must not use the cached entry
    state.memberships = [];
    expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any)).toBe(false);
    expect(runs).toBe(1); // no transaction at all: the membership list already says there is nothing to check
    // and the company-scoped path still answers from its own entry (30s cache, same as before this change)
    expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1')).toBe(true);
  });
});

// An empty aggregated answer is a negative answer: it must not live for the full 30s, or a user whose first
// membership was just granted keeps reading an empty /me on this instance.
describe('RbacService effective access negative answer', () => {
  function harness(memberships: any[]) {
    const stats = { listByUser: 0, runs: 0 };
    const roleRepo: any = {
      findById: async (_c: string, roleId: string) => ({ id: roleId, isActive: true, permissions: ['ACCOUNTING_ACCOUNTS_READ'] }),
      listPermissions: async () => ['ACCOUNTING_ACCOUNTS_READ'],
    };
    const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => { stats.runs += 1; return fn({}); };
    const membershipStore: any = { listByUser: async () => { stats.listByUser += 1; return memberships; } };
    const svc = new RbacService(membershipStore, roleRepo, run);
    return { svc, stats };
  }

  it('an empty /me answer expires in about ten seconds, not in thirty', async () => {
    const { svc, stats } = harness([]);
    const user: any = { id: 'u-empty', role: 'accountant' };
    const first = await svc.resolveEffectiveAccessForUser(user);
    expect(first.memberships).toEqual([]);
    expect(first.permissions).toEqual([]);
    expect(stats.listByUser).toBe(1);

    const realNow = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(realNow + 12_000);
    try {
      await svc.resolveEffectiveAccessForUser(user);
      expect(stats.listByUser).toBe(2); // the empty answer was gone after 12s
    } finally {
      spy.mockRestore();
    }
  });

  it('a non-empty /me answer still lives for the full thirty seconds', async () => {
    const { svc, stats } = harness([{ companyId: 'c1', userId: 'u1', roleId: 'role-a', role: 'viewer', isActive: true }]);
    const user: any = { id: 'u1', role: 'accountant' };
    await svc.resolveEffectiveAccessForUser(user);
    expect(stats.listByUser).toBe(1);
    const realNow = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(realNow + 12_000);
    try {
      const again = await svc.resolveEffectiveAccessForUser(user);
      expect(again.memberships.map((m) => m.companyId)).toEqual(['c1']);
      expect(stats.listByUser).toBe(1); // still cached
    } finally {
      spy.mockRestore();
    }
  });
});

// A membership write must drop the cached access for that (company, user): a check made right after a deactivation
// or a fresh grant must see the change, not a cached answer.
describe('RbacService cache invalidation from membership writes', () => {
  it('a notified membership change clears the cached company access', async () => {
    const stats = { runs: 0 };
    const roleRepo: any = {
      findById: async (_c: string, roleId: string) => ({ id: roleId, isActive: true, permissions: ['ACCOUNTING_ACCOUNTS_READ'] }),
      listPermissions: async () => ['ACCOUNTING_ACCOUNTS_READ'],
    };
    const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => { stats.runs += 1; return fn({}); };
    const membershipStore: any = {
      getMembership: async (_u: string, companyId: string) => ({ companyId, userId: 'u1', roleId: 'role-a', role: 'viewer', isActive: true }),
    };
    const svc = new RbacService(membershipStore, roleRepo, run);
    const { onRbacInvalidate, notifyRbacInvalidate } = await import('../rbacInvalidation.js');
    onRbacInvalidate((companyId?: string, userId?: string) => svc.invalidate(companyId, userId));
    const user: any = { id: 'u1', role: 'accountant' };
    expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1')).toBe(true);
    expect(stats.runs).toBe(1);
    notifyRbacInvalidate('c1', 'u1');
    expect(await svc.hasPermission(user, 'ACCOUNTING_ACCOUNTS_READ' as any, 'c1')).toBe(true);
    expect(stats.runs).toBe(2); // re-read after the invalidation, not served from the cache
  });
});
