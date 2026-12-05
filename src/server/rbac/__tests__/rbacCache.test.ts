import { describe, it, expect } from 'vitest';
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
