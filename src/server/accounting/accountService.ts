import { defaultAccountRepository, AccountRepository } from './accountRepository.js';
import { Account, AccountType, CreateAccountInput } from './accountTypes.js';
import { ConflictError, ValidationError } from '../http/errors.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { DbExecutor } from '../db/types.js';

export const DEFAULT_ARABIC_COA: Array<{
  code: string;
  nameAr: string;
  nameEn: string;
  accountType: AccountType;
  isPostable: boolean;
}> = [
  { code: '1000', nameAr: 'الأصول', nameEn: 'Assets', accountType: 'asset', isPostable: false },
  { code: '1100', nameAr: 'النقدية وما في حكمها', nameEn: 'Cash & Cash Equivalents', accountType: 'asset', isPostable: true },
  { code: '1200', nameAr: 'العملاء / الذمم المدينة', nameEn: 'Accounts Receivable', accountType: 'asset', isPostable: true },
  { code: '1300', nameAr: 'عهد الموظفين', nameEn: 'Employee Custody Receivable', accountType: 'asset', isPostable: true },
  { code: '1400', nameAr: 'المخزون', nameEn: 'Inventory', accountType: 'asset', isPostable: true },
  { code: '1500', nameAr: 'ضريبة المدخلات', nameEn: 'Input VAT', accountType: 'asset', isPostable: true },
  { code: '1600', nameAr: 'الأصول الثابتة', nameEn: 'Fixed Assets', accountType: 'asset', isPostable: true },
  { code: '1650', nameAr: 'مجمع إهلاك الأصول الثابتة', nameEn: 'Accumulated Depreciation', accountType: 'asset', isPostable: true },
  { code: '2000', nameAr: 'الخصوم / الالتزامات', nameEn: 'Liabilities', accountType: 'liability', isPostable: false },
  { code: '2100', nameAr: 'الموردون / الذمم الدائنة', nameEn: 'Accounts Payable', accountType: 'liability', isPostable: true },
  { code: '2150', nameAr: 'مشتريات معلّقة (بضاعة مستلمة لم تُفوتر)', nameEn: 'Goods Received Not Invoiced', accountType: 'liability', isPostable: true },
  { code: '2200', nameAr: 'ضريبة القيمة المضافة المستحقة', nameEn: 'VAT Payable', accountType: 'liability', isPostable: true },
  { code: '3000', nameAr: 'حقوق الملكية', nameEn: 'Equity', accountType: 'equity', isPostable: false },
  { code: '3100', nameAr: 'رأس المال', nameEn: 'Capital', accountType: 'equity', isPostable: true },
  { code: '3200', nameAr: 'الأرباح المبقاة', nameEn: 'Retained Earnings', accountType: 'equity', isPostable: true },
  { code: '3300', nameAr: 'رصيد أول المدة', nameEn: 'Opening Balance Equity', accountType: 'equity', isPostable: true },
  { code: '4000', nameAr: 'الإيرادات', nameEn: 'Revenue', accountType: 'revenue', isPostable: false },
  { code: '4100', nameAr: 'إيراد المبيعات والخدمات', nameEn: 'Sales & Services Revenue', accountType: 'revenue', isPostable: true },
  { code: '4200', nameAr: 'مرتجعات المبيعات', nameEn: 'Sales Returns', accountType: 'revenue', isPostable: true },
  { code: '5000', nameAr: 'المصروفات', nameEn: 'Expenses', accountType: 'expense', isPostable: false },
  { code: '5100', nameAr: 'المصروفات العمومية والإدارية', nameEn: 'General & Administrative Expenses', accountType: 'expense', isPostable: true },
  { code: '5200', nameAr: 'تكلفة البضاعة المباعة', nameEn: 'Cost of Goods Sold', accountType: 'expense', isPostable: true },
  { code: '5300', nameAr: 'تسويات المخزون', nameEn: 'Inventory Adjustments', accountType: 'expense', isPostable: true },
  { code: '5400', nameAr: 'مصروف الإهلاك', nameEn: 'Depreciation Expense', accountType: 'expense', isPostable: true },
];

export class AccountService {
  constructor(private repo: AccountRepository = defaultAccountRepository) {}

  async listAccounts(companyId: string): Promise<Account[]> {
    if (!companyId || typeof companyId !== 'string') {
      throw new ValidationError('Company ID is required');
    }
    return await this.repo.listAccountsByCompany(companyId);
  }

  async createAccount(companyId: string, input: Omit<CreateAccountInput, 'companyId'>, _actorUserId?: string): Promise<Account> {
    if (!companyId || typeof companyId !== 'string') {
      throw new ValidationError('Company ID is required');
    }
    if (!input.code || typeof input.code !== 'string' || input.code.trim() === '') {
      throw new ValidationError('Account code is required');
    }
    if (!input.nameAr || typeof input.nameAr !== 'string' || input.nameAr.trim() === '') {
      throw new ValidationError('Arabic account name is required');
    }
    const validTypes: AccountType[] = ['asset', 'liability', 'equity', 'revenue', 'expense'];
    if (!input.accountType || !validTypes.includes(input.accountType)) {
      throw new ValidationError('Valid account type is required (asset, liability, equity, revenue, expense)');
    }

    const existing = await this.repo.findByCode(companyId, input.code.trim());
    if (existing) {
      throw new ConflictError(`Account code '${input.code.trim()}' already exists for this company`);
    }

    return await this.repo.createAccount({
      companyId,
      code: input.code.trim(),
      nameAr: input.nameAr.trim(),
      nameEn: input.nameEn ? input.nameEn.trim() : null,
      accountType: input.accountType,
      parentId: input.parentId || null,
      isPostable: input.isPostable !== undefined ? input.isPostable : true,
    });
  }

  async seedDefaultCoa(companyId: string, actorUserId?: string): Promise<{ createdCount: number; accounts: Account[] }> {
    if (!companyId || typeof companyId !== 'string') {
      throw new ValidationError('Company ID is required');
    }

    return await withTenantTransaction(companyId, async (tx: DbExecutor) => {
      const { seedCompanyAccountingDefaults } = await import('../org/companyAccountingDefaults.js');
      return await seedCompanyAccountingDefaults(tx, companyId, actorUserId || null, { accountRepo: this.repo });
    });
  }
}

export const defaultAccountService = new AccountService();
