import { describe, it, expect, vi } from 'vitest';
import { RbacService } from '../rbacService.js';
import { RbacUnavailableError } from '../../http/errors.js';
import { requirePermission } from '../requirePermission.js';

// The 503 path is the reason the whole change exists: an infrastructure failure used to be swallowed into []
// and answered as a false 403 "you have no permission". These tests cover each read that can fail, the fact
// that a failure is never cached, and that the middleware surfaces it as 503 instead of turning it into 403.
function svcWith(opts: { membershipThrows?: boolean; roleThrows?: boolean; permsThrows?: boolean }) {
  const roleRepo: any = {
    findById: async (_c: string, roleId: string) => {
      if (opts.roleThrows) throw new Error('timeout exceeded when trying to connect');
      return { id: roleId, isActive: true };
    },
    listPermissions: async () => {
      if (opts.permsThrows) throw new Error('connection terminated unexpectedly');
      return ['SALES_READ'];
    },
  };
  const membershipStore: any = {
    getMembership: async (_u: string, companyId: string) => {
      if (opts.membershipThrows) throw new Error('pool exhausted');
      return { companyId, roleId: 'role-a', role: 'viewer', isActive: true };
    },
  };
  const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => fn({});
  return new RbacService(membershipStore, roleRepo, run);
}

describe('RbacUnavailableError on every failing read', () => {
  it('a failing membership read surfaces as 503, not false', async () => {
    const svc = svcWith({ membershipThrows: true });
    await expect(svc.hasPermission({ id: 'u1', role: 'accountant' } as any, 'SALES_READ' as any, 'c1'))
      .rejects.toBeInstanceOf(RbacUnavailableError);
  });

  it('a failing role read surfaces as 503', async () => {
    const svc = svcWith({ roleThrows: true });
    await expect(svc.hasPermission({ id: 'u1', role: 'accountant' } as any, 'SALES_READ' as any, 'c1'))
      .rejects.toBeInstanceOf(RbacUnavailableError);
  });

  it('a failing permission read surfaces as 503', async () => {
    const svc = svcWith({ permsThrows: true });
    const err: any = await svc.hasPermission({ id: 'u1', role: 'accountant' } as any, 'SALES_READ' as any, 'c1').catch((e) => e);
    expect(err).toBeInstanceOf(RbacUnavailableError);
    expect(err.statusCode).toBe(503);
    expect(err.code).toBe('RBAC_UNAVAILABLE');
  });

  it('a failure is not cached: the next call reads again and succeeds', async () => {
    let down = true;
    const roleRepo: any = {
      findById: async (_c: string, roleId: string) => {
        if (down) throw new Error('pool exhausted');
        return { id: roleId, isActive: true };
      },
      listPermissions: async () => ['SALES_READ'],
    };
    const membershipStore: any = { getMembership: async (_u: string, companyId: string) => ({ companyId, roleId: 'role-a', role: 'viewer', isActive: true }) };
    const run: any = async (_c: string, fn: (tx: any) => Promise<any>) => fn({});
    const svc = new RbacService(membershipStore, roleRepo, run);
    const user: any = { id: 'u1', role: 'accountant' };
    await expect(svc.hasPermission(user, 'SALES_READ' as any, 'c1')).rejects.toBeInstanceOf(RbacUnavailableError);
    down = false;
    await expect(svc.hasPermission(user, 'SALES_READ' as any, 'c1')).resolves.toBe(true);
  });
});

describe('requirePermission surfaces the failure as 503', () => {
  it('propagates RbacUnavailableError to the error handler instead of answering 403', async () => {
    const throwing = { hasPermission: async () => { throw new RbacUnavailableError('pool exhausted'); } } as any;
    const res: any = { status: vi.fn(() => res), json: vi.fn(() => res) };
    const req: any = { user: { id: 'u1', role: 'accountant' }, params: { companyId: '11111111-1111-4111-8111-111111111111' }, method: 'GET', path: '/x', baseUrl: '', headers: {}, ip: '127.0.0.1' };
    const next = vi.fn();
    requirePermission('SALES_READ' as any, throwing)(req, res, next as any);
    await new Promise((r) => setTimeout(r, 10));
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0]).toBeInstanceOf(RbacUnavailableError);
    expect(res.status).not.toHaveBeenCalled(); // never 403
  });

  it('a genuine denial still answers 403', async () => {
    const denying = { hasPermission: async () => false } as any;
    const res: any = { status: vi.fn(() => res), json: vi.fn(() => res) };
    const req: any = { user: { id: 'u1', role: 'accountant' }, params: { companyId: '11111111-1111-4111-8111-111111111111' }, method: 'GET', path: '/x', baseUrl: '', headers: {}, ip: '127.0.0.1' };
    requirePermission('SALES_READ' as any, denying)(req, res, (() => {}) as any);
    await new Promise((r) => setTimeout(r, 10));
    expect(res.status).toHaveBeenCalledWith(403);
  });
});
