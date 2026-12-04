import { describe, it, expect } from 'vitest';
import { UserAdminService } from '../userAdminService.js';

// Item 7 / F-06 regression: a company role (company_admin/company_user/roleId) without a
// companyId must be rejected for EVERY actor, including platform_admin. Before the fix a
// platform admin asking for a company role with no company silently produced a global user
// with no membership at all - the requested company role was dropped without any error.

function build(overrides: {
  hasPermission?: boolean;
  createUserResult?: any;
} = {}) {
  const calls = { createUser: 0, addMember: 0, audit: 0 };
  const userRepo: any = {
    createUser: async (input: any, _tx: any) => {
      calls.createUser++;
      return overrides.createUserResult ?? { id: 'u-new', username: input.username, role: input.role };
    },
    withTransaction: async (fn: any) => fn({}),
  };
  const membershipStore: any = {
    addMember: async () => { calls.addMember++; },
  };
  const auditService: any = { record: async () => { calls.audit++; } };
  const rbacService: any = {
    hasPermission: async () => overrides.hasPermission ?? true,
    invalidate: () => {},
  };
  const roleService: any = {
    validateAssignableRole: async (_c: string, roleId: string) => ({ id: roleId }),
  };
  const runWithTenant: any = async (_c: string, fn: any) => fn({});
  const svc = new UserAdminService(userRepo, membershipStore, auditService, rbacService, roleService, runWithTenant);
  return { svc, calls };
}

const platformAdmin: any = { id: 'admin-1', role: 'platform_admin' };
const companyAdmin: any = { id: 'admin-2', role: 'user' };

describe('UserAdminService.createUser company-role/companyId contract', () => {
  it('rejects a platform_admin creating a company_user without companyId (F-06)', async () => {
    const { svc, calls } = build();
    await expect(
      svc.createUser(platformAdmin, { username: 'x', passwordHash: 'h', role: 'company_user' })
    ).rejects.toThrow('يلزم تحديد الشركة عند تعيين دور شركة');
    expect(calls.createUser).toBe(0);
  });

  it('rejects a platform_admin creating a company_admin without companyId (F-06)', async () => {
    const { svc, calls } = build();
    await expect(
      svc.createUser(platformAdmin, { username: 'x', passwordHash: 'h', role: 'company_admin' })
    ).rejects.toThrow('يلزم تحديد الشركة عند تعيين دور شركة');
    expect(calls.createUser).toBe(0);
  });

  it('rejects a roleId without a companyId (existing contract pinned)', async () => {
    const { svc, calls } = build();
    await expect(
      svc.createUser(platformAdmin, { username: 'x', passwordHash: 'h', role: 'company_user', roleId: 'role-1' })
    ).rejects.toThrow();
    expect(calls.createUser).toBe(0);
  });

  it('still allows a platform_admin creating a platform_admin without companyId', async () => {
    const { svc, calls } = build();
    const user = await svc.createUser(platformAdmin, { username: 'x', passwordHash: 'h', role: 'platform_admin' });
    expect(user.role).toBe('platform_admin');
    expect(calls.createUser).toBe(1);
    expect(calls.addMember).toBe(0);
  });

  it('platform_admin creating a company_admin with companyId succeeds and adds the membership', async () => {
    const { svc, calls } = build();
    await svc.createUser(platformAdmin, { username: 'x', passwordHash: 'h', role: 'company_admin', companyId: 'c1' });
    expect(calls.createUser).toBe(1);
    expect(calls.addMember).toBe(1);
  });

  it('rejects a non-platform admin creating a user in a company where they lack user:write', async () => {
    const { svc, calls } = build({ hasPermission: false });
    await expect(
      svc.createUser(companyAdmin, { username: 'x', passwordHash: 'h', role: 'company_user', companyId: 'c-other' })
    ).rejects.toThrow('ليس لديك صلاحية لتنفيذ هذه العملية');
    expect(calls.createUser).toBe(0);
  });

  it('allows a non-platform admin creating a user in a company where they hold user:write', async () => {
    const { svc, calls } = build({ hasPermission: true });
    await svc.createUser(companyAdmin, { username: 'x', passwordHash: 'h', role: 'company_user', companyId: 'c1' });
    expect(calls.createUser).toBe(1);
    expect(calls.addMember).toBe(1);
  });
});
