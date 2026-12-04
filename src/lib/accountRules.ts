export interface AccountOption {
  id: string;
  code: string;
  nameAr: string;
  isActive?: boolean;
  isPostable?: boolean;
  accountType?: string;
  /** System role that owns this account (set by the server); cash and bank pickers hide such accounts. */
  reservedRole?: string | null;
}

export interface AccountRoleFieldRule {
  field?: string;
  labelAr?: string;
  allowedTypes: readonly string[];
  requirePostable?: boolean;
  /** Accounts whose code or Arabic name matches are hidden (they belong to another system role). */
  excludeCodes?: readonly string[];
  excludeNamePattern?: RegExp;
  /** Hide accounts the server marked as owned by a system role. */
  excludeReserved?: boolean;
}

/**
 * مرآة لقواعد src/server/accounting/glEventCatalog.ts و configAccountRoles.ts.
 * نسخة وحيدة في الواجهة تُستورد في كل الشاشات (ممنوع التكرار).
 * الفلترة هنا للراحة فقط؛ الحكم النهائي في الخادم.
 */
const DEFAULT_FIELD_RULES: Record<string, AccountRoleFieldRule> = {
  inventory_account_id: {
    field: 'inventory_account_id',
    labelAr: 'حساب المخزون',
    allowedTypes: ['asset'],
    requirePostable: true,
    // Cash, bank and customer accounts can never hold stock value (the server refuses them too).
    excludeCodes: ['1100', '1200'],
    excludeNamePattern: /(نقد|صندوق|خزين|بنك|بنوك|عملاء|مدينون|ذمم مدينة)/,
  },
  cogs_account_id: {
    field: 'cogs_account_id',
    labelAr: 'حساب تكلفة البضاعة المباعة',
    allowedTypes: ['expense'],
    requirePostable: true,
    // Convenience only (no account sub-type exists yet): hide expense accounts that are clearly not cost of goods,
    // stock adjustments/counts and general/administrative expenses. The server does not enforce this.
    excludeNamePattern: /(تسوي|جرد|فروق|عمومي|إدار|ادار)/,
  },
  purchases_clearing_account_id: {
    field: 'purchases_clearing_account_id',
    labelAr: 'حساب المشتريات المعلّقة',
    allowedTypes: ['liability'],
    requirePostable: true,
  },
  custody_receivable_account_id: {
    field: 'custody_receivable_account_id',
    labelAr: 'حساب ذمة عهد الموظفين',
    allowedTypes: ['asset'],
    requirePostable: true,
  },
  sales_returns_account_id: {
    field: 'sales_returns_account_id',
    labelAr: 'حساب مردودات ومسموحات المبيعات',
    allowedTypes: ['revenue'],
    requirePostable: true,
  },
  accounts_receivable_account_id: {
    field: 'accounts_receivable_account_id',
    labelAr: 'حساب العملاء (الذمم المدينة)',
    allowedTypes: ['asset'],
    requirePostable: true,
  },
  sales_revenue_account_id: {
    field: 'sales_revenue_account_id',
    labelAr: 'حساب إيراد المبيعات',
    allowedTypes: ['revenue'],
    requirePostable: true,
  },
  operating_expense_account_id: {
    field: 'operating_expense_account_id',
    labelAr: 'حساب المصروف التشغيلي',
    allowedTypes: ['expense'],
    requirePostable: true,
    excludeNamePattern: /(تكلفة البضاعة|تسوي|جرد|فروق)/,
  },
  accounts_payable_account_id: {
    field: 'accounts_payable_account_id',
    labelAr: 'حساب الدائنين (الموردون)',
    allowedTypes: ['liability'],
    requirePostable: true,
  },
  inventory_adjustment_account_id: {
    field: 'inventory_adjustment_account_id',
    labelAr: 'حساب تسويات وفروق المخزون',
    allowedTypes: ['expense', 'revenue', 'asset', 'equity'],
    requirePostable: true,
  },
  opening_balance_equity_account_id: {
    field: 'opening_balance_equity_account_id',
    labelAr: 'حساب رصيد أول المدة للمخزون',
    allowedTypes: ['equity', 'liability', 'asset'],
    requirePostable: true,
  },
  cash_register_gl_account: {
    field: 'cash_register_gl_account',
    labelAr: 'حساب النقدية',
    allowedTypes: ['asset'],
    requirePostable: true,
    // Receivables (1200) and employee custody receivable (1300) are not cash; the server rejects them too.
    excludeCodes: ['1200', '1300', '1400'],
    excludeNamePattern: /(عملاء|ذمم|ذمة|عهد|مدينون|مخزون|بضاعة)/,
    excludeReserved: true,
  },
  custody_expense_account: {
    field: 'custody_expense_account',
    labelAr: 'حساب المصروف',
    allowedTypes: ['expense'],
    requirePostable: true,
  },
  voucher_receipt_contra_account: {
    field: 'voucher_receipt_contra_account',
    labelAr: 'الحساب الطرف لسند القبض',
    allowedTypes: ['asset', 'revenue', 'liability', 'equity'],
    requirePostable: true,
  },
  voucher_payment_contra_account: {
    field: 'voucher_payment_contra_account',
    labelAr: 'الحساب الطرف لسند الصرف',
    allowedTypes: ['expense', 'liability', 'asset'],
    requirePostable: true,
  },
};

export function usableAccounts(
  list: AccountOption[],
  fieldOrRule: string | AccountRoleFieldRule
): AccountOption[] {
  const base = typeof fieldOrRule === 'string' ? DEFAULT_FIELD_RULES[fieldOrRule] : fieldOrRule;
  if (!base) return list;
  // A rule object that comes from the server catalog carries only types; the role exclusions (cash, bank, customers,
  // reserved accounts) live in the default rule of the same field, so they are always applied to it.
  const extra = typeof fieldOrRule === 'string' ? undefined : (base.field ? DEFAULT_FIELD_RULES[base.field] : undefined);
  const rule: AccountRoleFieldRule = extra
    ? {
        ...base,
        excludeCodes: [...(base.excludeCodes || []), ...(extra.excludeCodes || [])],
        excludeNamePattern: base.excludeNamePattern || extra.excludeNamePattern,
        excludeReserved: base.excludeReserved || extra.excludeReserved,
      }
    : base;
  const requirePostable = rule.requirePostable !== false;
  return list.filter(
    (a) =>
      a.isActive !== false &&
      (!requirePostable || a.isPostable === true) &&
      (rule.allowedTypes.length === 0 || rule.allowedTypes.includes(String(a.accountType))) &&
      !(rule.excludeCodes && rule.excludeCodes.includes(a.code)) &&
      !(rule.excludeNamePattern && rule.excludeNamePattern.test(a.nameAr || '')) &&
      !(rule.excludeReserved && a.reservedRole)
  );
}

export function isUsable(
  accountId: string,
  list: AccountOption[],
  fieldOrRule: string | AccountRoleFieldRule
): boolean {
  if (!accountId) return true;
  return usableAccounts(list, fieldOrRule).some((a) => a.id === accountId);
}
