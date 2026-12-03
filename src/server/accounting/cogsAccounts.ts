import { DbExecutor } from '../db/types.js';
import { ValidationError } from '../http/errors.js';
import { resolveInventoryAccountId } from './inventoryAccountResolver.js';

interface AccountRow {
  id: string;
  code: string;
  nameAr: string;
  accountType: string;
  isActive: boolean;
  isPostable: boolean;
}

/**
 * The one place that decides which two accounts a COGS entry may use.
 *
 * Both the sales invoice and the sales delivery book cost of goods sold, so they must read the
 * same settings, apply the same checks and fail with the same Arabic message - otherwise a
 * delivery could post against an account the invoice would have refused.
 */
export async function resolveCogsAndInventoryAccounts(
  companyId: string,
  executor: DbExecutor
): Promise<{ cogsAccountId: string; inventoryAccountId: string }> {
  const settingsRes = await executor.query<{
    cogsAccountId?: string | null;
    inventoryAccountId?: string | null;
  }>(
    `SELECT cogs_account_id as "cogsAccountId", inventory_account_id as "inventoryAccountId"
       FROM company_settings
       WHERE company_id = $1`,
    [companyId]
  );

  const cogsAccountId = settingsRes.rows[0]?.cogsAccountId?.trim() || '';
  const inventoryAccountId = (await resolveInventoryAccountId(companyId, settingsRes.rows[0]?.inventoryAccountId)) || '';

  if (!cogsAccountId || !inventoryAccountId) {
    throw new ValidationError(
      'لا يمكن ترحيل مستند مبيعات ذات تكلفة بضاعة مباعة قبل ضبط "حساب تكلفة البضاعة المباعة (COGS)" و"حساب المخزون" في إعدادات الشركة.'
    );
  }

  if (cogsAccountId === inventoryAccountId) {
    throw new ValidationError('لا يمكن تعيين نفس الحساب لكل من تكلفة البضاعة المباعة والمخزون');
  }

  const accRes = await executor.query<AccountRow>(
    `SELECT id, code, name_ar as "nameAr", account_type as "accountType", is_active as "isActive", is_postable as "isPostable"
       FROM accounts
       WHERE company_id = $1 AND id = ANY($2::uuid[])`,
    [companyId, [cogsAccountId, inventoryAccountId]]
  );

  const byId = new Map<string, AccountRow>(accRes.rows.map((r) => [r.id, r]));
  const cogsAcc = byId.get(cogsAccountId);
  const invAcc = byId.get(inventoryAccountId);

  if (!cogsAcc) {
    throw new ValidationError('حساب تكلفة البضاعة المباعة المحدد في إعدادات الشركة غير موجود في دليل الحسابات');
  }
  if (!cogsAcc.isActive || !cogsAcc.isPostable) {
    throw new ValidationError(`حساب تكلفة البضاعة المباعة ${cogsAcc.code} (${cogsAcc.nameAr}) غير نشط أو غير قابل للترحيل`);
  }
  if (cogsAcc.accountType !== 'expense') {
    throw new ValidationError(
      `حساب تكلفة البضاعة المباعة (${cogsAcc.code}) نوعه ${cogsAcc.accountType} ويجب أن يكون مصروف (expense)`
    );
  }

  if (!invAcc) {
    throw new ValidationError('حساب المخزون المحدد في إعدادات الشركة غير موجود في دليل الحسابات');
  }
  if (!invAcc.isActive || !invAcc.isPostable) {
    throw new ValidationError(`حساب المخزون ${invAcc.code} (${invAcc.nameAr}) غير نشط أو غير قابل للترحيل`);
  }
  if (invAcc.accountType !== 'asset') {
    throw new ValidationError(
      `حساب المخزون (${invAcc.code}) نوعه ${invAcc.accountType} ويجب أن يكون أصل (asset)`
    );
  }

  return { cogsAccountId, inventoryAccountId };
}
