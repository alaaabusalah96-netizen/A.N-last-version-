import { withTenantTransaction } from '../db/transactionManager.js';
import { DbExecutor } from '../db/types.js';
import { ValidationError, NotFoundError } from '../http/errors.js';
import { isUuid } from '../http/validators.js';
import { defaultAuditService } from '../audit/auditService.js';
import { defaultAccountRepository } from '../accounting/accountRepository.js';
import { defaultJournalService } from '../accounting/journalService.js';
import { defaultStandardsService } from '../standards/standardsService.js';
import { DeprAsset, DeprMethod, DeprReview, RateBasis, StartConvention, isMonthEnd, monthlyChargeWithReviews, monthIndex, fullSchedule } from './depreciation.js';

const METHODS: DeprMethod[] = ['straight_line', 'declining_balance'];
const RATE_BASES: RateBasis[] = ['annual_effective', 'nominal_monthly'];
const CONVENTIONS: StartConvention[] = ['in_service_month', 'following_month', 'daily_prorata'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ASSET_COLS = `a.id, a.class_id as "classId", c.code as "classCode", c.name_ar as "classNameAr", a.asset_no as "assetNo", a.name_ar as "nameAr",
  to_char(a.acquisition_date,'YYYY-MM-DD') as "acquisitionDate", to_char(a.in_service_date,'YYYY-MM-DD') as "inServiceDate",
  a.cost::float8 as cost, a.salvage_value::float8 as "salvageValue", a.useful_life_months as "usefulLifeMonths", a.method,
  a.declining_rate::float8 as "decliningRate", a.rate_basis as "rateBasis", a.start_convention as "startConvention", a.status, a.note, a.parent_asset_id as "parentAssetId",
  (COALESCE((SELECT l.accumulated_after FROM fixed_asset_depr_lines l WHERE l.asset_id = a.id ORDER BY l.period_end DESC LIMIT 1),0)
    - COALESCE((SELECT sum(r.accumulated_removed) FROM fixed_asset_part_replacements r WHERE r.asset_id = a.id
        AND r.after_period_end IS NOT DISTINCT FROM (SELECT max(l2.period_end) FROM fixed_asset_depr_lines l2 WHERE l2.asset_id = a.id)),0))::float8 as "accumulated",
  (COALESCE((SELECT sum(i.loss) FROM fixed_asset_impairments i WHERE i.asset_id = a.id),0)
    - COALESCE((SELECT sum(v.amount) FROM fixed_asset_impairment_reversals v WHERE v.asset_id = a.id),0))::float8 as "impaired"`;
const c2 = (n: number) => Math.round(n * 100) / 100;

function validDate(s: unknown, label: string): string {
  if (typeof s !== 'string' || !DATE.test(s) || Number.isNaN(Date.parse(s + 'T00:00:00Z')) || new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) !== s)
    throw new ValidationError(`${label} غير صالح (YYYY-MM-DD)`);
  return s;
}
function money(v: unknown, label: string, allowZero: boolean): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || (allowZero ? n < 0 : n <= 0) || Math.abs(n * 100 - Math.round(n * 100)) > 1e-6 || n >= 1e13)
    throw new ValidationError(`${label} غير صالح (رقم ${allowZero ? 'غير سالب' : 'موجب'} بخانتين عشريتين)`);
  return n;
}

export class FixedAssetService {
  private async checkAccount(companyId: string, id: unknown, types: string[], label: string, tx: DbExecutor): Promise<void> {
    if (typeof id !== 'string' || !isUuid(id)) throw new ValidationError(`${label} غير صالح`);
    const a = await defaultAccountRepository.findById(companyId, id, tx);
    if (!a || !a.isActive || !a.isPostable) throw new ValidationError(`${label} غير موجود أو غير نشط أو غير صالح للترحيل`);
    if (!types.includes(a.accountType)) throw new ValidationError(`${label}: نوع الحساب غير مناسب (المطلوب ${types.join(' أو ')})`);
  }

  async listClasses(companyId: string) {
    return withTenantTransaction(companyId, async (tx) => (await tx.query<any>(
      `SELECT id, code, name_ar as "nameAr", asset_account_id as "assetAccountId", accum_depr_account_id as "accumDeprAccountId",
              depr_expense_account_id as "deprExpenseAccountId", is_active as "isActive"
         FROM fixed_asset_classes ORDER BY code`)).rows);
  }

  async createClass(companyId: string, input: any, actorId: string) {
    const code = String(input?.code ?? '').trim(); const nameAr = String(input?.nameAr ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(code)) throw new ValidationError('كود الفئة: حروف إنجليزية وأرقام و - و _ (حتى 40)');
    if (!nameAr || nameAr.length > 200) throw new ValidationError('اسم الفئة مطلوب (حتى 200 حرف)');
    return withTenantTransaction(companyId, async (tx) => {
      await this.checkAccount(companyId, input.assetAccountId, ['asset'], 'حساب الأصل', tx);
      await this.checkAccount(companyId, input.accumDeprAccountId, ['asset', 'liability'], 'حساب مجمع الإهلاك', tx);
      await this.checkAccount(companyId, input.deprExpenseAccountId, ['expense'], 'حساب مصروف الإهلاك', tx);
      if (new Set([input.assetAccountId, input.accumDeprAccountId, input.deprExpenseAccountId]).size !== 3) throw new ValidationError('الحسابات الثلاثة يجب أن تكون مختلفة');
      const dup = await tx.query(`SELECT 1 FROM fixed_asset_classes WHERE company_id = $1 AND code = $2`, [companyId, code]);
      if (dup.rows.length) throw new ValidationError('كود الفئة مستخدم');
      const r = await tx.query<any>(
        `INSERT INTO fixed_asset_classes (company_id, code, name_ar, asset_account_id, accum_depr_account_id, depr_expense_account_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id, code, name_ar as "nameAr", asset_account_id as "assetAccountId", accum_depr_account_id as "accumDeprAccountId", depr_expense_account_id as "deprExpenseAccountId", is_active as "isActive"`,
        [companyId, code, nameAr, input.assetAccountId, input.accumDeprAccountId, input.deprExpenseAccountId, actorId]);
      await defaultAuditService.record({ actorUserId: actorId, companyId, action: 'FIXED_ASSET_CLASS_CREATED', entityType: 'fixed_asset_classes', entityId: r.rows[0].id, metadata: { code } }, { executor: tx });
      return r.rows[0];
    });
  }

  async listAssets(companyId: string) {
    return withTenantTransaction(companyId, async (tx) => (await tx.query<any>(
      `SELECT ${ASSET_COLS} FROM fixed_assets a JOIN fixed_asset_classes c ON c.id = a.class_id ORDER BY a.asset_no`)).rows);
  }

  async createAsset(companyId: string, input: any, actorId: string) {
    return withTenantTransaction(companyId, (tx) => this.createAssetTx(companyId, input, actorId, tx));
  }

