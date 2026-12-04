import { describe, it, expect, vi } from 'vitest';
import { CompanyService } from '../companyService';
import {
  seedCompanyAccountingDefaults,
  DEFAULT_SETTINGS_ACCOUNT_CODES,
} from '../companyAccountingDefaults';
import { DEFAULT_ARABIC_COA } from '../../accounting/accountService';

const COMP = '11111111-1111-4111-8111-111111111111';

function makeRepos(existing = 0) {
  const accountRepo: any = {
    countAccountsByCompany: vi.fn().mockResolvedValue(existing),
    listAccountsByCompany: vi.fn().mockResolvedValue([]),
    createAccount: vi.fn(async (i: any) => ({ id: `id-${i.code}`, code: i.code })),
  };
  const settingsRepo: any = { upsert: vi.fn().mockResolvedValue({}) };
  return { accountRepo, settingsRepo };
}

describe('company accounting defaults', () => {
  it('default chart contains every account the role mapping points to', () => {
    const codes = new Set(DEFAULT_ARABIC_COA.map((a) => a.code));
    for (const code of Object.values(DEFAULT_SETTINGS_ACCOUNT_CODES)) expect(codes.has(code)).toBe(true);
  });

  it('seeds the chart and links inventory, GRNI, AP, COGS, VAT roles in company_settings', async () => {
    const { accountRepo, settingsRepo } = makeRepos(0);
    const tx: any = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    const r = await seedCompanyAccountingDefaults(tx, COMP, 'u1', { accountRepo, settingsRepo });
    expect(r.createdCount).toBe(DEFAULT_ARABIC_COA.length);
    const upd = tx.query.mock.calls.find((c: any[]) => String(c[0]).includes('accounts_receivable_account_id'));
    expect(upd[1]).toEqual([COMP, 'id-1200', 'id-4100']);
    const [, mapping] = settingsRepo.upsert.mock.calls[0];
    expect(mapping.inventoryAccountId).toBe('id-1400');
    expect(mapping.purchasesClearingAccountId).toBe('id-2150');
    expect(mapping.accountsPayableAccountId).toBe('id-2100');
    expect(mapping.cogsAccountId).toBe('id-5200');
    expect(mapping.vatPayableAccountId).toBe('id-2200');
  });

  it('never touches a company that already has accounts', async () => {
    const { accountRepo, settingsRepo } = makeRepos(5);
    const r = await seedCompanyAccountingDefaults({} as any, COMP, 'u1', { accountRepo, settingsRepo });
    expect(r.createdCount).toBe(0);
    expect(accountRepo.createAccount).not.toHaveBeenCalled();
    expect(settingsRepo.upsert).not.toHaveBeenCalled();
  });

  it('creating a company seeds the defaults inside the same transaction', async () => {
    const tx: any = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    const executor: any = { withTransaction: async (fn: any) => fn(tx) };
    const seed = vi.fn().mockResolvedValue({ createdCount: 1, accounts: [] });
    const svc = new CompanyService();
    await svc.createCompanyWithAdmin({ code: 'NEW1', nameAr: 'جديدة' }, 'u1', '1.1.1.1', {
      companyRepo: { create: vi.fn().mockResolvedValue({ id: COMP, code: 'NEW1', nameAr: 'جديدة' }) } as any,
      membershipRepo: { addMember: vi.fn() } as any,
      auditService: { record: vi.fn() } as any,
      getExecutor: async () => executor,
      seedAccountingDefaults: seed,
    });
    expect(seed).toHaveBeenCalledWith(tx, COMP, 'u1');
    expect(tx.query.mock.calls.some((c: any[]) => String(c[0]).includes('app.current_tenant_id'))).toBe(true);
  });

  it('fails (so creation rolls back) when a mapped role has no account in the chart', async () => {
    const { accountRepo, settingsRepo } = makeRepos(0);
    accountRepo.createAccount = vi.fn(async (i: any) => ({ id: `id-${i.code}`, code: i.code === '1400' ? 'X' : i.code }));
    await expect(
      seedCompanyAccountingDefaults({} as any, COMP, 'u1', { accountRepo, settingsRepo })
    ).rejects.toThrow(/inventoryAccountId|1400/);
    expect(settingsRepo.upsert).not.toHaveBeenCalled();
  });
});
