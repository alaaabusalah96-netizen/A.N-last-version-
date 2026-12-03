import { describe, it, expect, vi } from 'vitest';
import { resolveInventoryAccountId } from '../inventoryAccountResolver.js';
import { CustodyGlResolver } from '../../cash/glResolver.js';

describe('One source for posting accounts: the company settings, never the published mapping version', () => {
  it('inventory account comes from the settings value it is given', async () => {
    await expect(resolveInventoryAccountId('c1', 'acct-inv-1')).resolves.toBe('acct-inv-1');
  });

  it('inventory account is null when the settings have none (the caller refuses, nothing is guessed)', async () => {
    await expect(resolveInventoryAccountId('c1', null)).resolves.toBeNull();
    await expect(resolveInventoryAccountId('c1', '   ')).resolves.toBeNull();
  });

  it('custody account is read from the company settings and reported as company_settings', async () => {
    const settingsRepo: any = { getByCompanyId: vi.fn(async () => ({ custodyReceivableAccountId: 'acct-custody' })) };
    const resolver = new CustodyGlResolver(settingsRepo, {} as any, {} as any);
    const r = await resolver.resolveCustodyAccount('c1');
    expect(r.custodyReceivableAccountId).toBe('acct-custody');
    expect(r.source).toBe('company_settings');
    expect(r.versionNo).toBeNull();
  });

  it('custody posting is refused with an Arabic message when the settings have no custody account', async () => {
    const settingsRepo: any = { getByCompanyId: vi.fn(async () => ({ custodyReceivableAccountId: null })) };
    const resolver = new CustodyGlResolver(settingsRepo, {} as any, {} as any);
    await expect(resolver.resolveCustodyAccount('c1')).rejects.toThrow(/حساب ذمة عهد الموظفين/);
  });
});