  private async createAssetTx(companyId: string, input: any, actorId: string, tx: DbExecutor) {
    const assetNo = String(input?.assetNo ?? '').trim(); const nameAr = String(input?.nameAr ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(assetNo)) throw new ValidationError('رقم الأصل: حروف إنجليزية وأرقام و - و _ (حتى 40)');
    if (!nameAr || nameAr.length > 250) throw new ValidationError('اسم الأصل مطلوب (حتى 250 حرف)');
    if (typeof input.classId !== 'string' || !isUuid(input.classId)) throw new ValidationError('فئة الأصل غير صالحة');
    const acq = validDate(input.acquisitionDate, 'تاريخ الاقتناء'); const svc = validDate(input.inServiceDate, 'تاريخ بدء الاستخدام');
    if (svc < acq) throw new ValidationError('تاريخ بدء الاستخدام لا يسبق تاريخ الاقتناء');
    const cost = money(input.cost, 'التكلفة', false);
    const salvage = money(input.salvageValue ?? 0, 'القيمة التخريدية', true);
    if (salvage >= cost) throw new ValidationError('القيمة التخريدية يجب أن تكون أقل من التكلفة');
    const life = input.usefulLifeMonths;
    if (!Number.isInteger(life) || life < 1 || life > 1200) throw new ValidationError('العمر الإنتاجي بالأشهر: رقم صحيح من 1 إلى 1200 (يدخله المستخدم، لا توجد قيمة افتراضية)');
    if (!CONVENTIONS.includes(input.startConvention)) throw new ValidationError('اختر متى يبدأ الإهلاك: في شهر بدء الاستخدام، أو في الشهر التالي، أو بالأيام من تاريخ بدء الاستخدام');
    const note = input.note ? String(input.note).slice(0, 2000) : null;
    {
      const cls = await tx.query<any>(`SELECT id, is_active FROM fixed_asset_classes WHERE id = $1`, [input.classId]);
      if (!cls.rows[0]) throw new NotFoundError('فئة الأصل غير موجودة');
      if (!cls.rows[0].is_active) throw new ValidationError('فئة الأصل غير نشطة');
      let method = input.method as string | undefined; let methodSource = 'input';
      if (method === undefined || method === null || method === '') {
        const el = await defaultStandardsService.resolveElection(companyId, 'ppe.depreciation_method', svc, tx);
        if (el.status !== 'ELECTED') throw new ValidationError('طريقة الإهلاك مطلوبة: أدخلها للأصل أو سجّل اختيار الشركة لطريقة الإهلاك من شاشة المعايير');
        method = el.election.electionValue; methodSource = 'election';
      }
      if (method === 'units_of_production') throw new ValidationError('طريقة وحدات الإنتاج غير متاحة بعد في النظام');
      if (!METHODS.includes(method as DeprMethod)) throw new ValidationError('طريقة الإهلاك غير معروفة: اختر القسط الثابت أو القسط المتناقص');
      let rate: number | null = null; let rateBasis: RateBasis = 'nominal_monthly';
      if (method === 'declining_balance') {
        const r = typeof input.decliningRate === 'string' ? Number(input.decliningRate) : input.decliningRate;
        if (typeof r !== 'number' || !Number.isFinite(r) || r <= 0 || r > 1) throw new ValidationError('معدل القسط المتناقص مطلوب (بين 0 و1، مثل 0.2 = 20% سنوياً) ويدخله المستخدم');
        rate = r;
        if (!RATE_BASES.includes(input.rateBasis)) throw new ValidationError('اختر أساس المعدل المتناقص: معدل سنوي فعلي (القيمة الدفترية تنخفض بالمعدل كاملاً في 12 شهراً) أو معدل شهري = المعدل ÷ 12');
        rateBasis = input.rateBasis;
      } else if (input.decliningRate !== undefined && input.decliningRate !== null) throw new ValidationError('المعدل المتناقص لا يُستخدم مع القسط الثابت');
      const back = await tx.query(`SELECT 1 FROM fixed_asset_depr_runs WHERE period_end >= $1::date`, [svc]);
      if (back.rows.length) throw new ValidationError('تاريخ بدء الاستخدام يقع في شهر رُحِّل إهلاكه بالفعل. لا يُضاف أصل بأثر رجعي على أشهر مرحَّلة');
      const dup = await tx.query(`SELECT 1 FROM fixed_assets WHERE company_id = $1 AND asset_no = $2`, [companyId, assetNo]);
      if (dup.rows.length) throw new ValidationError('رقم الأصل مستخدم');
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO fixed_assets (company_id, class_id, asset_no, name_ar, acquisition_date, in_service_date, cost, salvage_value, useful_life_months, method, declining_rate, rate_basis, start_convention, note, created_by)
         VALUES ($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [companyId, input.classId, assetNo, nameAr, acq, svc, cost, salvage, life, method, rate, rateBasis, input.startConvention, note, actorId]);
      await defaultAuditService.record({ actorUserId: actorId, companyId, action: 'FIXED_ASSET_CREATED', entityType: 'fixed_assets', entityId: ins.rows[0].id, metadata: { assetNo, method, methodSource, cost } }, { executor: tx });
      return (await tx.query<any>(`SELECT ${ASSET_COLS} FROM fixed_assets a JOIN fixed_asset_classes c ON c.id = a.class_id WHERE a.id = $1`, [ins.rows[0].id])).rows[0];
    }
  }


  async listReviews(companyId: string, assetId: string) {
    if (!isUuid(assetId)) throw new ValidationError('الأصل غير صالح');
    return withTenantTransaction(companyId, async (tx) => {
      // an id that is not an asset of this company answers like a missing object, not an empty list (OWASP IDOR)
      if (!(await tx.query<any>(`SELECT 1 FROM fixed_assets WHERE id = $1 AND company_id = $2`, [assetId, companyId])).rows[0]) throw new NotFoundError('الأصل غير موجود');
      return (await tx.query<any>(
      `SELECT id, to_char(effective_month,'YYYY-MM-DD') as "effectiveMonth", reason, opening_accumulated::float8 as "openingAccumulated",
              remaining_life_months as "remainingLifeMonths", salvage_value::float8 as "salvageValue", method, declining_rate::float8 as "decliningRate",
              rate_basis as "rateBasis", prev_remaining_life_months as "prevRemainingLifeMonths", prev_salvage_value::float8 as "prevSalvageValue", prev_method as "prevMethod", prev_declining_rate::float8 as "prevDecliningRate", prev_rate_basis as "prevRateBasis", created_at as "createdAt"
         FROM fixed_asset_reviews WHERE asset_id = $1 ORDER BY effective_month`, [assetId])).rows;
    });
  }

  /**
   * Estimate history of one asset: the original estimate (the asset row, which reviews never change) and every review in order, each with
   * old and new life, residual value, method, rate and rate basis. Old values come from the chain (the previous review, or the original),
   * so the whole history can be rebuilt from the original plus the reviews. The values stored with each review are returned too, for checking.
   */
  async listHistory(companyId: string, assetId: string) {
    if (!isUuid(assetId)) throw new ValidationError('الأصل غير صالح');
    return withTenantTransaction(companyId, async (tx) => {
      const a = (await tx.query<any>(`SELECT ${ASSET_COLS} FROM fixed_assets a JOIN fixed_asset_classes c ON c.id = a.class_id WHERE a.id = $1 FOR UPDATE OF a`, [assetId])).rows[0];
      if (!a) throw new NotFoundError('الأصل غير موجود');
      const rows = (await tx.query<any>(
        `SELECT r.id, to_char(r.effective_month,'YYYY-MM-DD') as "effectiveMonth", r.reason, r.remaining_life_months as life, r.salvage_value::float8 as salvage, r.method,
                r.declining_rate::float8 as rate, r.rate_basis as basis, r.prev_remaining_life_months as "storedPrevLife", r.prev_salvage_value::float8 as "storedPrevSalvage",
                r.prev_method as "storedPrevMethod", r.prev_declining_rate::float8 as "storedPrevRate", r.prev_rate_basis as "storedPrevBasis",
                r.created_at as "createdAt", u.username as "createdByName", ((SELECT count(*) FROM fixed_asset_impairments i WHERE i.review_id = r.id) + (SELECT count(*) FROM fixed_asset_impairment_reversals v WHERE v.review_id = r.id))::int as "fromImpairment"
           FROM fixed_asset_reviews r LEFT JOIN platform_users u ON u.id = r.created_by WHERE r.asset_id = $1 ORDER BY r.effective_month`, [assetId])).rows;
      const snap = (life: number, salvage: number, method: string, rate: number | null, basis: string | null) => ({ life, salvage, method, rate: method === 'declining_balance' ? rate : null, basis: method === 'declining_balance' ? basis : null });
      const original = snap(a.usefulLifeMonths, a.salvageValue, a.method, a.decliningRate, a.rateBasis);
      let prev: any = original;
      const revisions = rows.map((r: any) => {
        const next = snap(r.life, r.salvage, r.method, r.rate, r.basis);
        const changes: string[] = [];
        if (prev.life !== next.life) changes.push('life');
        if (prev.salvage !== next.salvage) changes.push('salvage');
        if (prev.method !== next.method) changes.push('method');
        if (prev.rate !== next.rate) changes.push('rate');
        if (prev.basis !== next.basis) changes.push('basis');
        const out = { id: r.id, effectiveMonth: r.effectiveMonth, reason: r.reason, createdAt: r.createdAt, createdByName: r.createdByName ?? null, source: r.fromImpairment > 0 ? 'impairment' : 'manual',
          old: prev, new: next, changes,
          stored: { life: r.storedPrevLife, salvage: r.storedPrevSalvage, method: r.storedPrevMethod, rate: r.storedPrevRate, basis: r.storedPrevBasis } };
        prev = next; return out;
      });
      return { assetId, original, revisions };
    });
  }

  /** Review of life, residual value or method. Applies from a month after the last posted depreciation of the asset; nothing before it changes. */
  private parseReview(assetId: string, input: any) {
    if (!isUuid(assetId)) throw new ValidationError('الأصل غير صالح');
    const eff = validDate(input?.effectiveMonth, 'شهر سريان المراجعة');
    if (!eff.endsWith('-01')) throw new ValidationError('شهر سريان المراجعة يجب أن يكون أول يوم في الشهر');
    const reason = String(input?.reason ?? '').trim();
    if (!reason) throw new ValidationError('سبب المراجعة مطلوب');
    const life = input.remainingLifeMonths;
    if (!Number.isInteger(life) || life < 1 || life > 1200) throw new ValidationError('العمر المتبقي بالأشهر: رقم صحيح من 1 إلى 1200');
    const salvage = money(input.salvageValue ?? 0, 'القيمة التخريدية', true);
    if (!METHODS.includes(input.method)) throw new ValidationError('اختر طريقة الإهلاك: القسط الثابت أو القسط المتناقص');
    let rate: number | null = null; let basis: RateBasis = 'nominal_monthly';
    if (input.method === 'declining_balance') {
      const r = typeof input.decliningRate === 'string' ? Number(input.decliningRate) : input.decliningRate;
      if (typeof r !== 'number' || !Number.isFinite(r) || r <= 0 || r > 1) throw new ValidationError('معدل القسط المتناقص مطلوب (بين 0 و1، مثل 0.2 = 20% سنوياً)');
      if (!RATE_BASES.includes(input.rateBasis)) throw new ValidationError('اختر أساس المعدل المتناقص');
      rate = r; basis = input.rateBasis;
    }
    return { eff, reason, life, salvage, method: input.method as DeprMethod, rate, basis };
  }

