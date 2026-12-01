import { describe, it, expect } from 'vitest';
import { CompanySettingsService } from '../companySettingsService.js';
import { RoleService } from '../../rbac/roleService.js';
import { ValidationError } from '../../http/errors.js';

const deep = (n: number) => '['.repeat(n) + ']'.repeat(n);

describe('hostile request bodies answer 400, not 500/503', () => {
  it('settings update rejects an array or null body before any audit write', async () => {
    const svc: any = new (CompanySettingsService as any)();
    await expect(svc.upsertSettings('u1', 'c1', JSON.parse(deep(5000)))).rejects.toBeInstanceOf(ValidationError);
    await expect(svc.upsertSettings('u1', 'c1', null)).rejects.toBeInstanceOf(ValidationError);
  });
  it('permission list with a deeply nested element is a ValidationError (no stack overflow)', async () => {
    const svc: any = new (RoleService as any)();
    await expect(svc.setPermissions('c1', 'r1', [JSON.parse(deep(5000))], 'u1')).rejects.toBeInstanceOf(ValidationError);
  });
});
