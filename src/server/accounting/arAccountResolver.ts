import { ValidationError } from '../http/errors.js';
import type { DbExecutor } from '../db/types.js';

/**
 * Resolving the receivables (AR) account for a posting.
 *
 * Two branches are allowed: the account the company configured, and the conventional account
 * (code 1200, or an asset named عملاء / مدينون). There is deliberately no third branch.
 *
 * The previous third branch was "first active postable asset account ordered by code", which in a
 * company with nothing configured debits whatever asset sorts first: the cash box (1100), inventory
 * (1300), machinery. An invoice then reports money as collected, or receivables as stock, and nothing
 * in the document says so. The revenue resolver next to it already refused to guess; receivables did
 * not. A wrong-but-plausible account is more dangerous than a missing one, so posting refuses and
 * names the setting to fix.
 */
const AR_BY_CODE_OR_NAME_SQL = `
  SELECT id FROM accounts
  WHERE company_id = $1 AND is_active = true AND is_postable = true
    AND (code = '1200' OR (account_type = 'asset' AND (name_ar LIKE '%عملاء%' OR name_ar LIKE '%مدين%')))
  ORDER BY code ASC
  LIMIT 1
`;

/**
 * @param documentLabel Arabic name of the document being posted, so the error tells the user which
 *   posting stopped (الفواتير / مرتجعات المبيعات / التحصيلات).
 */
export async function resolveArAccountId(
  companyId: string,
  executor: DbExecutor,
  documentLabel: string
): Promise<string> {
  const settingsRes = await executor.query<any>(
    `SELECT accounts_receivable_account_id as "arAccountId" FROM company_settings WHERE company_id = $1`,
    [companyId]
  );
  const fromSettings = settingsRes.rows[0]?.arAccountId;
  if (fromSettings) return fromSettings;

  const byCodeOrName = await executor.query<any>(AR_BY_CODE_OR_NAME_SQL, [companyId]);
  if (byCodeOrName.rows[0]?.id) return byCodeOrName.rows[0].id;

  throw new ValidationError(
    `حساب العملاء (الذمم المدينة) غير مضبوط لهذه الشركة، فمش هينفع نكمّل ${documentLabel}. ` +
      `اضبطه من: إعدادات الشركة ← الحسابات ← حساب العملاء / الذمم المدينة، وبعدها جرّب ${documentLabel} تاني.`
  );
}
