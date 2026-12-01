import { withTenantTransaction } from '../db/transactionManager.js';
import { DbExecutor } from '../db/types.js';
import { ConflictError, NotFoundError, ValidationError } from '../http/errors.js';
import { toDecimal } from '../lib/numeric.js';

export interface TaxCode {
  id: string;
  companyId: string;
  code: string;
  nameAr: string;
  rate: number;
  isActive: boolean;
}

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const CODE_RE = /^[A-Za-z0-9_-]{1,30}$/;

function mapRow(r: any): TaxCode {
  return { id: r.id, companyId: r.company_id, code: r.code, nameAr: r.name_ar, rate: Number(toDecimal(r.rate ?? 0, 2)), isActive: Boolean(r.is_active) };
}

export class TaxCodeService {
  async list(companyId: string, customExecutor?: DbExecutor): Promise<TaxCode[]> {
    if (!companyId) throw new ValidationError('companyId is required');
    const run = async (ex: DbExecutor) => {
      const res = await ex.query<any>(
        `SELECT id, company_id, code, name_ar, rate, is_active FROM tax_codes WHERE company_id = $1 ORDER BY code ASC`,
        [companyId]
      );
      return res.rows.map(mapRow);
    };
    return customExecutor ? run(customExecutor) : withTenantTransaction(companyId, run);
  }

  async create(
    companyId: string,
    input: { code?: string; nameAr?: string; rate?: number },
    customExecutor?: DbExecutor
  ): Promise<TaxCode> {
    if (!companyId) throw new ValidationError('companyId is required');
    const code = (typeof input.code === 'string' ? input.code : '').trim().toUpperCase();
    const nameAr = (typeof input.nameAr === 'string' ? input.nameAr : '').trim();
    if (!CODE_RE.test(code)) throw new ValidationError('رمز الضريبة يجب أن يكون حروفا أو أرقاما إنجليزية (حتى 30 حرفا)');
    if (!nameAr) throw new ValidationError('اسم رمز الضريبة مطلوب');
    if (typeof input.rate !== 'number' || !Number.isFinite(input.rate) || input.rate < 0 || input.rate > 100) {
      throw new ValidationError('نسبة الضريبة يجب أن تكون بين 0 و 100');
    }
    const run = async (ex: DbExecutor) => {
      const dup = await ex.query<any>(`SELECT 1 FROM tax_codes WHERE company_id = $1 AND code = $2`, [companyId, code]);
      if (dup.rows.length > 0) throw new ConflictError('رمز الضريبة مستخدم من قبل');
      const res = await ex.query<any>(
        `INSERT INTO tax_codes (company_id, code, name_ar, rate) VALUES ($1, $2, $3, $4)
         RETURNING id, company_id, code, name_ar, rate, is_active`,
        [companyId, code, nameAr, input.rate]
      );
      return mapRow(res.rows[0]);
    };
    return customExecutor ? run(customExecutor) : withTenantTransaction(companyId, run);
  }

  async setActive(companyId: string, id: string, isActive: boolean, customExecutor?: DbExecutor): Promise<TaxCode> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!id || !isUuid(id)) throw new ValidationError('معرف رمز الضريبة غير صالح');
    if (typeof isActive !== 'boolean') throw new ValidationError('حالة التفعيل غير صالحة');
    const run = async (ex: DbExecutor) => {
      const res = await ex.query<any>(
        `UPDATE tax_codes SET is_active = $3, updated_at = now() WHERE company_id = $1 AND id = $2
         RETURNING id, company_id, code, name_ar, rate, is_active`,
        [companyId, id, isActive]
      );
      if (res.rows.length === 0) throw new NotFoundError('رمز الضريبة غير موجود');
      return mapRow(res.rows[0]);
    };
    return customExecutor ? run(customExecutor) : withTenantTransaction(companyId, run);
  }
}

export const defaultTaxCodeService = new TaxCodeService();
