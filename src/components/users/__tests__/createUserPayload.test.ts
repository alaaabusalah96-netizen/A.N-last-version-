import { describe, it, expect } from 'vitest';
// Item 7 (UI): the create-user modal must never submit a company role without a company,
// and must reject a dynamic role that does not belong to the currently selected company
// (stale selection after a company switch). The pure resolver is what the modal calls.
import { resolveCreateUserPayload } from '../createUserPayload.js';

const base = { username: 'u1', password: 'p123456789012' };
const roles = [{ id: 'r1', code: 'viewer' }, { id: 'r2', code: 'company_admin' }];

describe('resolveCreateUserPayload', () => {
  it('company_user without a selected company is blocked with an Arabic error (F-06 UI)', () => {
    const r = resolveCreateUserPayload({ ...base, roleSelection: 'legacy:company_user', selectedCompanyId: '', dynamicRoles: roles });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('الشركة');
  });

  it('company_admin without a selected company is blocked', () => {
    const r = resolveCreateUserPayload({ ...base, roleSelection: 'legacy:company_admin', selectedCompanyId: '', dynamicRoles: roles });
    expect(r.ok).toBe(false);
  });

  it('platform_admin without a company stays allowed and sends no companyId/roleId', () => {
    const r = resolveCreateUserPayload({ ...base, roleSelection: 'legacy:platform_admin', selectedCompanyId: '', dynamicRoles: roles });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body.role).toBe('platform_admin');
      expect('companyId' in r.body).toBe(false);
      expect('roleId' in r.body).toBe(false);
    }
  });

  it('dynamic role with the selected company sends companyId + roleId', () => {
    const r = resolveCreateUserPayload({ ...base, roleSelection: 'dyn:r1', selectedCompanyId: 'c1', dynamicRoles: roles });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body).toMatchObject({ role: 'company_user', companyId: 'c1', roleId: 'r1' });
    }
  });

  it('a dynamic role from another company (stale after company switch) is rejected', () => {
    const r = resolveCreateUserPayload({ ...base, roleSelection: 'dyn:rX', selectedCompanyId: 'c1', dynamicRoles: roles });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('الدور');
  });

  it('legacy company_admin with a company sends companyId and null roleId', () => {
    const r = resolveCreateUserPayload({ ...base, roleSelection: 'legacy:company_admin', selectedCompanyId: 'c1', dynamicRoles: roles });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body).toMatchObject({ role: 'company_admin', companyId: 'c1', roleId: null });
    }
  });
});
