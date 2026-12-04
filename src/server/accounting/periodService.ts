import { defaultPeriodRepository, PeriodRepository } from './periodRepository.js';
import { defaultAuditService, AuditService } from '../audit/auditService.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { ValidationError, NotFoundError } from '../http/errors.js';
import { assertValidCalendarDate } from '../lib/calendarDate.js';
import { AccountingPeriod, CreatePeriodInput } from './periodTypes.js';
import { DbExecutor } from '../db/types.js';

export class PeriodService {
  constructor(
    private periodRepo: PeriodRepository = defaultPeriodRepository,
    private auditService: AuditService = defaultAuditService
  ) {}

  /**
   * List all accounting periods for a given company.
   */
  async listPeriods(companyId: string): Promise<AccountingPeriod[]> {
    if (!companyId || typeof companyId !== 'string') {
      throw new ValidationError('companyId is required');
    }
    return await this.periodRepo.listByCompany(companyId);
  }

  /**
   * Create a new accounting period.
   * Validates non-empty code, valid start/end dates, start <= end, and no overlapping dates for the company.
   */
  async createPeriod(
    companyId: string,
    input: CreatePeriodInput,
    actorId?: string
  ): Promise<AccountingPeriod> {
    if (!companyId || typeof companyId !== 'string') {
      throw new ValidationError('companyId is required');
    }

    if (!input.code || typeof input.code !== 'string' || input.code.trim().length === 0) {
      throw new ValidationError('رمز الفترة المحاسبية مطلوب (كود الفترة)');
    }

    const startDate = assertValidCalendarDate(input.startDate, 'تاريخ بداية الفترة');
    const endDate = assertValidCalendarDate(input.endDate, 'تاريخ نهاية الفترة');

    if (startDate > endDate) {
      throw new ValidationError('تاريخ بداية الفترة يجب أن يكون قبل أو يساوي تاريخ نهاية الفترة');
    }

    // Check for existing code in this company
    const existing = await this.periodRepo.findByCode(companyId, input.code);
    if (existing) {
      throw new ValidationError(`رمز الفترة (${input.code.trim()}) مستخدم مسبقاً لهذه الشركة`);
    }

    // A. Overlap check: Reject when date range overlaps an existing period for the same company_id
    const overlapping = await this.periodRepo.findOverlapping(
      companyId,
      startDate,
      endDate
    );
    if (overlapping) {
      throw new ValidationError(
        `تتعارض تواريخ الفترة الجديدة (${startDate} إلى ${endDate}) مع فترة محاسبية قائمة (${overlapping.code}: من ${overlapping.startDate} إلى ${overlapping.endDate}). لا يمكن تداخل الفترات المالية لنفس الشركة.`
      );
    }

    const period = await this.periodRepo.create(companyId, {
      code: input.code.trim(),
      startDate,
      endDate,
    });

    await this.auditService.record({
      actorUserId: actorId || null,
      companyId,
      action: 'PERIOD_CREATE',
      entityType: 'accounting_period',
      entityId: period.id,
      metadata: {
        code: period.code,
        startDate: period.startDate,
        endDate: period.endDate,
      },
    });

    return period;
  }

  /**
   * Close an open accounting period.
   * Locks target period row (FOR UPDATE) inside tenant transaction so close and post cannot race.
   */
  async closePeriod(
    companyId: string,
    periodId: string,
    actorId?: string
  ): Promise<AccountingPeriod> {
    if (!companyId || !periodId) {
      throw new ValidationError('companyId and periodId are required');
    }

    return await withTenantTransaction(companyId, async (tx) => {
      const existing = await this.periodRepo.findByIdForUpdate(companyId, periodId, tx);
      if (!existing) {
        throw new NotFoundError('الفترة المحاسبية غير موجودة');
      }

      if (existing.isClosed) {
        throw new ValidationError(`الفترة المحاسبية (${existing.code}) مغلقة بالفعل`);
      }

      // 7ب: a period cannot be closed over drafts. A draft dated inside a closed period can never be
      // posted afterwards - the period guard refuses it - so the only way out would be cancelling it.
      // The close names exactly what is still open instead of closing silently over it.
      const openDrafts = await this.countOpenDraftsInPeriod(companyId, existing.startDate, existing.endDate, tx);
      if (openDrafts.length > 0) {
        const detail = openDrafts.map((d) => `${d.labelAr}: ${d.count}`).join('، ');
        throw new ValidationError(
          `لا يمكن إقفال الفترة (${existing.code}) وفيها مسودات غير مرحّلة بتاريخ داخل الفترة (${detail}). رحّل هذه المسودات أو ألغِها أولاً: أي مسودة بتاريخ داخل فترة مقفولة لا يمكن ترحيلها بعد الإقفال.`
        );
      }

      const updated = await this.periodRepo.setClosed(companyId, periodId, true, actorId, tx);
      if (!updated) {
        throw new NotFoundError('تعذر إغلاق الفترة المحاسبية');
      }

      await this.auditService.record({
        actorUserId: actorId || null,
        companyId,
        action: 'PERIOD_CLOSE',
        entityType: 'accounting_period',
        entityId: updated.id,
        metadata: {
          code: updated.code,
        },
      });

      return updated;
    });
  }


