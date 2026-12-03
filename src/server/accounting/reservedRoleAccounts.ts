import { defaultCompanySettingsRepository } from '../org/companySettingsRepository.js';
import { ValidationError } from '../http/errors.js';

/**
 * Role pairs that must never resolve to the same account.
 *
 * Sharing one account silently merges two different balances. Defect 2100 is the proof: the
 * "goods received not invoiced" role pointed at the payables account, the type check passed
 * because both are liabilities, and every receipt posted straight to the supplier account.
 * A wrong-but-plausible account is more dangerous than a missing one, so posting refuses.
 */
const CONFLICTING_ROLE_PAIRS: Array<[string, string, string]> = [
  [
    'purchasesClearingAccountId',
    'accountsPayableAccountId',
    'حساب «بضاعة مستلمة بدون فاتورة» لا يمكن أن يكون نفس حساب الموردين/الذمم الدائنة: الاستلام والفاتورة هيقفلوا على نفس الحساب وتبقى الذمة مضاعفة',
  ],
  [
    'inventoryAccountId',
    'cogsAccountId',
    'حساب المخزون لا يمكن أن يكون نفس حساب تكلفة البضاعة المباعة',
  ],
];

/** Refuses posting when two roles of the same cycle resolve to one account. */
export function assertNoConflictingRoleAccounts(roles: Record<string, string | null | undefined>): void {
  for (const [first, second, message] of CONFLICTING_ROLE_PAIRS) {
    const a = (roles[first] || '').trim();
    const b = (roles[second] || '').trim();
    if (a !== '' && b !== '' && a === b) {
      throw new ValidationError(`${message}. راجع «الربط المحاسبي» في إعدادات الشركة.`);
    }
  }
}

/**
 * Accounts that the system uses for a specific role (receivables, custody, inventory, suppliers, VAT...).
 * They must not be used as a cash box or a bank account: money would be mixed with that role.
 * Each reserved account carries the Arabic name of its role so errors can state the real reason.
 */
const SETTINGS_ROLES: Array<[string, string]> = [
  ['inventoryAccountId', 'المخزون'],
  ['purchasesClearingAccountId', 'المشتريات المعلقة'],
  ['custodyReceivableAccountId', 'ذمة عهد الموظفين'],
  ['accountsPayableAccountId', 'الموردين (الدائنين)'],
  ['inventoryAdjustmentAccountId', 'تسويات المخزون'],
  ['openingBalanceEquityAccountId', 'رصيد أول المدة'],
  ['cogsAccountId', 'تكلفة البضاعة المباعة'],
  ['vatPayableAccountId', 'ضريبة القيمة المضافة المستحقة'],
  ['vatInputAccountId', 'ضريبة المدخلات'],
];

const NAME_ROLES: Array<[RegExp, string]> = [
  [/(عملاء|مدينون|ذمم مدينة)/, 'العملاء والذمم المدينة'],
  [/(عهد|ذمة)/, 'ذمة عهد الموظفين'],
  [/(مخزون|بضاعة)/, 'المخزون'],
  [/(موردون|الموردين|دائنون)/, 'الموردين (الدائنين)'],
];

const CODE_ROLES: Record<string, string> = {
  '1200': 'العملاء والذمم المدينة',
  '1300': 'ذمة عهد الموظفين',
  '1400': 'المخزون',
};

export interface AccountLike {
  id: string;
  code: string;
  nameAr?: string | null;
}

export type ReservedRoleResolver = (account: AccountLike) => string | null;

export async function buildReservedRoleResolver(companyId: string, executor?: any): Promise<ReservedRoleResolver> {
  const settings: any = await defaultCompanySettingsRepository.getByCompanyId(companyId, executor);
  const byId = new Map<string, string>();
  for (const [field, label] of SETTINGS_ROLES) {
    const id = settings?.[field];
    if (id && !byId.has(id)) byId.set(id, label);
  }
  return (account) => {
    const configured = byId.get(account.id);
    if (configured) return configured;
    if (CODE_ROLES[account.code]) return CODE_ROLES[account.code];
    const name = account.nameAr || '';
    for (const [pattern, label] of NAME_ROLES) {
      if (pattern.test(name)) return label;
    }
    return null;
  };
}

export function reservedRoleMessage(account: AccountLike, role: string, target: 'bank' | 'cash'): string {
  const targetAr = target === 'bank' ? 'حساب بنكي' : 'صندوق نقدي';
  return `الحساب ${account.code} (${account.nameAr || ''}) مخصص في النظام كحساب ${role}، ولا يصلح أن يكون ${targetAr}. اختر حساب نقدية أو بنك غير مخصص لدور آخر.`;
}

const CASH_LIKE_NAME = /(نقد|صندوق|خزين|بنك|بنوك|cash|bank)/i;

