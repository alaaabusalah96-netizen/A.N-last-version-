import { DbExecutor } from '../db/types.js';
import { DEFAULT_ARABIC_COA } from '../accounting/accountService.js';
import { defaultAccountRepository, AccountRepository } from '../accounting/accountRepository.js';
import { defaultCompanySettingsRepository, CompanySettingsRepository } from './companySettingsRepository.js';
import { Account } from '../accounting/accountTypes.js';

/** Which default account (by code) fills each accounting role in company_settings. */
export const DEFAULT_SETTINGS_ACCOUNT_CODES = {
  inventoryAccountId: '1400',
  purchasesClearingAccountId: '2150',
  custodyReceivableAccountId: '1300',
  accountsPayableAccountId: '2100',
  inventoryAdjustmentAccountId: '5300',
  openingBalanceEquityAccountId: '3300',
  vatPayableAccountId: '2200',
  vatInputAccountId: '1500',
  cogsAccountId: '5200',
  salesReturnsAccountId: '4200',
  operatingExpenseAccountId: '5100',
} as const;

export const DEFAULT_SALES_ACCOUNT_CODES = { accountsReceivable: '1200', salesRevenue: '4100' } as const;

export interface CompanyAccountingDefaultsDeps {
  accountRepo?: AccountRepository;
  settingsRepo?: CompanySettingsRepository;
}

/**
 * Seeds the default chart of accounts and links the accounting roles in company_settings.
 * Runs on the caller's transaction (tenant context must already be set). Does nothing when the
 * company already has any account, so existing charts are never touched. Returns the accounts
 * of the company (created or existing) and how many were created.
 */
export async function seedCompanyAccountingDefaults(
  tx: DbExecutor,
  companyId: string,
  actorId: string | null,
  deps: CompanyAccountingDefaultsDeps = {}
): Promise<{ createdCount: number; accounts: Account[] }> {
  const accountRepo = deps.accountRepo || defaultAccountRepository;
  const settingsRepo = deps.settingsRepo || defaultCompanySettingsRepository;

  const count = await accountRepo.countAccountsByCompany(companyId, tx);
  if (count > 0) {
    return { createdCount: 0, accounts: await accountRepo.listAccountsByCompany(companyId, tx) };
  }

  const created: Account[] = [];
  for (const item of DEFAULT_ARABIC_COA) {
    created.push(
      await accountRepo.createAccount(
        {
          companyId,
          code: item.code,
          nameAr: item.nameAr,
          nameEn: item.nameEn,
          accountType: item.accountType,
          isPostable: item.isPostable,
        },
        tx
      )
    );
  }

  const idByCode = new Map(created.map((a) => [a.code, a.id]));
  const mapping: Record<string, string> = {};
  for (const [field, code] of Object.entries(DEFAULT_SETTINGS_ACCOUNT_CODES)) {
    const id = idByCode.get(code);
    if (!id) {
      // A role pointing at an account the chart did not create would leave the company half set up:
      // fail so the whole company creation rolls back.
      throw new Error(`Default accounting role ${field} points to account ${code}, which the default chart does not contain`);
    }
    mapping[field] = id;
  }
  await settingsRepo.upsert(companyId, mapping, actorId as string, tx);

  // Sales roles are not part of the settings upsert input; link them directly so a new company
  // does not depend on the posting-time fallback.
  const arId = idByCode.get(DEFAULT_SALES_ACCOUNT_CODES.accountsReceivable);
  const revId = idByCode.get(DEFAULT_SALES_ACCOUNT_CODES.salesRevenue);
  if (!arId || !revId) {
    throw new Error('Default chart does not contain the receivable or sales revenue account');
  }
  await tx.query(
    `UPDATE company_settings SET accounts_receivable_account_id = $2, sales_revenue_account_id = $3 WHERE company_id = $1`,
    [companyId, arId, revId]
  );

  return { createdCount: created.length, accounts: created };
}
