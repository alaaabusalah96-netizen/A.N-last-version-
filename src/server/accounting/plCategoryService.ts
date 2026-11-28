import { withTenantTransaction } from '../db/transactionManager.js';
import { ValidationError, NotFoundError } from '../http/errors.js';
import { defaultAuditService } from '../audit/auditService.js';
import { isUuid } from '../http/validators.js';

export const PL_CATEGORIES = ['operating', 'investing', 'financing', 'income_taxes'] as const;
export type PlCategory = (typeof PL_CATEGORIES)[number];

/** Maps an income or expense account to an IFRS 18 profit or loss category. The company chooses; nothing is seeded and no posted amount changes. */
export class PlCategoryService {
  async list(companyId: string) {
    return withTenantTransaction(companyId, async (tx) => (await tx.query<any>(
      `SELECT a.id as "accountId", a.code, a.name_ar as "nameAr", a.account_type as "accountType", pc.category
         FROM accounts a LEFT JOIN account_pl_categories pc ON pc.account_id = a.id AND pc.company_id = a.company_id
        WHERE a.company_id = $1 AND a.is_postable = true AND a.account_type IN ('revenue','expense') ORDER BY a.code`, [companyId])).rows);
  }

  /** category null or '' clears the mapping (the account returns to operating). */
  async set(companyId: string, accountId: string, category: unknown, actorId: string) {
    if (!isUuid(accountId)) throw new ValidationError('الحساب غير صالح');
    const clear = category === null || category === '' || category === undefined;
    if (!clear && !(PL_CATEGORIES as readonly string[]).includes(String(category))) throw new ValidationError('تصنيف قائمة الدخل غير صالح');
    return withTenantTransaction(companyId, async (tx) => {
      const a = (await tx.query<any>(`SELECT account_type FROM accounts WHERE id = $1 AND company_id = $2`, [accountId, companyId])).rows[0];
      if (!a) throw new NotFoundError('الحساب غير موجود');
      if (!['revenue', 'expense'].includes(a.account_type)) throw new ValidationError('التصنيف لحسابات الإيرادات والمصروفات فقط');
      if (clear) await tx.query(`DELETE FROM account_pl_categories WHERE account_id = $1 AND company_id = $2`, [accountId, companyId]);
      else await tx.query(
        `INSERT INTO account_pl_categories (company_id, account_id, category, updated_by) VALUES ($1,$2,$3,$4)
         ON CONFLICT (company_id, account_id) DO UPDATE SET category = EXCLUDED.category, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [companyId, accountId, category, actorId]);
      await defaultAuditService.record({ actorUserId: actorId, companyId, action: 'ACCOUNT_PL_CATEGORY_SET', entityType: 'accounts', entityId: accountId, metadata: { category: clear ? null : category } }, { executor: tx });
      return { accountId, category: clear ? null : String(category) };
    });
  }
}
export const defaultPlCategoryService = new PlCategoryService();