/**
 * Why an account cannot carry stock value (or be the opposite side of a stock posting): it is cash or bank
 * (by name, by code 1100, or because a cash box / bank account is linked to it), or the system uses it for a
 * different role (customers, custody, suppliers, VAT...). Returns an Arabic reason, or null when it is fine.
 */
function stockProblemFor(
  account: AccountLike,
  label: string,
  resolve: ReservedRoleResolver,
  linkedIds: Set<string>,
  extraAllowedRoles: string[]
): string | null {
  const role = resolve(account);
  const name = account.nameAr || '';
  const cashLike = account.code === '1100' || CASH_LIKE_NAME.test(name) || linkedIds.has(account.id);
  if (cashLike) {
    return `${label}: الحساب ${account.code} (${name}) حساب نقدية أو بنك، ولا يصلح لقيود المخزون. اختر حساب مخزون أو حساب تسويات مخصصاً.`;
  }
  const nameSaysInventory = /(مخزون|بضاعة)/.test(name);
  if (role && role !== 'المخزون' && role !== 'تسويات المخزون' && !extraAllowedRoles.includes(role) && !nameSaysInventory) {
    return `${label}: الحساب ${account.code} (${name}) مخصص في النظام كحساب ${role}، ولا يصلح لقيود المخزون. اختر حساباً آخر.`;
  }
  return null;
}

async function linkedCashBankAccountIds(companyId: string, executor: any): Promise<Set<string>> {
  const linked = await executor.query(
    `SELECT gl_account_id::text AS id FROM cash_registers WHERE company_id = $1 AND gl_account_id IS NOT NULL
     UNION ALL SELECT gl_account_id::text FROM fin_bank_accounts WHERE company_id = $1 AND gl_account_id IS NOT NULL`,
    [companyId]
  );
  return new Set<string>((linked.rows ?? []).map((r: any) => String(r.id)));
}

export async function stockAccountProblem(
  companyId: string,
  account: AccountLike,
  label: string,
  executor: any,
  extraAllowedRoles: string[] = []
): Promise<string | null> {
  const resolve = await buildReservedRoleResolver(companyId, executor);
  const linkedIds = await linkedCashBankAccountIds(companyId, executor);
  return stockProblemFor(account, label, resolve, linkedIds, extraAllowedRoles);
}

/** Accounts the inventory movement API accepts as the counter account (same rule as stockAccountProblem). */
export async function eligibleStockContraAccounts<T extends AccountLike>(
  companyId: string,
  accounts: T[],
  executor: any,
  extraAllowedRoles: string[] = ['المشتريات المعلقة', 'رصيد أول المدة']
): Promise<T[]> {
  const resolve = await buildReservedRoleResolver(companyId, executor);
  const linkedIds = await linkedCashBankAccountIds(companyId, executor);
  return accounts.filter((a) => stockProblemFor(a, 'الحساب المقابل لحركة المخزون', resolve, linkedIds, extraAllowedRoles) === null);
}

const NRV_FORBIDDEN_MSG = (label: string, a: AccountLike) => `${label}: الحساب ${a.code} هو حساب المخزون نفسه، ولا يصلح لتخفيض صافي القيمة البيعية. اختر حساب مخصص مستقل.`;

/** The configured inventory account, or (when settings are empty) the standard inventory code 1400. */
function isInventoryAccountItself(a: AccountLike, configuredId: string | null): boolean {
  return a.id === configuredId || CODE_ROLES[a.code] === 'المخزون';
}

async function inventoryAccountIdOf(companyId: string, executor: any): Promise<string | null> {
  const settings: any = await defaultCompanySettingsRepository.getByCompanyId(companyId, executor);
  return settings?.inventoryAccountId ?? null;
}

/** NRV write-down accounts: same rule as stock movements, and never the configured inventory account itself (the allowance must stay a separate contra account). */
export async function nrvAccountProblem(companyId: string, account: AccountLike, label: string, executor: any, extraAllowedRoles: string[] = []): Promise<string | null> {
  const resolve = await buildReservedRoleResolver(companyId, executor);
  const linkedIds = await linkedCashBankAccountIds(companyId, executor);
  const p = stockProblemFor(account, label, resolve, linkedIds, extraAllowedRoles);
  if (p) return p;
  return isInventoryAccountItself(account, await inventoryAccountIdOf(companyId, executor)) ? NRV_FORBIDDEN_MSG(label, account) : null;
}

export async function eligibleNrvAccounts<T extends AccountLike>(companyId: string, accounts: T[], executor: any, extraAllowedRoles: string[] = []): Promise<T[]> {
  const resolve = await buildReservedRoleResolver(companyId, executor);
  const linkedIds = await linkedCashBankAccountIds(companyId, executor);
  const invId = await inventoryAccountIdOf(companyId, executor);
  return accounts.filter((a) => stockProblemFor(a, 'حساب', resolve, linkedIds, extraAllowedRoles) === null && !isInventoryAccountItself(a, invId));
}
