import { describe, it, expect } from 'vitest';
import { RbacService } from '../rbacService.js';
import { tenantContextStorage } from '../../db/tenantContext.js';

// Regression for the measured pool finding: a single permission check opened TWO tenant transactions
// (one to read the membership, one to read the role's permissions), so every request took two pool
// connections instead of one. Under load that doubled the pressure on a pool that is capped on purpose
// (DB_POOL_MAX=10 per instance). The check must now run in ONE transaction, and both reads must see the
// same executor.
function build() {
  const transactions: string[] = [];
  const executors: unknown[] = [];
  const roleRepo: any = {
    findById: async (_c: string, roleId: string) => ({ id: roleId, isActive: true }),
    listPermissions: async () => ['SALES_READ'],
  };
  const membershipStore: any = {
    getMembership: async (_u: string, companyId: string, ex?: unknown) => {
      executors.push(ex);
      return { companyId, roleId: 'role-a', role: 'viewer', isActive: true };
    },
  };
  const run: any = async (companyId: string, fn: (tx: any) => Promise<any>) => {
    transactions.push(companyId);
    const tx = { id: `tx-${transactions.length}` };
    return fn(tx);
  };
  const svc = new RbacService(membershipStore, roleRepo, run);
  return { svc, transactions, executors };
}

describe('RbacService opens one transaction per permission check', () => {
  it('hasPermission uses exactly one tenant transaction for membership + permissions', async () => {
    const { svc, transactions, executors } = build();
    const user: any = { id: 'u1', role: 'accountant' };
    const allowed = await svc.hasPermission(user, 'SALES_READ' as any, 'c1');
    expect(allowed).toBe(true);
    expect(transactions).toEqual(['c1']); // one connection, not two
    expect(executors).toHaveLength(1); // the membership read ran on a tenant executor
  });

  it('the permission read reuses the executor the membership read ran on', async () => {
    const seen: unknown[] = [];
    const roleRepo: any = {
      findById: async (_c: string, roleId: string, ex?: unknown) => { seen.push(ex); return { id: roleId, isActive: true }; },
      listPermissions: async (_r: string, ex?: unknown) => { seen.push(ex); return ['SALES_READ']; },
    };
    const membershipStore: any = { getMembership: async (_u: string, companyId: string, ex?: unknown) => { seen.push(ex); return { companyId, roleId: 'role-a', role: 'viewer', isActive: true }; } };
    const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => fn({ id: 'the-only-tx' });
    const svc = new RbacService(membershipStore, roleRepo, run);
    await svc.hasPermission({ id: 'u1', role: 'accountant' } as any, 'SALES_READ' as any, 'c1');
    expect(seen).toHaveLength(3);
    expect(new Set(seen.map((x: any) => x && x.id))).toEqual(new Set(['the-only-tx']));
  });

  it('an inactive membership answers false after one transaction and never reads permissions', async () => {
    let permissionReads = 0;
    const roleRepo: any = {
      findById: async (_c: string, roleId: string) => { permissionReads++; return { id: roleId, isActive: true }; },
      listPermissions: async () => { permissionReads++; return ['SALES_READ']; },
    };
    const membershipStore: any = { getMembership: async (_u: string, companyId: string) => ({ companyId, roleId: 'role-a', role: 'viewer', isActive: false }) };
    const transactions: string[] = [];
    const run: any = async (companyId: string, fn: (tx: any) => Promise<any>) => { transactions.push(companyId); return fn({}); };
    const svc = new RbacService(membershipStore, roleRepo, run);
    const allowed = await svc.hasPermission({ id: 'u1', role: 'accountant' } as any, 'SALES_READ' as any, 'c1');
    expect(allowed).toBe(false);
    expect(permissionReads).toBe(0); // no role read, no permission read
    expect(transactions).toEqual(['c1']);
  });

  it('inside a transaction the caller already has open for the same company, nothing is cached', async () => {
    // withTenantTransaction reuses an ambient transaction, so what it reads may be rolled back afterwards.
    // Caching that would keep permissions that no longer exist, so the read happens but the cache is skipped.
    const calls: string[] = [];
    const roleRepo: any = {
      findById: async (_c: string, roleId: string) => ({ id: roleId, isActive: true }),
      listPermissions: async (roleId: string) => { calls.push(roleId); return ['SALES_READ']; },
    };
    const membershipStore: any = { getMembership: async (_u: string, companyId: string) => ({ companyId, roleId: 'role-a', role: 'viewer', isActive: true }) };
    // a runner that behaves like withTenantTransaction: it reuses the ambient executor for the same company
    // and publishes the tenant context through the same AsyncLocalStorage the real one uses
    const run: any = async (companyId: string, fn: (tx: any) => Promise<any>) => {
      const current = tenantContextStorage.getCurrent();
      if (current && current.executor && current.companyId === companyId) return fn(current.executor);
      const tx = { id: `tx-${companyId}` };
      return tenantContextStorage.run({ companyId, userId: 'u1', executor: tx as any }, () => fn(tx));
    };
    const svc = new RbacService(membershipStore, roleRepo, run);
    const user: any = { id: 'u1', role: 'accountant' };
    // inside a caller transaction
    await run('c1', async () => { await svc.hasPermission(user, 'SALES_READ' as any, 'c1'); });
    // outside any transaction: if the first read had been cached, this would not read again
    await svc.hasPermission(user, 'SALES_READ' as any, 'c1');
    expect(calls).toEqual(['role-a', 'role-a']);
  });

  it('a cache hit inside the single transaction does not open a second one', async () => {
    // Item 2 of the latency package: the membership is cached together with the permissions, so a repeated check
    // for the same company answers from memory. The first call opens exactly one transaction (never two), and the
    // repeat opens none at all. The earlier assertion here expected one transaction per call, which is the N+1
    // behaviour this item removes.
    const { svc, transactions } = build();
    const user: any = { id: 'u1', role: 'accountant' };
    await svc.hasPermission(user, 'SALES_READ' as any, 'c1');
    await svc.hasPermission(user, 'SALES_READ' as any, 'c1');
    expect(transactions).toEqual(['c1']); // one transaction for the first check, none for the cached repeat
  });
});
