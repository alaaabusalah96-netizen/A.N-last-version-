import { describe, it, expect, vi } from 'vitest';
import { CompanySettingsService } from '../companySettingsService.js';
import { ValidationError } from '../../http/errors.js';
import { ACCOUNT_MAPPING_FIELDS } from '../../routes/companySettingsRoutes.js';
import { DEFAULT_SETTINGS_ACCOUNT_CODES } from '../companyAccountingDefaults.js';

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: vi.fn((_c: string, cb: (tx: unknown) => Promise<unknown>) => cb({ query: async () => ({ rows: [] }) })),
}));
vi.mock('../../audit/auditService.js', () => ({ defaultAuditService: { record: vi.fn() } }));
const accounts: Record<string, any> = {
  inv: { id: 'inv', code: '1400', isActive: true, isPostable: true, accountType: 'asset' },
  opex: { id: 'opex', code: '5100', isActive: true, isPostable: true, accountType: 'expense' },
  expHdr: { id: 'expHdr', code: '5000', isActive: true, isPostable: false, accountType: 'expense' },
  inactive: { id: 'inactive', code: '5190', isActive: false, isPostable: true, accountType: 'expense' },
};
vi.mock('../../accounting/accountRepository.js', () => ({
  defaultAccountRepository: { findById: vi.fn(async (_c: string, id: string) => accounts[id] ?? null) },
}));

const C = '11111111-1111-4111-8111-111111111111';
const svc = () => new CompanySettingsService({ upsert: vi.fn().mockResolvedValue({}) } as any);

describe('company settings — operating expense account (inventory consumption)', () => {
  it('OE-1 rejects a non-expense account', async () => {
    await expect(svc().upsertSettings('u', C, { operatingExpenseAccountId: 'inv' })).rejects.toBeInstanceOf(ValidationError);
  });
  it('OE-2 rejects a non-postable expense header and an inactive account', async () => {
    await expect(svc().upsertSettings('u', C, { operatingExpenseAccountId: 'expHdr' })).rejects.toBeInstanceOf(ValidationError);
    await expect(svc().upsertSettings('u', C, { operatingExpenseAccountId: 'inactive' })).rejects.toBeInstanceOf(ValidationError);
  });
  it('OE-3 accepts a postable expense account and saves it', async () => {
    const upsert = vi.fn().mockResolvedValue({});
    const s = new CompanySettingsService({ upsert } as any);
    await s.upsertSettings('u', C, { operatingExpenseAccountId: 'opex' });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect((upsert.mock.calls[0][1] as any).operatingExpenseAccountId).toBe('opex');
  });
  it('OE-4 the mapping API accepts the operating expense key', () => {
    expect((ACCOUNT_MAPPING_FIELDS as readonly string[]).includes('operatingExpenseAccountId')).toBe(true);
  });
  it('OE-5 new companies get a default operating expense account from the chart of accounts', () => {
    expect((DEFAULT_SETTINGS_ACCOUNT_CODES as Record<string, string>).operatingExpenseAccountId).toBe('5100');
  });
});
