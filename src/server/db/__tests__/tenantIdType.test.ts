import { describe, it, expect } from 'vitest';
import { withTenantTransaction } from '../transactionManager.js';
import { getExecutorForCompany } from '../index.js';
import { ValidationError } from '../../http/errors.js';
import { TaxCodeService } from '../../sales/taxCodeService.js';

describe('non-string input is a 400, not a server error', () => {
  it('withTenantTransaction rejects array/object company id with ValidationError', async () => {
    await expect(withTenantTransaction(['x'] as any, async () => 1)).rejects.toBeInstanceOf(ValidationError);
    await expect(withTenantTransaction({ a: 1 } as any, async () => 1)).rejects.toBeInstanceOf(ValidationError);
  });
  it('getExecutorForCompany rejects non-string company id with ValidationError', async () => {
    await expect(getExecutorForCompany(5 as any)).rejects.toBeInstanceOf(ValidationError);
  });
  it('blank company id still fails closed', async () => {
    await expect(withTenantTransaction('  ', async () => 1)).rejects.toThrow(/TENANT_CONTEXT_REQUIRED/);
  });
  it('tax code with array code is a ValidationError', async () => {
    const svc: any = new (TaxCodeService as any)();
    await expect(svc.create('c1', { code: [1], nameAr: 123 } as any)).rejects.toBeInstanceOf(ValidationError);
  });
});