  async createReview(companyId: string, assetId: string, input: any, actorId: string) {
    const p = this.parseReview(assetId, input);
    return withTenantTransaction(companyId, (tx) => this.insertReviewTx(companyId, assetId, p, actorId, tx, 0));
  }

  /** extraImpairment: an impairment loss recorded in the same transaction that is not yet visible in the asset row. */
  private async insertReviewTx(companyId: string, assetId: string, p: { eff: string; reason: string; life: number; salvage: number; method: DeprMethod; rate: number | null; basis: RateBasis }, actorId: string, tx: DbExecutor, extraImpairment: number) {
    const { eff, reason, life, salvage, rate, basis } = p; const input = { method: p.method };
    {
      // Shared company lock: per-asset operations run concurrently with each other, while a
      // depreciation run (exclusive lock in postRun) still excludes every one of them.
      await tx.query(`SELECT pg_advisory_xact_lock_shared(hashtext($1))`, ['fa_depr:' + companyId]);
      const a = (await tx.query<any>(`SELECT ${ASSET_COLS} FROM fixed_assets a JOIN fixed_asset_classes c ON c.id = a.class_id WHERE a.id = $1 FOR UPDATE OF a`, [assetId])).rows[0];
      if (!a) throw new NotFoundError('الأصل غير موجود');
      if (a.status === 'disposed') throw new ValidationError('الأصل مستبعد ولا تُراجع تقديراته');
      if (a.status !== 'active') throw new ValidationError('الأصل مهلك بالكامل ولا تُراجع تقديراته');
      const lastRun = (await tx.query<{ d: string | null }>(`SELECT to_char(max(period_end),'YYYY-MM-DD') as d FROM fixed_asset_depr_lines WHERE asset_id = $1`, [assetId])).rows[0]?.d;
      const anyRun = (await tx.query<{ d: string | null }>(`SELECT to_char(max(period_end),'YYYY-MM-DD') as d FROM fixed_asset_depr_runs`)).rows[0]?.d;
      const floor = [lastRun, anyRun].filter(Boolean).sort().pop();
      if (floor && eff.slice(0, 7) <= floor.slice(0, 7)) throw new ValidationError('المراجعة تسري من شهر لم يُرحَّل إهلاكه فقط. لا يُعدَّل شهر مرحَّل (التغيير في التقدير يسري من تاريخه ولا يعدّل الماضي)');
      const prevRev = (await tx.query<any>(`SELECT 1 FROM fixed_asset_reviews WHERE asset_id = $1 AND effective_month >= $2::date`, [assetId, eff])).rows;
      if (prevRev.length) throw new ValidationError('توجد مراجعة سابقة بنفس الشهر أو بعده');
      const opening = c2(a.accumulated + a.impaired + extraImpairment);
      if (salvage >= a.cost - opening) throw new ValidationError('القيمة التخريدية يجب أن تكون أقل من القيمة الدفترية الحالية');
      const lastPrev = (await tx.query<any>(`SELECT remaining_life_months as l, salvage_value::float8 as s, method as m, declining_rate::float8 as r, rate_basis as b FROM fixed_asset_reviews WHERE asset_id = $1 ORDER BY effective_month DESC LIMIT 1`, [assetId])).rows[0];
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO fixed_asset_reviews (company_id, asset_id, effective_month, reason, opening_accumulated, remaining_life_months, salvage_value, method, declining_rate, rate_basis, prev_remaining_life_months, prev_salvage_value, prev_method, prev_declining_rate, prev_rate_basis, created_by)
         VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
        [companyId, assetId, eff, reason.slice(0, 2000), opening, life, salvage, input.method, rate, basis, lastPrev ? lastPrev.l : a.usefulLifeMonths, lastPrev ? lastPrev.s : a.salvageValue, lastPrev ? lastPrev.m : a.method, lastPrev ? lastPrev.r : (a.method === 'declining_balance' ? a.decliningRate : null), lastPrev ? lastPrev.b : (a.method === 'declining_balance' ? a.rateBasis : null), actorId]);
      await defaultAuditService.record({ actorUserId: actorId, companyId, action: 'FIXED_ASSET_REVIEWED', entityType: 'fixed_asset_reviews', entityId: ins.rows[0].id, metadata: { assetId, effectiveMonth: eff, method: input.method } }, { executor: tx });
      return { id: ins.rows[0].id, effectiveMonth: eff, openingAccumulated: opening, remainingLifeMonths: life, salvageValue: salvage, method: input.method, decliningRate: rate, rateBasis: basis,
        prevRemainingLifeMonths: lastPrev ? lastPrev.l : a.usefulLifeMonths, prevSalvageValue: lastPrev ? lastPrev.s : a.salvageValue, prevMethod: lastPrev ? lastPrev.m : a.method } as any;
    }
  }

  async listImpairments(companyId: string) {
    return withTenantTransaction(companyId, async (tx) => (await tx.query<any>(
      `SELECT i.id, a.asset_no as "assetNo", a.name_ar as "assetNameAr", to_char(i.test_date,'YYYY-MM-DD') as "testDate", i.carrying_before::float8 as "carryingBefore",
              i.recoverable_amount::float8 as "recoverableAmount", i.loss::float8 as loss, i.basis, i.journal_entry_id as "journalEntryId", i.created_at as "createdAt"
         FROM fixed_asset_impairments i JOIN fixed_assets a ON a.id = i.asset_id ORDER BY i.test_date DESC, i.created_at DESC`)).rows);
  }

  /**
   * Impairment loss (IAS 36 para 59-63, opened on ifrs.org): the company enters the recoverable amount; the loss is carrying amount less recoverable
   * amount, posted to profit or loss, and depreciation is revised for the future from a month the company enters (new remaining life and residual value).
   * Reversal of an impairment loss: see reverseImpairment.
   */
  async recordImpairment(companyId: string, assetId: string, input: any, actorId: string, isPlatformAdmin = false) {
    if (!isUuid(assetId)) throw new ValidationError('الأصل غير صالح');
    const date = validDate(input?.testDate, 'تاريخ اختبار الاضمحلال');
    const recoverable = money(input?.recoverableAmount, 'المبلغ القابل للاسترداد', true);
    const basis = String(input?.basis ?? '').trim();
    if (!basis) throw new ValidationError('أساس تقدير المبلغ القابل للاسترداد مطلوب (مثلاً: القيمة العادلة ناقص تكاليف البيع، أو قيمة الاستخدام، مع المرجع)');
    if (typeof input?.lossAccountId !== 'string' || !isUuid(input.lossAccountId)) throw new ValidationError('اختر حساب مصروف خسارة الاضمحلال');
    const p = this.parseReview(assetId, { effectiveMonth: input?.effectiveMonth, reason: 'اضمحلال: ' + basis, remainingLifeMonths: input?.remainingLifeMonths, salvageValue: input?.salvageValue, method: input?.method, decliningRate: input?.decliningRate, rateBasis: input?.rateBasis });
    return withTenantTransaction(companyId, async (tx) => {
      // Shared company lock: per-asset operations run concurrently with each other, while a
      // depreciation run (exclusive lock in postRun) still excludes every one of them.
      await tx.query(`SELECT pg_advisory_xact_lock_shared(hashtext($1))`, ['fa_depr:' + companyId]);
      const a = (await tx.query<any>(
        `SELECT ${ASSET_COLS}, c.accum_depr_account_id as "accumAccountId" FROM fixed_assets a JOIN fixed_asset_classes c ON c.id = a.class_id WHERE a.id = $1 FOR UPDATE OF a`, [assetId])).rows[0];
      if (!a) throw new NotFoundError('الأصل غير موجود');
      if (a.status !== 'active') throw new ValidationError('الاضمحلال يُسجَّل لأصل نشط (غير مستبعد وغير مهلك بالكامل)');
      if (date < a.acquisitionDate) throw new ValidationError('تاريخ الاختبار لا يسبق تاريخ الاقتناء');
      const last = (await tx.query<{ d: string | null }>(`SELECT to_char(max(period_end),'YYYY-MM-DD') as d FROM fixed_asset_depr_lines WHERE asset_id = $1`, [assetId])).rows[0]?.d;
      if (last && date < last) throw new ValidationError('تاريخ الاختبار يسبق إهلاكاً مرحَّلاً لهذا الأصل. القيمة الدفترية تُحتسب بعد آخر إهلاك مرحَّل');
      const testMonthEnd = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7), 0)).toISOString().slice(0, 10);
      const depStarted = monthIndex({ inServiceDate: a.inServiceDate, startConvention: a.startConvention }, testMonthEnd) >= 0;
      if (depStarted && (!last || last < testMonthEnd)) throw new ValidationError('رحّل إهلاك شهر تاريخ الاختبار أولاً. القيمة الدفترية تُحتسب بعد الإهلاك حتى تاريخ الاختبار (IAS 36)');
      const carrying = c2(a.cost - a.accumulated - a.impaired);
      if (recoverable >= carrying) throw new ValidationError(`لا توجد خسارة اضمحلال: المبلغ القابل للاسترداد ${recoverable.toFixed(2)} لا يقل عن القيمة الدفترية ${carrying.toFixed(2)}`);
      const loss = c2(carrying - recoverable);
      await this.checkAccount(companyId, input.lossAccountId, ['expense'], 'حساب مصروف خسارة الاضمحلال', tx);
      const rev = await this.insertReviewTx(companyId, assetId, p, actorId, tx, loss);
      const draft = await defaultJournalService.createDraftEntry(companyId, { entryDate: date, memo: `اضمحلال أصل ثابت ${a.assetNo} ${a.nameAr}`, lines: [
        { accountId: input.lossAccountId, debit: loss, credit: 0, lineMemo: 'خسارة اضمحلال أصل ثابت' },
        { accountId: a.accumAccountId, debit: 0, credit: loss, lineMemo: 'مجمع اضمحلال الأصل' }] } as any, actorId, isPlatformAdmin, tx);
      const posted = await defaultJournalService.postEntry(companyId, draft.id, actorId, isPlatformAdmin, tx);
      const jid = (posted as any).id ?? draft.id;
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO fixed_asset_impairments (company_id, asset_id, test_date, carrying_before, recoverable_amount, loss, basis, loss_account_id, journal_entry_id, review_id, created_by)
         VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [companyId, assetId, date, carrying, recoverable, loss, basis.slice(0, 2000), input.lossAccountId, jid, rev.id, actorId]);
      await defaultAuditService.record({ actorUserId: actorId, companyId, action: 'FIXED_ASSET_IMPAIRED', entityType: 'fixed_asset_impairments', entityId: ins.rows[0].id, metadata: { assetId, loss, recoverable } }, { executor: tx });
      return { id: ins.rows[0].id, journalEntryId: jid, carryingBefore: carrying, recoverableAmount: recoverable, loss };
    });
  }

  async listImpairmentReversals(companyId: string) {
    return withTenantTransaction(companyId, async (tx) => (await tx.query<any>(
      `SELECT v.id, a.asset_no as "assetNo", a.name_ar as "assetNameAr", to_char(v.test_date,'YYYY-MM-DD') as "testDate", v.carrying_before::float8 as "carryingBefore",
              v.recoverable_amount::float8 as "recoverableAmount", v.cap_carrying::float8 as "capCarrying", v.amount::float8 as amount, v.basis, v.journal_entry_id as "journalEntryId", v.created_at as "createdAt"
         FROM fixed_asset_impairment_reversals v JOIN fixed_assets a ON a.id = v.asset_id ORDER BY v.test_date DESC, v.created_at DESC`)).rows);
  }

  /**
   * Reversal of an impairment loss (IAS 36 para 110-121, AASB 136 equivalent). Allowed only when the company states that an estimate used for the
   * recoverable amount changed since the last loss (para 114), not merely the passing of time (para 116). The reversal is limited so the carrying amount
   * does not exceed what it would have been, net of depreciation, had no impairment been recognised (para 117): the cap is the cost less the accumulated
   * depreciation of the ORIGINAL schedule up to the last posted month. Profit or loss (para 119). Depreciation is revised for the future (para 121).
   * Assets whose schedule cannot be replayed safely (a manual review that is not from an impairment, part replacements) are refused, not guessed.
   * Goodwill is never reversed (para 124): the system holds no goodwill asset, and the class code of the asset is checked as well.
   */
  async reverseImpairment(companyId: string, assetId: string, input: any, actorId: string, isPlatformAdmin = false) {
    if (!isUuid(assetId)) throw new ValidationError('الأصل غير صالح');
    const date = validDate(input?.testDate, 'تاريخ تقدير الرد');
    const recoverable = money(input?.recoverableAmount, 'المبلغ القابل للاسترداد الجديد', false);
    const basis = String(input?.basis ?? '').trim();
    if (!basis) throw new ValidationError('أساس الرد مطلوب: ما التقدير الذي تغيّر منذ آخر خسارة اضمحلال (مثلاً: ارتفاع القيمة العادلة، تحسّن الأداء المتوقع، تعديل معدل الخصم لسبب غير مرور الوقت)');
    if (/^\s*(مرور\s+(ال)?وقت|تقادم|time\s+passing|unwinding)\s*$/i.test(basis)) throw new ValidationError('مرور الوقت وحده لا يبرر رد الاضمحلال. اذكر التقدير الذي تغيّر فعلاً');
    if (typeof input?.gainAccountId !== 'string' || !isUuid(input.gainAccountId)) throw new ValidationError('اختر حساب إيراد رد خسارة الاضمحلال');
    const p = this.parseReview(assetId, { effectiveMonth: input?.effectiveMonth, reason: 'رد اضمحلال: ' + basis, remainingLifeMonths: input?.remainingLifeMonths, salvageValue: input?.salvageValue, method: input?.method, decliningRate: input?.decliningRate, rateBasis: input?.rateBasis });
    return withTenantTransaction(companyId, async (tx) => {
      // Shared company lock: per-asset operations run concurrently with each other, while a
      // depreciation run (exclusive lock in postRun) still excludes every one of them.
      await tx.query(`SELECT pg_advisory_xact_lock_shared(hashtext($1))`, ['fa_depr:' + companyId]);
      const a = (await tx.query<any>(
        `SELECT ${ASSET_COLS}, c.accum_depr_account_id as "accumAccountId" FROM fixed_assets a JOIN fixed_asset_classes c ON c.id = a.class_id WHERE a.id = $1 FOR UPDATE OF a`, [assetId])).rows[0];
      if (!a) throw new NotFoundError('الأصل غير موجود');
      if (/goodwill|شهرة/i.test(String(a.classCode) + ' ' + String(a.classNameAr) + ' ' + String(a.nameAr))) throw new ValidationError('خسارة اضمحلال الشهرة لا تُرد أبداً');
      if (a.status !== 'active') throw new ValidationError('رد الاضمحلال لأصل نشط (غير مستبعد وغير مهلك بالكامل)');
      if (a.impaired <= 0) throw new ValidationError('لا توجد خسارة اضمحلال قائمة على هذا الأصل ليُرد منها شيء');
      if (date < a.acquisitionDate) throw new ValidationError('تاريخ التقدير لا يسبق تاريخ الاقتناء');
      const repl = await tx.query(`SELECT 1 FROM fixed_asset_part_replacements WHERE asset_id = $1 LIMIT 1`, [assetId]);
      if (repl.rows.length) throw new ValidationError('لهذا الأصل استبدال أجزاء. حدّ الرد غير قابل للحساب الآلي، راجع المحاسب');
      const manual = await tx.query(`SELECT 1 FROM fixed_asset_reviews r WHERE r.asset_id = $1
        AND NOT EXISTS (SELECT 1 FROM fixed_asset_impairments i WHERE i.review_id = r.id) AND NOT EXISTS (SELECT 1 FROM fixed_asset_impairment_reversals v WHERE v.review_id = r.id) LIMIT 1`, [assetId]);
      if (manual.rows.length) throw new ValidationError('لهذا الأصل مراجعة يدوية للعمر أو التخريدية غير مرتبطة باضمحلال. حدّ الرد غير قابل للحساب الآلي، راجع المحاسب');
      const last = (await tx.query<{ d: string | null }>(`SELECT to_char(max(period_end),'YYYY-MM-DD') as d FROM fixed_asset_depr_lines WHERE asset_id = $1`, [assetId])).rows[0]?.d;
      if (last && date < last) throw new ValidationError('تاريخ التقدير يسبق إهلاكاً مرحَّلاً لهذا الأصل. القيمة الدفترية تُحتسب بعد آخر إهلاك مرحَّل');
      const testMonthEnd = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7), 0)).toISOString().slice(0, 10);
      const depStarted = monthIndex({ inServiceDate: a.inServiceDate, startConvention: a.startConvention }, testMonthEnd) >= 0;
      if (depStarted && (!last || last < testMonthEnd)) throw new ValidationError('رحّل إهلاك شهر تاريخ التقدير أولاً. القيمة الدفترية تُحتسب بعد الإهلاك حتى التاريخ');
      const carrying = c2(a.cost - a.accumulated - a.impaired);
      const hyp = fullSchedule({ cost: a.cost, salvageValue: a.salvageValue, usefulLifeMonths: a.usefulLifeMonths, method: a.method, decliningRate: a.decliningRate, rateBasis: a.rateBasis, startConvention: a.startConvention, inServiceDate: a.inServiceDate } as any)
        .filter((x) => !!last && x.periodEnd <= last).reduce((m, x) => Math.max(m, x.accumulated), 0);
      const cap = c2(a.cost - hyp);
      if (recoverable <= carrying) throw new ValidationError(`لا يوجد ما يُرد: المبلغ القابل للاسترداد الجديد ${recoverable.toFixed(2)} لا يزيد على القيمة الدفترية ${carrying.toFixed(2)}`);
      if (cap <= carrying) throw new ValidationError(`القيمة الدفترية ${carrying.toFixed(2)} بلغت الحد الأقصى للرد ${cap.toFixed(2)} (القيمة التي كانت ستكون بلا اضمحلال)`);
      const target = Math.min(recoverable, cap);
      const amount = c2(target - carrying);
      const capped = recoverable > cap;
      await this.checkAccount(companyId, input.gainAccountId, ['revenue'], 'حساب إيراد رد الاضمحلال', tx);
      const rev = await this.insertReviewTx(companyId, assetId, p, actorId, tx, -amount);
      const draft = await defaultJournalService.createDraftEntry(companyId, { entryDate: date, memo: `رد اضمحلال أصل ثابت ${a.assetNo} ${a.nameAr}`, lines: [
        { accountId: a.accumAccountId, debit: amount, credit: 0, lineMemo: 'رد مجمع اضمحلال الأصل' },
        { accountId: input.gainAccountId, debit: 0, credit: amount, lineMemo: 'إيراد رد خسارة اضمحلال' }] } as any, actorId, isPlatformAdmin, tx);
      const posted = await defaultJournalService.postEntry(companyId, draft.id, actorId, isPlatformAdmin, tx);
      const jid = (posted as any).id ?? draft.id;
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO fixed_asset_impairment_reversals (company_id, asset_id, test_date, carrying_before, recoverable_amount, cap_carrying, amount, basis, gain_account_id, journal_entry_id, review_id, created_by)
         VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [companyId, assetId, date, carrying, recoverable, cap, amount, basis.slice(0, 2000), input.gainAccountId, jid, rev.id, actorId]);
      await defaultAuditService.record({ actorUserId: actorId, companyId, action: 'FIXED_ASSET_IMPAIRMENT_REVERSED', entityType: 'fixed_asset_impairment_reversals', entityId: ins.rows[0].id, metadata: { assetId, amount, cap, capped } }, { executor: tx });
      return { id: ins.rows[0].id, journalEntryId: jid, carryingBefore: carrying, capCarrying: cap, recoverableAmount: recoverable, amount, capped };
    });
  }

  async listComponents(companyId: string) {
    return withTenantTransaction(companyId, async (tx) => (await tx.query<any>(
      `SELECT k.id, k.parent_asset_id as "parentAssetId", p.asset_no as "parentAssetNo", k.component_asset_id as "componentAssetId", a.asset_no as "componentAssetNo", a.name_ar as "componentNameAr",
              k.carved_cost::float8 as "carvedCost", k.parent_cost_before::float8 as "parentCostBefore", k.reclass_journal_id as "reclassJournalId", k.note, k.created_at as "createdAt"
         FROM fixed_asset_components k JOIN fixed_assets p ON p.id = k.parent_asset_id JOIN fixed_assets a ON a.id = k.component_asset_id ORDER BY k.created_at DESC`)).rows);
  }

  /** Splits a significant part out of an asset (IAS 16: parts with different lives are depreciated separately). Only before the parent has any posted depreciation. */
  async createComponent(companyId: string, parentId: string, input: any, actorId: string, isPlatformAdmin = false) {
    if (!isUuid(parentId)) throw new ValidationError('الأصل غير صالح');
    const carved = money(input?.cost, 'تكلفة المكوّن', false);
    const note = input?.note ? String(input.note).slice(0, 2000) : null;
    return withTenantTransaction(companyId, async (tx) => {
      // Shared company lock: per-asset operations run concurrently with each other, while a
      // depreciation run (exclusive lock in postRun) still excludes every one of them.
      await tx.query(`SELECT pg_advisory_xact_lock_shared(hashtext($1))`, ['fa_depr:' + companyId]);
      const p = (await tx.query<any>(
        `SELECT ${ASSET_COLS}, c.asset_account_id as "assetAccountId" FROM fixed_assets a JOIN fixed_asset_classes c ON c.id = a.class_id WHERE a.id = $1 FOR UPDATE OF a`, [parentId])).rows[0];
      if (!p) throw new NotFoundError('الأصل غير موجود');
      if (p.parentAssetId) throw new ValidationError('هذا الأصل مكوّن بالفعل. لا تُقسَّم المكونات إلى مكونات');
      if (p.status !== 'active') throw new ValidationError('يُفصل المكوّن من أصل نشط لم يبدأ إهلاكه');
      const used = await tx.query(`SELECT 1 FROM fixed_asset_depr_lines WHERE asset_id = $1 LIMIT 1`, [parentId]);
      if (used.rows.length) throw new ValidationError('بدأ إهلاك هذا الأصل، فلا يُفصل منه مكوّن. يُفصل المكوّن قبل أول ترحيل إهلاك، وبعد ذلك يُسجَّل استبدال الجزء كأصل جديد مع استبعاد القديم');
      const reviewed = await tx.query(`SELECT 1 FROM fixed_asset_reviews WHERE asset_id = $1 LIMIT 1`, [parentId]);
      if (reviewed.rows.length) throw new ValidationError('لهذا الأصل مراجعة مسجلة، فلا يُفصل منه مكوّن');
      if (c2(p.cost - carved) <= p.salvageValue) throw new ValidationError('تكلفة المكوّن تترك الأصل الرئيسي بتكلفة لا تزيد على قيمته التخريدية');
      const comp = await this.createAssetTx(companyId, {
        ...input, cost: carved, classId: input?.classId ?? p.classId,
        acquisitionDate: input?.acquisitionDate ?? p.acquisitionDate, inServiceDate: input?.inServiceDate ?? p.inServiceDate,
      }, actorId, tx);
      const compCls = (await tx.query<any>(`SELECT asset_account_id as "assetAccountId" FROM fixed_asset_classes WHERE id = $1`, [comp.classId])).rows[0];
      let reclassId: string | null = null;
      if (compCls.assetAccountId !== p.assetAccountId) {
        const draft = await defaultJournalService.createDraftEntry(companyId, { entryDate: comp.acquisitionDate, memo: `فصل مكوّن ${comp.assetNo} من الأصل ${p.assetNo}`, lines: [
          { accountId: compCls.assetAccountId, debit: carved, credit: 0, lineMemo: 'تكلفة المكوّن في حساب فئته' },
          { accountId: p.assetAccountId, debit: 0, credit: carved, lineMemo: 'تخفيض تكلفة الأصل الرئيسي' }] } as any, actorId, isPlatformAdmin, tx);
        const posted = await defaultJournalService.postEntry(companyId, draft.id, actorId, isPlatformAdmin, tx);
        reclassId = (posted as any).id ?? draft.id;
      }
      await tx.query(`UPDATE fixed_assets SET cost = cost - $2 WHERE id = $1`, [parentId, carved]);
      await tx.query(`UPDATE fixed_assets SET parent_asset_id = $2 WHERE id = $1`, [comp.id, parentId]);
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO fixed_asset_components (company_id, parent_asset_id, component_asset_id, carved_cost, parent_cost_before, reclass_journal_id, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [companyId, parentId, comp.id, carved, p.cost, reclassId, note, actorId]);
      await defaultAuditService.record({ actorUserId: actorId, companyId, action: 'FIXED_ASSET_COMPONENT_SPLIT', entityType: 'fixed_asset_components', entityId: ins.rows[0].id, metadata: { parentId, componentId: comp.id, carved, reclass: !!reclassId } }, { executor: tx });
      return { id: ins.rows[0].id, componentAssetId: comp.id, componentAssetNo: comp.assetNo, carvedCost: carved, parentCostAfter: c2(p.cost - carved), reclassJournalId: reclassId };
    });
  }

  async listPartReplacements(companyId: string) {
    return withTenantTransaction(companyId, async (tx) => (await tx.query<any>(
      `SELECT r.id, r.asset_id as "assetId", a.asset_no as "assetNo", a.name_ar as "assetNameAr", r.new_part_asset_id as "newPartAssetId", n.asset_no as "newPartAssetNo",
              to_char(r.replacement_date,'YYYY-MM-DD') as "replacementDate", r.cost_removed::float8 as "costRemoved", r.accumulated_removed::float8 as "accumulatedRemoved",
              r.carrying_removed::float8 as "carryingRemoved", r.allocation, r.cost_basis as "costBasis", r.proceeds::float8 as proceeds, r.gain_loss::float8 as "gainLoss",
              r.replacement_cost::float8 as "replacementCost", r.journal_entry_id as "journalEntryId"
         FROM fixed_asset_part_replacements r JOIN fixed_assets a ON a.id = r.asset_id JOIN fixed_assets n ON n.id = r.new_part_asset_id ORDER BY r.replacement_date DESC, a.asset_no`)).rows);
  }

  /**
   * Replacement of a part of an asset that already depreciates (IAS 16 para 13, 68, 70). The replaced part is derecognised:
   * its cost leaves the asset and its share of accumulated depreciation is released; the difference to the proceeds (if the old
   * part is sold) is a gain or loss in profit or loss, in an account the user picks. The new part is a new asset (own class, life,
   * method) linked to the asset. The user states the original cost of the replaced part and the basis of that figure (an invoice or
   * an estimate, para 70: the cost of the replacement may be the indication). The share of accumulated depreciation is proportional
   * to cost unless the user enters it. Depreciation of the asset then continues from the reduced cost and accumulated depreciation,
   * prospectively (IAS 8.36); nothing posted is recalculated. The purchase of the new part is posted by its own document.
   * Not supported yet, and refused with a reason: assets with impairment losses or reviews, and assets that are components.
   */
  async replacePart(companyId: string, assetId: string, input: any, actorId: string, isPlatformAdmin = false) {
    if (!isUuid(assetId)) throw new ValidationError('الأصل غير صالح');
    const date = validDate(input?.replacementDate, 'تاريخ الاستبدال');
    const costRemoved = money(input?.removedCost, 'تكلفة الجزء المستبدل', false);
    const basis = String(input?.costBasis ?? '').trim();
    if (!basis) throw new ValidationError('اكتب أساس تكلفة الجزء المستبدل (فاتورة الشراء الأصلية أو تقدير مع سببه)');
    const proceeds = money(input?.proceeds ?? 0, 'قيمة بيع الجزء القديم', true);
    const note = input?.note ? String(input.note).slice(0, 2000) : null;
    const np = input?.newPart || {};
    return withTenantTransaction(companyId, async (tx) => {
      // Shared company lock: per-asset operations run concurrently with each other, while a
      // depreciation run (exclusive lock in postRun) still excludes every one of them.
      await tx.query(`SELECT pg_advisory_xact_lock_shared(hashtext($1))`, ['fa_depr:' + companyId]);
      const a = (await tx.query<any>(
        `SELECT ${ASSET_COLS}, c.asset_account_id as "assetAccountId", c.accum_depr_account_id as "accumAccountId" FROM fixed_assets a JOIN fixed_asset_classes c ON c.id = a.class_id WHERE a.id = $1 FOR UPDATE OF a`, [assetId])).rows[0];
      if (!a) throw new NotFoundError('الأصل غير موجود');
      if (a.status !== 'active') throw new ValidationError('يُستبدل جزء من أصل نشط فقط');
      if (a.parentAssetId) throw new ValidationError('هذا الأصل مكوّن. استبدل الجزء من الأصل الرئيسي أو استبعد المكوّن كاملاً');
      if (a.impaired > 0) throw new ValidationError('لهذا الأصل خسارة اضمحلال مسجلة. استبدال الأجزاء لأصل مضمحل غير مدعوم بعد، فاستبعد الأصل أو راجع المحاسب');
      const reviewed = await tx.query(`SELECT 1 FROM fixed_asset_reviews WHERE asset_id = $1 LIMIT 1`, [assetId]);
      if (reviewed.rows.length) throw new ValidationError('لهذا الأصل مراجعة مسجلة للعمر أو التخريدية. استبدال الأجزاء لأصل راجَعته غير مدعوم بعد');
      if (date < a.acquisitionDate) throw new ValidationError('تاريخ الاستبدال لا يسبق تاريخ الاقتناء');
      const last = (await tx.query<{ d: string | null }>(`SELECT to_char(max(period_end),'YYYY-MM-DD') as d FROM fixed_asset_depr_lines WHERE asset_id = $1`, [assetId])).rows[0]?.d ?? null;
      if (last && date <= last) throw new ValidationError('تاريخ الاستبدال يقع في شهر مرحَّل إهلاكه. اختر تاريخاً في شهر لم يُرحَّل إهلاكه بعد');
      const anyRun = (await tx.query<{ d: string | null }>(`SELECT to_char(max(period_end),'YYYY-MM-DD') as d FROM fixed_asset_depr_runs`)).rows[0]?.d ?? null;
      if (anyRun && date <= anyRun) throw new ValidationError('تاريخ الاستبدال يقع في شهر مرحَّل إهلاكه في الشركة. اختر تاريخاً بعده');
      if (costRemoved >= a.cost) throw new ValidationError('تكلفة الجزء المستبدل يجب أن تكون أقل من تكلفة الأصل. لاستبدال الأصل كاملاً استخدم الاستبعاد');
      if (c2(a.cost - costRemoved) <= a.salvageValue) throw new ValidationError('تكلفة الجزء تترك الأصل بتكلفة لا تزيد على قيمته التخريدية');
      const accTotal = c2(a.accumulated);
      let accRemoved: number; let allocation: 'proportional' | 'manual';
      if (input?.accumulatedRemoved === undefined || input?.accumulatedRemoved === null || input?.accumulatedRemoved === '') {
        accRemoved = c2(accTotal * costRemoved / a.cost); allocation = 'proportional';
      } else {
        accRemoved = money(input.accumulatedRemoved, 'حصة الجزء من مجمع الإهلاك', true); allocation = 'manual';
        if (accRemoved > costRemoved) throw new ValidationError('حصة الجزء من المجمع لا تزيد على تكلفته');
        if (accRemoved > accTotal) throw new ValidationError('حصة الجزء من المجمع لا تزيد على مجمع إهلاك الأصل');
      }
      const carrying = c2(costRemoved - accRemoved);
      const gainLoss = c2(proceeds - carrying);
      let proceedsAcc: string | null = null;
      if (proceeds > 0) { await this.checkAccount(companyId, input.proceedsAccountId, ['asset'], 'حساب استلام قيمة بيع الجزء', tx); proceedsAcc = input.proceedsAccountId; }
      let glAcc: string | null = null;
      if (gainLoss !== 0) {
        await this.checkAccount(companyId, input.gainLossAccountId, gainLoss > 0 ? ['revenue'] : ['expense'], gainLoss > 0 ? 'حساب ربح استبدال الجزء (حساب إيراد/ربح)' : 'حساب خسارة استبدال الجزء (حساب مصروف/خسارة)', tx);
        glAcc = input.gainLossAccountId;
      }
      const replacementCost = money(np.cost, 'تكلفة الجزء الجديد', false);
      const newPart = await this.createAssetTx(companyId, {
        ...np, cost: replacementCost, classId: np.classId ?? a.classId, acquisitionDate: np.acquisitionDate ?? date, inServiceDate: np.inServiceDate ?? date,
      }, actorId, tx);
      const jl: any[] = [];
      if (accRemoved > 0) jl.push({ accountId: a.accumAccountId, debit: accRemoved, credit: 0, lineMemo: 'إقفال حصة الجزء المستبدل من مجمع الإهلاك' });
      if (proceeds > 0) jl.push({ accountId: proceedsAcc, debit: proceeds, credit: 0, lineMemo: 'قيمة بيع الجزء القديم' });
      if (gainLoss < 0) jl.push({ accountId: glAcc, debit: -gainLoss, credit: 0, lineMemo: 'خسارة استبدال جزء من أصل' });
      jl.push({ accountId: a.assetAccountId, debit: 0, credit: costRemoved, lineMemo: 'استبعاد تكلفة الجزء المستبدل' });
      if (gainLoss > 0) jl.push({ accountId: glAcc, debit: 0, credit: gainLoss, lineMemo: 'ربح استبدال جزء من أصل' });
      const draft = await defaultJournalService.createDraftEntry(companyId, { entryDate: date, memo: `استبدال جزء من الأصل ${a.assetNo} ${a.nameAr} بالجزء ${newPart.assetNo}`, lines: jl } as any, actorId, isPlatformAdmin, tx);
      const posted = await defaultJournalService.postEntry(companyId, draft.id, actorId, isPlatformAdmin, tx);
      const jid = (posted as any).id ?? draft.id;
      await tx.query(`UPDATE fixed_assets SET cost = cost - $2 WHERE id = $1`, [assetId, costRemoved]);
      await tx.query(`UPDATE fixed_assets SET parent_asset_id = $2 WHERE id = $1`, [newPart.id, assetId]);
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO fixed_asset_part_replacements (company_id, asset_id, new_part_asset_id, replacement_date, after_period_end, cost_removed, accumulated_removed, carrying_removed, allocation, cost_basis, proceeds, gain_loss, replacement_cost, journal_entry_id, note, created_by)
         VALUES ($1,$2,$3,$4::date,$5::date,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
        [companyId, assetId, newPart.id, date, last, costRemoved, accRemoved, carrying, allocation, basis.slice(0, 2000), proceeds, gainLoss, replacementCost, jid, note, actorId]);
      await defaultAuditService.record({ actorUserId: actorId, companyId, action: 'FIXED_ASSET_PART_REPLACED', entityType: 'fixed_asset_part_replacements', entityId: ins.rows[0].id, metadata: { assetId, newPartAssetId: newPart.id, costRemoved, accRemoved, gainLoss } }, { executor: tx });
      return { id: ins.rows[0].id, journalEntryId: jid, newPartAssetId: newPart.id, newPartAssetNo: newPart.assetNo, costRemoved, accumulatedRemoved: accRemoved, carryingRemoved: carrying, gainLoss, allocation, parentCostAfter: c2(a.cost - costRemoved) };
    });
  }

  async listDisposals(companyId: string) {
    return withTenantTransaction(companyId, async (tx) => (await tx.query<any>(
      `SELECT d.id, d.asset_id as "assetId", a.asset_no as "assetNo", a.name_ar as "assetNameAr", to_char(d.disposal_date,'YYYY-MM-DD') as "disposalDate",
              d.disposal_type as "disposalType", d.proceeds::float8 as proceeds, d.cost::float8 as cost, d.accumulated_depreciation::float8 as "accumulatedDepreciation",
              d.carrying_amount::float8 as "carryingAmount", d.gain_loss::float8 as "gainLoss", d.journal_entry_id as "journalEntryId"
         FROM fixed_asset_disposals d JOIN fixed_assets a ON a.id = d.asset_id ORDER BY d.disposal_date DESC, a.asset_no`)).rows);
  }

  /**
   * Disposal, sale or scrapping (IAS 16 para 67-72): the asset is derecognised, the difference between net proceeds and the
   * carrying amount goes to profit or loss (not revenue), and the date is the date control passes. Depreciation of the month
   * of disposal must already be posted (the full month is charged, stated on the screen); the gain or loss account is chosen by the user.
   */
  async disposeAsset(companyId: string, assetId: string, input: any, actorId: string, isPlatformAdmin = false) {
    if (!isUuid(assetId)) throw new ValidationError('الأصل غير صالح');
    const date = validDate(input?.disposalDate, 'تاريخ الاستبعاد');
    const type = String(input?.disposalType ?? '');
    if (!['sale', 'scrap', 'donation'].includes(type)) throw new ValidationError('اختر نوع الاستبعاد: بيع أو إتلاف أو إهداء');
    const proceeds = money(input.proceeds ?? 0, 'قيمة البيع', true);
    if (type === 'sale' && proceeds <= 0) throw new ValidationError('البيع يحتاج قيمة بيع أكبر من صفر');
    if (type !== 'sale' && proceeds > 0) throw new ValidationError('الإتلاف والإهداء بدون قيمة بيع. استخدم البيع إذا استلمت مقابلاً');
    const note = input.note ? String(input.note).slice(0, 2000) : null;
    return withTenantTransaction(companyId, async (tx) => {
      // Shared company lock: per-asset operations run concurrently with each other, while a
      // depreciation run (exclusive lock in postRun) still excludes every one of them.
      await tx.query(`SELECT pg_advisory_xact_lock_shared(hashtext($1))`, ['fa_depr:' + companyId]);
      const a = (await tx.query<any>(
        `SELECT ${ASSET_COLS}, c.asset_account_id as "assetAccountId", c.accum_depr_account_id as "accumAccountId" FROM fixed_assets a JOIN fixed_asset_classes c ON c.id = a.class_id WHERE a.id = $1 FOR UPDATE OF a`, [assetId])).rows[0];
      if (!a) throw new NotFoundError('الأصل غير موجود');
      if (a.status === 'disposed') throw new ValidationError('الأصل مستبعد من قبل');
      const kids = await tx.query(`SELECT 1 FROM fixed_assets WHERE parent_asset_id = $1 AND status <> 'disposed' LIMIT 1`, [assetId]);
      if (kids.rows.length) throw new ValidationError('لهذا الأصل مكونات لم تُستبعد. استبعد المكونات أولاً');
      if (date < a.acquisitionDate) throw new ValidationError('تاريخ الاستبعاد لا يسبق تاريخ الاقتناء');
      const monthEnd = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7), 0)).toISOString().slice(0, 10);
      const last = (await tx.query<{ d: string | null }>(`SELECT to_char(max(period_end),'YYYY-MM-DD') as d FROM fixed_asset_depr_lines WHERE asset_id = $1`, [assetId])).rows[0]?.d;
      const started = monthIndex({ inServiceDate: a.inServiceDate, startConvention: a.startConvention }, monthEnd) >= 0;
      if (a.status === 'fully_depreciated') { if (last && last > monthEnd) throw new ValidationError('تاريخ الاستبعاد يسبق إهلاكاً مرحَّلاً لهذا الأصل'); }
      else if (started) { if (last !== monthEnd) throw new ValidationError(last && last > monthEnd ? 'تاريخ الاستبعاد يسبق إهلاكاً مرحَّلاً لهذا الأصل' : 'رحّل إهلاك شهر الاستبعاد أولاً. يُحتسب الإهلاك حتى نهاية شهر الاستبعاد'); }
      else if (a.accumulated > 0) throw new ValidationError('تاريخ الاستبعاد يسبق إهلاكاً مرحَّلاً لهذا الأصل');
      const accumulated = c2((a.accumulated as number) + (a.impaired as number)); const carrying = c2(a.cost - accumulated);
      let proceedsAcc: string | null = null;
      if (proceeds > 0) { await this.checkAccount(companyId, input.proceedsAccountId, ['asset'], 'حساب استلام قيمة البيع', tx); proceedsAcc = input.proceedsAccountId; }
      const gainLoss = c2(proceeds - carrying);
      let glAcc: string | null = null;
      if (gainLoss !== 0) {
        await this.checkAccount(companyId, input.gainLossAccountId, gainLoss > 0 ? ['revenue'] : ['expense'], gainLoss > 0 ? 'حساب ربح الاستبعاد (حساب إيراد/ربح)' : 'حساب خسارة الاستبعاد (حساب مصروف/خسارة)', tx); glAcc = input.gainLossAccountId;
      }
      const jl: any[] = [];
      if (accumulated > 0) jl.push({ accountId: a.accumAccountId, debit: accumulated, credit: 0, lineMemo: 'إقفال مجمع إهلاك الأصل المستبعد' });
      if (proceeds > 0) jl.push({ accountId: proceedsAcc, debit: proceeds, credit: 0, lineMemo: 'قيمة بيع أصل ثابت' });
      if (gainLoss < 0) jl.push({ accountId: glAcc, debit: -gainLoss, credit: 0, lineMemo: 'خسارة استبعاد أصل ثابت' });
      jl.push({ accountId: a.assetAccountId, debit: 0, credit: a.cost, lineMemo: 'استبعاد تكلفة الأصل' });
      if (gainLoss > 0) jl.push({ accountId: glAcc, debit: 0, credit: gainLoss, lineMemo: 'ربح استبعاد أصل ثابت' });
      const draft = await defaultJournalService.createDraftEntry(companyId, { entryDate: date, memo: `استبعاد أصل ثابت ${a.assetNo} ${a.nameAr}`, lines: jl } as any, actorId, isPlatformAdmin, tx);
      const posted = await defaultJournalService.postEntry(companyId, draft.id, actorId, isPlatformAdmin, tx);
      const jid = (posted as any).id ?? draft.id;
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO fixed_asset_disposals (company_id, asset_id, disposal_date, disposal_type, proceeds, cost, accumulated_depreciation, carrying_amount, gain_loss, proceeds_account_id, gain_loss_account_id, journal_entry_id, note, created_by)
         VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [companyId, assetId, date, type, proceeds, a.cost, accumulated, carrying, gainLoss, proceedsAcc, glAcc, jid, note, actorId]);
      await tx.query(`UPDATE fixed_assets SET status = 'disposed' WHERE id = $1`, [assetId]);
      await defaultAuditService.record({ actorUserId: actorId, companyId, action: 'FIXED_ASSET_DISPOSED', entityType: 'fixed_asset_disposals', entityId: ins.rows[0].id, metadata: { assetId, type, proceeds, gainLoss } }, { executor: tx });
      return { id: ins.rows[0].id, journalEntryId: jid, disposalDate: date, proceeds, carryingAmount: carrying, gainLoss };
    });
  }

  private async compute(companyId: string, periodEnd: string, tx: DbExecutor) {
    validDate(periodEnd, 'نهاية الفترة');
    if (!isMonthEnd(periodEnd)) throw new ValidationError('نهاية الفترة يجب أن تكون آخر يوم في الشهر');
    const assets = (await tx.query<any>(
      `SELECT ${ASSET_COLS}, c.asset_account_id as "assetAccountId", c.accum_depr_account_id as "accumAccountId", c.depr_expense_account_id as "expenseAccountId"
         FROM fixed_assets a JOIN fixed_asset_classes c ON c.id = a.class_id WHERE a.status = 'active' ORDER BY a.asset_no`)).rows;
    const revRows = (await tx.query<any>(`SELECT asset_id as "assetId", to_char(effective_month,'YYYY-MM-DD') as "effectiveMonth", opening_accumulated::float8 as "openingAccumulated", remaining_life_months as "remainingLifeMonths", salvage_value::float8 as "salvageValue", method, declining_rate::float8 as "decliningRate", rate_basis as "rateBasis" FROM fixed_asset_reviews`)).rows;
    const lines: Array<{ assetId: string; assetNo: string; classId: string; expenseAccountId: string; accumAccountId: string; amount: number; accumulatedAfter: number }> = [];
    for (const a of assets) {
      const da: DeprAsset = { cost: a.cost, salvageValue: a.salvageValue, usefulLifeMonths: a.usefulLifeMonths, method: a.method, decliningRate: a.decliningRate, rateBasis: a.rateBasis, startConvention: a.startConvention, inServiceDate: a.inServiceDate };
      if (monthIndex(da, periodEnd) < 0) continue;
      const amount = monthlyChargeWithReviews(da, revRows.filter((x: any) => x.assetId === a.id) as DeprReview[], periodEnd, c2(a.accumulated + a.impaired));
      if (amount > 0) lines.push({ assetId: a.id, assetNo: a.assetNo, classId: a.classId, expenseAccountId: a.expenseAccountId, accumAccountId: a.accumAccountId, amount, accumulatedAfter: c2(a.accumulated + amount) });
    }
    return lines;
  }

  /** Earlier month-ends that still have chargeable assets but no posted run block a later month. */
  private async assertNoGap(periodEnd: string, tx: DbExecutor): Promise<void> {
    const first = (await tx.query<{ d: string | null }>(`SELECT to_char(min(in_service_date),'YYYY-MM-DD') as d FROM fixed_assets WHERE status = 'active'`)).rows[0]?.d;
    const last = (await tx.query<{ d: string | null }>(`SELECT to_char(max(period_end),'YYYY-MM-DD') as d FROM fixed_asset_depr_runs`)).rows[0]?.d;
    if (!first) return;
    // the month right after the last posted run (or the first in-service month when none) must be the one being posted, unless nothing was chargeable
    const startFrom = last ? new Date(Date.UTC(+last.slice(0, 4), +last.slice(5, 7), 1)) : new Date(Date.UTC(+first.slice(0, 4), +first.slice(5, 7) - 1, 1));
    const target = new Date(Date.UTC(+periodEnd.slice(0, 4), +periodEnd.slice(5, 7) - 1, 1));
    for (let d = startFrom; d < target; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
      const pe = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
      const pending = await this.compute('', pe, tx).catch(() => []);
      if (pending.length) throw new ValidationError(`يوجد شهر سابق لم يُرحَّل إهلاكه: ${pe.slice(0, 7)}. رحّل الأشهر بالترتيب`);
    }
  }

  async preview(companyId: string, periodEnd: string) {
    return withTenantTransaction(companyId, async (tx) => {
      validDate(periodEnd, 'نهاية الفترة');
      if (!isMonthEnd(periodEnd)) throw new ValidationError('نهاية الفترة يجب أن تكون آخر يوم في الشهر');
      const posted = (await tx.query<{ id: string; total: number }>(`SELECT id, total_amount::float8 as total FROM fixed_asset_depr_runs WHERE period_end = $1::date`, [periodEnd])).rows[0];
      if (posted) {
        // A month already posted shows what was posted, never a new calculation on top of it.
        const lines = (await tx.query<any>(
          `SELECT l.asset_id as "assetId", a.asset_no as "assetNo", a.class_id as "classId", l.amount::float8 as amount, l.accumulated_after::float8 as "accumulatedAfter"
             FROM fixed_asset_depr_lines l JOIN fixed_assets a ON a.id = l.asset_id WHERE l.run_id = $1 ORDER BY a.asset_no`, [posted.id])).rows;
        return { periodEnd, alreadyPosted: true, total: posted.total, lines };
      }
      const lines = await this.compute(companyId, periodEnd, tx);
      return { periodEnd, alreadyPosted: false, total: c2(lines.reduce((s, l) => s + l.amount, 0)), lines };
    });
  }

  async listRuns(companyId: string) {
    return withTenantTransaction(companyId, async (tx) => (await tx.query<any>(
      `SELECT id, to_char(period_end,'YYYY-MM-DD') as "periodEnd", journal_entry_id as "journalEntryId", total_amount::float8 as "totalAmount", created_at as "createdAt"
         FROM fixed_asset_depr_runs ORDER BY period_end DESC`)).rows);
  }

  async postRun(companyId: string, periodEnd: string, actorId: string, isPlatformAdmin = false) {
    return withTenantTransaction(companyId, async (tx) => {
      validDate(periodEnd, 'نهاية الفترة');
      if (!isMonthEnd(periodEnd)) throw new ValidationError('نهاية الفترة يجب أن تكون آخر يوم في الشهر');
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, ['fa_depr:' + companyId]);
      const exists = await tx.query(`SELECT 1 FROM fixed_asset_depr_runs WHERE period_end = $1::date`, [periodEnd]);
      if (exists.rows.length) throw new ValidationError('تم ترحيل إهلاك هذا الشهر من قبل');
      await this.assertNoGap(periodEnd, tx);
      const lines = await this.compute(companyId, periodEnd, tx);
      if (!lines.length) throw new ValidationError('لا يوجد إهلاك مستحق لهذا الشهر');
      const byClass = new Map<string, { exp: string; acc: string; amount: number }>();
      for (const l of lines) {
        const g = byClass.get(l.classId) || { exp: l.expenseAccountId, acc: l.accumAccountId, amount: 0 };
        g.amount = c2(g.amount + l.amount); byClass.set(l.classId, g);
      }
      const jl: any[] = [];
      for (const g of byClass.values()) {
        jl.push({ accountId: g.exp, debit: g.amount, credit: 0, lineMemo: 'إهلاك الأصول الثابتة' });
        jl.push({ accountId: g.acc, debit: 0, credit: g.amount, lineMemo: 'مجمع إهلاك الأصول الثابتة' });
      }
      const total = c2(lines.reduce((s, l) => s + l.amount, 0));
      const draft = await defaultJournalService.createDraftEntry(companyId, { entryDate: periodEnd, memo: `إهلاك الأصول الثابتة عن شهر ${periodEnd.slice(0, 7)}`, lines: jl } as any, actorId, isPlatformAdmin, tx);
      const posted = await defaultJournalService.postEntry(companyId, draft.id, actorId, isPlatformAdmin, tx);
      const run = await tx.query<{ id: string }>(
        `INSERT INTO fixed_asset_depr_runs (company_id, period_end, journal_entry_id, total_amount, created_by) VALUES ($1,$2::date,$3,$4,$5) RETURNING id`,
        [companyId, periodEnd, (posted as any).id ?? draft.id, total, actorId]);
      for (const l of lines) {
        await tx.query(`INSERT INTO fixed_asset_depr_lines (company_id, run_id, asset_id, period_end, amount, accumulated_after) VALUES ($1,$2,$3,$4::date,$5,$6)`,
          [companyId, run.rows[0].id, l.assetId, periodEnd, l.amount, l.accumulatedAfter]);
        const a = (await tx.query<any>(`SELECT cost::float8 as cost, salvage_value::float8 as s, (COALESCE((SELECT sum(i.loss) FROM fixed_asset_impairments i WHERE i.asset_id = fixed_assets.id),0) - COALESCE((SELECT sum(v.amount) FROM fixed_asset_impairment_reversals v WHERE v.asset_id = fixed_assets.id),0))::float8 as imp FROM fixed_assets WHERE id = $1`, [l.assetId])).rows[0];
        if (c2(a.cost - a.s - l.accumulatedAfter - a.imp) <= 0) await tx.query(`UPDATE fixed_assets SET status = 'fully_depreciated' WHERE id = $1`, [l.assetId]);
      }
      await defaultAuditService.record({ actorUserId: actorId, companyId, action: 'FIXED_ASSET_DEPRECIATION_POSTED', entityType: 'fixed_asset_depr_runs', entityId: run.rows[0].id, metadata: { periodEnd, total, assets: lines.length } }, { executor: tx });
      return { runId: run.rows[0].id, journalEntryId: (posted as any).id ?? draft.id, periodEnd, total, lines };
    });
  }
}
export const defaultFixedAssetService = new FixedAssetService();
