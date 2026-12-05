import { describe, it, expect } from 'vitest';
import { RbacService } from '../rbacService.js';
import { RbacUnavailableError } from '../../http/errors.js';

// Regression for the k6 finding: under load the pool hands back an error (connectionTimeoutMillis / statement_timeout)
// and the permission lookup used to swallow it and return []. Every route then answered
// 403 "ليس لديك صلاحية لتنفيذ هذه العملية في هذه الشركة" to a user who does have the permission, and the error handler
// recorded a false permission-denied security event. The permission store being down must surface as 503, and the
// legitimate fail-closed cases (role missing, role inactive) must keep returning [].
function build(runnerBehaviour: 'ok' | 'throws', perms: string[] = ['SALES_READ']) {
  const calls: string[] = [];
  const roleRepo: any = {
    findById: async (_c: string, roleId: string) => ({ id: roleId, isActive: true }),
    listPermissions: async (roleId: string) => { calls.push(roleId); return perms; },
  };
  const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => {
    if (runnerBehaviour === 'throws') {
      const e: any = new Error('timeout exceeded when trying to connect');
      e.code = 'ECONNRESET';
      throw e;
    }
    return fn({});
  };
  const svc = new RbacService({} as any, roleRepo, run);
  const m = (companyId = 'c1', roleId: string | null = 'role-a'): any => ({ companyId, roleId, role: 'viewer', isActive: true });
  return { svc, calls, m };
}

describe('RbacService when the permission store is unavailable', () => {
  it('throws RbacUnavailableError instead of returning [] (no false 403)', async () => {
    const { svc, m } = build('throws');
    await expect(svc.resolveMembershipPermissions('u1', m())).rejects.toBeInstanceOf(RbacUnavailableError);
  });

  it('the error carries a 503 and a distinct code the screens and alerts can tell apart from a denial', async () => {
    const { svc, m } = build('throws');
    const err: any = await svc.resolveMembershipPermissions('u1', m()).catch((e) => e);
    expect(err.statusCode).toBe(503);
    expect(err.code).toBe('RBAC_UNAVAILABLE');
  });

  it('hasPermission propagates the failure instead of answering false', async () => {
    const user: any = { id: 'u1', role: 'accountant' };
    const membership: any = { companyId: 'c1', roleId: 'role-a', role: 'accountant', isActive: true };
    // the membership read succeeds; the permission lookup is the call that hits the exhausted pool
    const membershipStore: any = { getMembership: async () => membership };
    const roleRepo: any = {
      findById: async () => { throw new Error('pool exhausted'); },
      listPermissions: async () => [],
    };
    const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => fn({});
    const svc2 = new RbacService(membershipStore, roleRepo, run);
    await expect(svc2.hasPermission(user, 'SALES_READ' as any, 'c1')).rejects.toBeInstanceOf(RbacUnavailableError);
  });

  it('does not cache the failure: the next call with a working store reads again', async () => {
    const calls: string[] = [];
    const roleRepo: any = {
      findById: async (_c: string, roleId: string) => ({ id: roleId, isActive: true }),
      listPermissions: async (roleId: string) => { calls.push(roleId); return ['SALES_READ']; },
    };
    let down = true;
    const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => {
      if (down) throw new Error('timeout exceeded when trying to connect');
      return fn({});
    };
    const svc = new RbacService({} as any, roleRepo, run);
    const m: any = { companyId: 'c1', roleId: 'role-a', role: 'viewer', isActive: true };
    await expect(svc.resolveMembershipPermissions('u1', m)).rejects.toBeInstanceOf(RbacUnavailableError);
    down = false;
    await expect(svc.resolveMembershipPermissions('u1', m)).resolves.toEqual(['SALES_READ']);
    expect(calls).toEqual(['role-a']);
  });

  it('a missing or inactive role still fails closed with [] and no exception', async () => {
    const roleRepo: any = {
      findById: async () => ({ id: 'role-a', isActive: false }),
      listPermissions: async () => { throw new Error('must not be called for an inactive role'); },
    };
    const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => fn({});
    const svc = new RbacService({} as any, roleRepo, run);
    const m: any = { companyId: 'c1', roleId: 'role-a', role: 'viewer', isActive: true };
    await expect(svc.resolveMembershipPermissions('u1', m)).resolves.toEqual([]);
  });

  it('a cached permission set still answers while the store is down (cache hit never touches the pool)', async () => {
    const roleRepo: any = {
      findById: async () => ({ id: 'role-a', isActive: true }),
      listPermissions: async () => ['SALES_READ'],
    };
    let down = false;
    const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => {
      if (down) throw new Error('pool exhausted');
      return fn({});
    };
    const svc = new RbacService({} as any, roleRepo, run);
    const m: any = { companyId: 'c1', roleId: 'role-a', role: 'viewer', isActive: true };
    await expect(svc.resolveMembershipPermissions('u1', m)).resolves.toEqual(['SALES_READ']);
    down = true;
    await expect(svc.resolveMembershipPermissions('u1', m)).resolves.toEqual(['SALES_READ']);
  });
});