  /**
   * 7ب: counts the drafts dated inside a period, by document type. One query over every document that can
   * sit as a draft with a date of its own, so a new document type is added here once and shows up in the
   * close refusal automatically. A purchase GRN has no document date (its date is decided at posting), so
   * it cannot be placed inside a period and is not part of this list.
   */
  private async countOpenDraftsInPeriod(
    companyId: string,
    startDate: string,
    endDate: string,
    tx: DbExecutor
  ): Promise<Array<{ labelAr: string; count: number }>> {
    const labels: Record<string, string> = {
      sales_invoice: 'فواتير مبيعات',
      sales_delivery: 'أذون تسليم',
      sales_return: 'مرتجعات مبيعات',
      sales_collection: 'سندات تحصيل',
      supplier_invoice: 'فواتير موردين',
      purchase_return: 'مرتجعات مشتريات',
      cash_payment: 'أذون صرف نقدية',
      cash_receipt: 'أذون قبض نقدية',
      journal_entry: 'قيود يومية',
      stocktake: 'جرد مخزون',
    };
    const res = await tx.query<{ docType: string; count: string }>(
      `WITH drafts AS (
         SELECT 'sales_invoice' AS doc_type FROM sales_invoices
          WHERE company_id = $1 AND status = 'draft' AND invoice_date BETWEEN $2::date AND $3::date
         UNION ALL
         SELECT 'sales_delivery' FROM sales_delivery_notes
          WHERE company_id = $1 AND status = 'draft' AND delivery_date BETWEEN $2::date AND $3::date
         UNION ALL
         SELECT 'sales_return' FROM sales_returns
          WHERE company_id = $1 AND status = 'draft' AND return_date BETWEEN $2::date AND $3::date
         UNION ALL
         SELECT 'sales_collection' FROM sales_collections
          WHERE company_id = $1 AND status = 'draft' AND collection_date BETWEEN $2::date AND $3::date
         UNION ALL
         SELECT 'supplier_invoice' FROM purch_supplier_invoices
          WHERE company_id = $1 AND status = 'draft' AND invoice_date BETWEEN $2::date AND $3::date
         UNION ALL
         SELECT 'purchase_return' FROM purch_returns
          WHERE company_id = $1 AND status = 'draft' AND return_date BETWEEN $2::date AND $3::date
         UNION ALL
         SELECT 'cash_payment' FROM cash_payment_vouchers
          WHERE company_id = $1 AND status = 'draft' AND voucher_date BETWEEN $2::date AND $3::date
         UNION ALL
         SELECT 'cash_receipt' FROM cash_receipt_vouchers
          WHERE company_id = $1 AND status = 'draft' AND voucher_date BETWEEN $2::date AND $3::date
         UNION ALL
         SELECT 'journal_entry' FROM journal_entries
          WHERE company_id = $1 AND status = 'draft' AND entry_date BETWEEN $2::date AND $3::date
         UNION ALL
         SELECT 'stocktake' FROM inv_stocktakes
          WHERE company_id = $1 AND status = 'counting' AND count_date BETWEEN $2::date AND $3::date
       )
       SELECT doc_type AS "docType", count(*)::text AS count FROM drafts GROUP BY doc_type ORDER BY doc_type`,
      [companyId, startDate, endDate]
    );
    return res.rows.map((row) => ({
      labelAr: labels[row.docType] || row.docType,
      count: Number(row.count) || 0,
    }));
  }

  /**
   * Reopen a closed accounting period.
   * Locks target period row (FOR UPDATE) inside tenant transaction.
   */
  async reopenPeriod(
    companyId: string,
    periodId: string,
    actorId?: string
  ): Promise<AccountingPeriod> {
    if (!companyId || !periodId) {
      throw new ValidationError('companyId and periodId are required');
    }

    return await withTenantTransaction(companyId, async (tx) => {
      const existing = await this.periodRepo.findByIdForUpdate(companyId, periodId, tx);
      if (!existing) {
        throw new NotFoundError('الفترة المحاسبية غير موجودة');
      }

      if (!existing.isClosed) {
        throw new ValidationError(`الفترة المحاسبية (${existing.code}) مفتوحة بالفعل`);
      }

      const closedYearRes = await tx.query<{ fiscal_year_code: string }>(
        `SELECT fiscal_year_code
         FROM fin_fiscal_year_closes
         WHERE company_id = $1 AND start_date <= $3::date AND end_date >= $2::date
         LIMIT 1`,
        [companyId, existing.startDate, existing.endDate]
      );
      if (closedYearRes.rows.length > 0) {
        throw new ValidationError(
          `لا يمكن إعادة فتح الفترة (${existing.code}) لأنها ضمن سنة مالية مقفلة (${closedYearRes.rows[0].fiscal_year_code}). ` +
            'إعادة الفتح بعد إقفال السنة تُخلّ بقيد الإقفال والأرصدة؛ يلزم إلغاء إقفال السنة أولاً بصلاحية خاصة مع عكس قيد الإقفال.'
        );
      }

      const updated = await this.periodRepo.setClosed(companyId, periodId, false, actorId, tx);
      if (!updated) {
        throw new NotFoundError('تعذر إعادة فتح الفترة المحاسبية');
      }

      await this.auditService.record({
        actorUserId: actorId || null,
        companyId,
        action: 'PERIOD_REOPEN',
        entityType: 'accounting_period',
        entityId: updated.id,
        metadata: {
          code: updated.code,
        },
      });

      return updated;
    });
  }
}

export const defaultPeriodService = new PeriodService();

/**
 * Refuses a stock or valuation movement dated inside a closed accounting period.
 *
 * A movement that leaves a closed period can never be invoiced afterwards (the invoice entry
 * would land in that same closed period and be refused), which would strand the stock
 * permanently. Every path that moves stock or valuation calls this first. When no period covers
 * the date nothing is refused: the period rules are then enforced by the journal entry itself.
 */
export async function assertOpenPeriodForDate(
  companyId: string,
  entryDate: string | null | undefined,
  tx: DbExecutor
): Promise<void> {
  if (!entryDate) return;
  // Read-only on purpose: this guard must not take a row lock. The journal entry posting keeps
  // its own FOR UPDATE lock, so adding a second lock here would only create contention.
  const res = await tx.query<{ code: string; isClosed: boolean }>(
    `SELECT code, is_closed as "isClosed"
       FROM accounting_periods
      WHERE company_id = $1 AND start_date <= $2::date AND end_date >= $2::date
      ORDER BY is_closed ASC, created_at DESC
      LIMIT 1`,
    [companyId, entryDate]
  );
  const period = res.rows[0];
  // 7: a date outside every period is refused, not waved through. A movement with no period behind it
  // never appears in a period report, so the stock and the ledger disagree until someone creates the
  // month afterwards. Same rule as a closed period, said plainly so the user knows what to create.
  if (!period) {
    throw new ValidationError(
      `لا توجد فترة محاسبية تغطي تاريخ ${entryDate}. أنشئ الفترة المحاسبية أولاً قبل ترحيل أي حركة مخزون أو تقييم أو تسليم بتاريخ ${entryDate}.`
    );
  }
  if (period.isClosed) {
    throw new ValidationError(
      `الفترة المحاسبية (${period.code}) مغلقة. لا يمكن ترحيل حركة مخزون أو تقييم بتاريخ ${entryDate} إلى فترة مالية مغلقة.`
    );
  }
}
