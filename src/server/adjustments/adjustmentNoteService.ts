import { resolveDocOrgUnit } from '../org/documentOrgUnit.js';
import { resolveInventoryAccountId } from '../accounting/inventoryAccountResolver.js';
import {
  AdjustmentNote,
  AdjustmentNoteRepository,
  defaultAdjustmentNoteRepository,
} from './adjustmentNoteRepository.js';
import { AdjustmentAccounts, buildAdjustmentJournalLines } from './adjustmentNoteJournal.js';
import {
  AdjustmentDirection,
  AdjustmentPartyType,
  OriginalInvoiceInfo,
  adjustmentNoteLabelAr,
  validateAdjustmentNote,
} from './adjustmentNoteGuards.js';
import { JournalRepository, defaultJournalRepository } from '../accounting/journalRepository.js';
import { JournalService, defaultJournalService } from '../accounting/journalService.js';
import { AuditService, defaultAuditService } from '../audit/auditService.js';
import { ValidationError, NotFoundError } from '../http/errors.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { InventoryValuationService, defaultInventoryValuationService } from '../inventory/inventoryValuationService.js';
import { fromMinorUnits, toMinorUnits, MONEY_SCALE } from '../lib/numeric.js';
import { DbExecutor } from '../db/types.js';
import { assertOptionalCalendarDate, isValidCalendarDate, resolveCompanyToday } from '../lib/calendarDate.js';

export interface CreateAdjustmentNoteInput {
  direction: AdjustmentDirection;
  partyType: AdjustmentPartyType;
  invoiceId: string;
  netAmount: number | string;
  taxAmount?: number | string;
  reason: string;
  noteDate?: string;
}

interface LoadedInvoice {
  info: OriginalInvoiceInfo;
  invoiceNo: string | null;
  invoiceDate: string | null;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => r2(n).toFixed(2);

function toAmount(value: number | string | undefined, fieldAr: string): number {
  if (value === undefined || value === null || value === '') return 0;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) {
    throw new ValidationError(`${fieldAr} غير صالح: يجب أن يكون رقمًا غير سالب`);
  }
  return r2(n);
}

export class AdjustmentNoteService {
  constructor(
    private noteRepo: AdjustmentNoteRepository = defaultAdjustmentNoteRepository,
    private journalRepo: JournalRepository = defaultJournalRepository,
    private journalService: Pick<JournalService, 'createDraftEntry' | 'postEntry'> = defaultJournalService,
    private auditService: AuditService = defaultAuditService,
    private valuationService: Pick<
      InventoryValuationService,
      'applySupplierAdjustmentNote' | 'linkCostAdjustmentsJournal'
    > = defaultInventoryValuationService
  ) {}

  async listNotes(companyId: string): Promise<AdjustmentNote[]> {
    if (!companyId) throw new ValidationError('companyId is required');
    return await this.noteRepo.list(companyId);
  }

  async getNote(companyId: string, id: string): Promise<AdjustmentNote> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!id) throw new ValidationError('id is required');
    const note = await this.noteRepo.findById(companyId, id);
    if (!note) throw new NotFoundError('إشعار التسوية غير موجود');
    return note;
  }

  /**
   * Locks the original invoice and reads what it still allows.
   * The lock is what stops two notes being created against the same remaining room at the same time.
   */
  private async loadInvoiceForUpdate(
    companyId: string,
    partyType: AdjustmentPartyType,
    invoiceId: string,
    tx: DbExecutor
  ): Promise<LoadedInvoice | null> {
    if (partyType === 'customer') {
      const res = await tx.query<any>(
        `SELECT id, status, customer_id, invoice_no, invoice_date::text AS invoice_date, total_amount::text AS total,
                subtotal::text AS net_total, tax_amount::text AS tax_total
           FROM sales_invoices
          WHERE company_id = $1 AND id = $2
          FOR UPDATE`,
        [companyId, invoiceId]
      );
      if (res.rows.length === 0) return null;
      const row = res.rows[0];
      return {
        info: {
          id: row.id,
          partyId: row.customer_id,
          partyType: 'customer',
          status: row.status,
          total: Number(row.total ?? 0),
          alreadyAdjustedDown: 0,
          alreadyAdjustedUp: 0,
          netTotal: row.net_total === null || row.net_total === undefined ? undefined : Number(row.net_total),
          // tax_amount is NOT NULL on sales_invoices, so a real row always carries a number; a row that
          // does not (older shape, test double) is treated as "no tax detail" rather than as zero tax.
          taxTotal: row.tax_total === null || row.tax_total === undefined ? null : Number(row.tax_total),
        },
        invoiceNo: row.invoice_no || null,
        invoiceDate: row.invoice_date || null,
      };
    }

    // A supplier invoice stores quantity and unit cost per line, so its total is the sum of the lines.
    const res = await tx.query<any>(
      `SELECT i.id, i.status, i.supplier_id, i.invoice_no, i.invoice_date::text AS invoice_date,
              COALESCE((SELECT SUM(l.qty * l.unit_cost)
                          FROM purch_supplier_invoice_lines l
                         WHERE l.company_id = i.company_id AND l.invoice_id = i.id), 0)::text AS total
         FROM purch_supplier_invoices i
        WHERE i.company_id = $1 AND i.id = $2
        FOR UPDATE`,
      [companyId, invoiceId]
    );
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    return {
      info: {
        id: row.id,
        partyId: row.supplier_id,
        partyType: 'supplier',
        status: row.status,
        total: Number(row.total ?? 0),
        alreadyAdjustedDown: 0,
        alreadyAdjustedUp: 0,
        // A supplier invoice in this schema stores quantity and unit cost only: it has no tax detail
        // to link to, so the note's tax is not checked against it (null = no detail).
        taxTotal: null,
      },
      invoiceNo: row.invoice_no || null,
      invoiceDate: row.invoice_date || null,
    };
  }

  private async fillAdjustedTotals(
    companyId: string,
    invoice: LoadedInvoice,
    tx: DbExecutor,
    excludeNoteId?: string | null
  ): Promise<OriginalInvoiceInfo> {
    const up = await this.noteRepo.sumPostedByInvoice(
      companyId,
      { partyType: invoice.info.partyType, invoiceId: invoice.info.id, direction: 'increase', excludeNoteId },
      tx
    );
    const down = await this.noteRepo.sumPostedByInvoice(
      companyId,
      { partyType: invoice.info.partyType, invoiceId: invoice.info.id, direction: 'decrease', excludeNoteId },
      tx
    );
    return { ...invoice.info, alreadyAdjustedUp: Number(up ?? 0), alreadyAdjustedDown: Number(down ?? 0) };
  }

  private async assertUsableInvoice(invoice: LoadedInvoice | null): Promise<LoadedInvoice> {
    if (!invoice) throw new NotFoundError('الفاتورة الأصلية غير موجودة');
    if (invoice.info.status !== 'posted') {
      throw new ValidationError('لا يمكن إصدار إشعار تسوية على فاتورة غير مرحلة أو ملغاة');
    }
    return invoice;
  }

  private assertNoteNotBeforeInvoice(noteDate: string, invoiceDate: string | null): void {
    if (!invoiceDate || !isValidCalendarDate(noteDate) || !isValidCalendarDate(invoiceDate)) return;
    if (noteDate < invoiceDate) {
      throw new ValidationError(
        `تاريخ الإشعار (${noteDate}) لا يمكن أن يسبق تاريخ الفاتورة الأصلية (${invoiceDate}). اختر تاريخًا مساويًا أو لاحقًا`
      );
    }
  }

  async createDraft(
    companyId: string,
    input: CreateAdjustmentNoteInput,
    actorUserId?: string
  ): Promise<AdjustmentNote> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!input.invoiceId) throw new ValidationError('الفاتورة الأصلية مطلوبة');
    if (input.direction !== 'increase' && input.direction !== 'decrease') {
      throw new ValidationError('نوع الإشعار غير صالح: يجب أن يكون زيادة أو تخفيض');
    }
    if (input.partyType !== 'customer' && input.partyType !== 'supplier') {
      throw new ValidationError('طرف الإشعار غير صالح');
    }
    if (!input.reason || input.reason.trim().length === 0) throw new ValidationError('سبب الإشعار مطلوب');

    const net = toAmount(input.netAmount, 'قيمة الإشعار قبل الضريبة');
    const tax = toAmount(input.taxAmount, 'قيمة ضريبة الإشعار');
    const total = r2(net + tax);
    const noteDate = assertOptionalCalendarDate(input.noteDate, 'تاريخ الإشعار');

    return await withTenantTransaction(companyId, async (tx: DbExecutor) => {
      const invoice = await this.assertUsableInvoice(
        await this.loadInvoiceForUpdate(companyId, input.partyType, input.invoiceId, tx)
      );

      const effectiveDate = noteDate ?? (await resolveCompanyToday(companyId, tx));
      this.assertNoteNotBeforeInvoice(effectiveDate, invoice.invoiceDate);

      const info = await this.fillAdjustedTotals(companyId, invoice, tx);
      const guard = validateAdjustmentNote(
        {
          direction: input.direction,
          partyType: input.partyType,
          partyId: invoice.info.partyId,
          originalInvoiceId: invoice.info.id,
          netAmount: net,
          taxAmount: tax,
          reason: input.reason,
          noteDate: effectiveDate,
        },
        info
      );
      if (!guard.ok) {
        const err = new ValidationError(guard.message);
        (err as any).code = guard.code;
        throw err;
      }

      const created = await this.noteRepo.createDraft(
        companyId,
        {
          direction: input.direction,
          partyType: input.partyType,
          customerId: input.partyType === 'customer' ? invoice.info.partyId : null,
          supplierId: input.partyType === 'supplier' ? invoice.info.partyId : null,
          salesInvoiceId: input.partyType === 'customer' ? invoice.info.id : null,
          supplierInvoiceId: input.partyType === 'supplier' ? invoice.info.id : null,
          noteDate: effectiveDate,
          reason: input.reason.trim(),
          netAmount: fmt(net),
          taxAmount: fmt(tax),
          totalAmount: fmt(total),
          createdBy: actorUserId || null,
        },
        tx
      );

      await this.auditService.record(
        {
          actorUserId: actorUserId || null,
          companyId,
          action: 'ADJUSTMENT_NOTE_CREATE',
          entityType: 'adjustment_notes',
          entityId: created.id,
          metadata: {
            direction: input.direction,
            partyType: input.partyType,
            invoiceId: invoice.info.id,
            net,
            tax,
            total,
          },
        },
        { executor: tx }
      );

      return created;
    });
  }

  private async resolveArAccount(companyId: string, tx: DbExecutor): Promise<string> {
    const settings = await tx.query<any>(
      `SELECT accounts_receivable_account_id AS ar FROM company_settings WHERE company_id = $1`,
      [companyId]
    );
    if (settings.rows[0]?.ar) return settings.rows[0].ar;
    const res = await tx.query<any>(
      `SELECT id FROM accounts
        WHERE company_id = $1 AND is_active = true AND is_postable = true
          AND (code = '1200' OR (account_type = 'asset' AND name_ar LIKE '%عملاء%'))
        ORDER BY code ASC LIMIT 1`,
      [companyId]
    );
    if (res.rows[0]?.id) return res.rows[0].id;
    throw new ValidationError('يرجى ضبط حساب العملاء / الذمم المدينة في إعدادات الشركة قبل ترحيل إشعارات العملاء');
  }

  private async resolveRevenueAccount(companyId: string, tx: DbExecutor): Promise<string> {
    const settings = await tx.query<any>(
      `SELECT sales_revenue_account_id AS rev FROM company_settings WHERE company_id = $1`,
      [companyId]
    );
    if (settings.rows[0]?.rev) return settings.rows[0].rev;
    const res = await tx.query<any>(
      `SELECT id FROM accounts
        WHERE company_id = $1 AND is_active = true AND is_postable = true
          AND (code = '4100' OR account_type = 'revenue')
        ORDER BY code ASC LIMIT 1`,
      [companyId]
    );
    if (res.rows[0]?.id) return res.rows[0].id;
    throw new ValidationError('يرجى ضبط حساب إيراد المبيعات في إعدادات الشركة قبل ترحيل إشعارات العملاء');
  }

  private async resolveSalesReturnsAccount(companyId: string, revenueAccountId: string, tx: DbExecutor): Promise<string> {
    const res = await tx.query<any>(
      `SELECT a.id FROM company_settings cs
         JOIN accounts a ON a.id = cs.sales_returns_account_id AND a.company_id = cs.company_id
        WHERE cs.company_id = $1 AND a.is_active = true AND a.is_postable = true`,
      [companyId]
    );
    return res.rows[0]?.id || revenueAccountId;
  }

  private async resolveOutputVatAccount(companyId: string, tx: DbExecutor): Promise<string> {
    const res = await tx.query<any>(
      `SELECT vat_payable_account_id AS vat FROM company_settings WHERE company_id = $1`,
      [companyId]
    );
    const vat = (res.rows[0]?.vat || '').trim();
    if (!vat) {
      throw new ValidationError(
        'لا يمكن ترحيل إشعار عميل خاضع للضريبة قبل ضبط "حساب ضريبة القيمة المضافة المستحقة" في إعدادات الشركة'
      );
    }
    return vat;
  }

  private async resolvePayableAccount(companyId: string, tx: DbExecutor): Promise<string> {
    const res = await tx.query<any>(
      `SELECT accounts_payable_account_id AS ap FROM company_settings WHERE company_id = $1`,
      [companyId]
    );
    const ap = (res.rows[0]?.ap || '').trim();
    if (!ap) {
      throw new ValidationError(
        'لا يمكن ترحيل إشعار مورد قبل ضبط "حساب الدائنين (الموردون)" في إعدادات الشركة'
      );
    }
    return ap;
  }

  private async resolveInputVatAccount(companyId: string, tx: DbExecutor): Promise<string> {
    const res = await tx.query<any>(
      `SELECT vat_input_account_id AS vat FROM company_settings WHERE company_id = $1`,
      [companyId]
    );
    const vat = (res.rows[0]?.vat || '').trim();
    if (!vat) {
      throw new ValidationError(
        'لا يمكن ترحيل إشعار مورد خاضع للضريبة قبل ضبط "حساب ضريبة المدخلات" في إعدادات الشركة'
      );
    }
    return vat;
  }

  private async resolvePurchaseCostAccount(companyId: string, tx: DbExecutor): Promise<string> {
    const res = await tx.query<any>(
      `SELECT inventory_account_id AS inv FROM company_settings WHERE company_id = $1`,
      [companyId]
    );
    const resolved = await resolveInventoryAccountId(companyId, res.rows[0]?.inv ?? null);
    if (!resolved) {
      throw new ValidationError(
        'لا يمكن ترحيل إشعار مورد قبل ضبط "حساب المخزون" في إعدادات الشركة أو في ربط الاستلام المخزني'
      );
    }
    return resolved;
  }

  /** Cost of sales account for the consumed part of a supplier note. Never guessed: refuses when not set. */
  private async resolveCogsAccount(companyId: string, tx: DbExecutor): Promise<string> {
    const res = await tx.query<any>(`SELECT cogs_account_id AS cogs FROM company_settings WHERE company_id = $1`, [companyId]);
    const id = (res.rows[0]?.cogs || '').trim();
    if (!id) {
      throw new ValidationError(
        'لا يمكن ترحيل إشعار مورد على بضاعة مستهلكة قبل ضبط "حساب تكلفة البضاعة المباعة (COGS)" في إعدادات الشركة'
      );
    }
    const acc = await tx.query<any>(
      `SELECT id FROM accounts WHERE company_id = $1 AND id = $2 AND is_active = true AND is_postable = true AND account_type = 'expense'`,
      [companyId, id]
    );
    if (acc.rows.length === 0) {
      throw new ValidationError('حساب تكلفة البضاعة المباعة المحدد غير صالح أو غير قابل للترحيل أو ليس من نوع مصروف (expense)');
    }
    return id;
  }

  private async resolveAccounts(
    companyId: string,
    partyType: AdjustmentPartyType,
    hasTax: boolean,
    tx: DbExecutor
  ): Promise<AdjustmentAccounts> {
    if (partyType === 'customer') {
      const receivable = await this.resolveArAccount(companyId, tx);
      const revenue = await this.resolveRevenueAccount(companyId, tx);
      const salesReturns = await this.resolveSalesReturnsAccount(companyId, revenue, tx);
      const outputVat = hasTax ? await this.resolveOutputVatAccount(companyId, tx) : revenue;
      return {
        receivable,
        payable: receivable,
        revenue,
        salesReturns,
        outputVat,
        inputVat: outputVat,
        purchaseCost: revenue,
      };
    }
    const payable = await this.resolvePayableAccount(companyId, tx);
    const purchaseCost = await this.resolvePurchaseCostAccount(companyId, tx);
    const inputVat = hasTax ? await this.resolveInputVatAccount(companyId, tx) : payable;
    return {
      receivable: payable,
      payable,
      revenue: purchaseCost,
      salesReturns: purchaseCost,
      outputVat: inputVat,
      inputVat,
      purchaseCost,
    };
  }

  async post(companyId: string, id: string, actorUserId?: string): Promise<AdjustmentNote> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!id) throw new ValidationError('id is required');

    return await withTenantTransaction(companyId, async (tx: DbExecutor) => {
      const locked = await this.noteRepo.findByIdForUpdate(companyId, id, tx);
      if (!locked) throw new NotFoundError('إشعار التسوية غير موجود');
      if (locked.status === 'posted') throw new ValidationError('إشعار التسوية مرحّل مسبقًا');
      if (locked.status === 'cancelled') throw new ValidationError('لا يمكن ترحيل إشعار تسوية ملغى');

      const invoiceId = locked.partyType === 'customer' ? locked.salesInvoiceId : locked.supplierInvoiceId;
      if (!invoiceId) throw new ValidationError('الإشعار غير مرتبط بفاتورة أصلية');

      const invoice = await this.assertUsableInvoice(
        await this.loadInvoiceForUpdate(companyId, locked.partyType, invoiceId, tx)
      );
      this.assertNoteNotBeforeInvoice(locked.noteDate, invoice.invoiceDate);

      const info = await this.fillAdjustedTotals(companyId, invoice, tx, id);
      const net = Number(locked.netAmount);
      const tax = Number(locked.taxAmount);
      const guard = validateAdjustmentNote(
        {
          direction: locked.direction,
          partyType: locked.partyType,
          partyId: invoice.info.partyId,
          originalInvoiceId: invoice.info.id,
          netAmount: net,
          taxAmount: tax,
          reason: locked.reason,
          noteDate: locked.noteDate,
        },
        info
      );
      if (!guard.ok) {
        const err = new ValidationError(guard.message);
        (err as any).code = guard.code;
        throw err;
      }

      const accounts = await this.resolveAccounts(companyId, locked.partyType, tax > 0, tx);
      const noteNo = await this.journalRepo.allocateSequenceNumber(companyId, 'adjustment_note', 'ADJN', tx);
      const label = adjustmentNoteLabelAr(locked.direction);

      // A supplier note changes the cost of goods. The part that belongs to goods still on hand is applied to the
      // inventory valuation (cost layers / moving average and the warehouse balance); the part that belongs to goods
      // already consumed goes to cost of sales. Without this the ledger inventory account drifts from the valuation.
      let cogs: { accountId: string; amount: number } | undefined;
      let costAdjustmentIds: string[] = [];
      if (locked.partyType === 'supplier' && net > 0) {
        const signedNet = locked.direction === 'increase' ? net : -net;
        const applied = await this.valuationService.applySupplierAdjustmentNote(
          companyId,
          {
            noteId: id,
            invoiceId: invoice.info.id,
            signedNetMoneyUnits: toMinorUnits(signedNet, MONEY_SCALE),
            reason: locked.reason,
            createdBy: actorUserId || null,
          },
          tx
        );
        costAdjustmentIds = applied.adjustmentIds;
        if (applied.cogsMoneyUnits !== 0n) {
          const cogsAmount = Number(fromMinorUnits(applied.cogsMoneyUnits, MONEY_SCALE));
          if ((locked.direction === 'increase') !== cogsAmount > 0) {
            throw new ValidationError('توزيع الإشعار على تكلفة البضاعة المباعة عكس اتجاه الإشعار؛ أُوقف الترحيل');
          }
          cogs = { accountId: await this.resolveCogsAccount(companyId, tx), amount: Math.abs(cogsAmount) };
        }
      }

      const jeLines = buildAdjustmentJournalLines({
        direction: locked.direction,
        partyType: locked.partyType,
        net,
        tax,
        accounts,
        label: `${label} ${noteNo}`,
        cogs,
      });

      const debit = r2(jeLines.reduce((s, l) => s + l.debit, 0));
      const credit = r2(jeLines.reduce((s, l) => s + l.credit, 0));
      if (jeLines.length < 2 || debit !== credit) {
        throw new ValidationError('قيد الإشعار غير متوازن ولا يمكن ترحيله');
      }

      const orgUnitId =
        locked.partyType === 'customer'
          ? await resolveDocOrgUnit(tx, companyId, 'sales_invoices', invoice.info.id)
          : await resolveDocOrgUnit(tx, companyId, 'purch_supplier_invoices', invoice.info.id);

      const draftJe = await this.journalService.createDraftEntry(
        companyId,
        {
          entryDate: locked.noteDate,
          orgUnitId,
          memo: `${label} رقم ${noteNo} على الفاتورة ${invoice.invoiceNo || invoice.info.id}`,
          lines: jeLines,
        },
        actorUserId || '',
        false,
        tx
      );
      const postedJe = await this.journalService.postEntry(companyId, draftJe.id, actorUserId || '', false, tx);

      if (costAdjustmentIds.length > 0) {
        await this.valuationService.linkCostAdjustmentsJournal(companyId, costAdjustmentIds, postedJe.id, tx);
      }

      const posted = await this.noteRepo.markPosted(companyId, id, noteNo, postedJe.id, actorUserId || null, tx);

      await this.auditService.record(
        {
          actorUserId: actorUserId || null,
          companyId,
          action: 'ADJUSTMENT_NOTE_POST',
          entityType: 'adjustment_notes',
          entityId: id,
          metadata: {
            noteNo,
            direction: locked.direction,
            partyType: locked.partyType,
            invoiceId: invoice.info.id,
            net,
            tax,
            total: r2(net + tax),
            journalEntryId: postedJe.id,
          },
        },
        { executor: tx }
      );

      return posted;
    });
  }

  async deleteDraft(companyId: string, id: string, actorUserId?: string): Promise<boolean> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!id) throw new ValidationError('id is required');
    return await withTenantTransaction(companyId, async (tx: DbExecutor) => {
      const deleted = await this.noteRepo.deleteDraft(companyId, id, tx);
      if (!deleted) {
        throw new NotFoundError('إشعار التسوية غير موجود أو مرحّل ولا يمكن حذفه (صحّحه بإشعار عكسي)');
      }
      await this.auditService.record(
        {
          actorUserId: actorUserId || null,
          companyId,
          action: 'ADJUSTMENT_NOTE_DELETE',
          entityType: 'adjustment_notes',
          entityId: id,
        },
        { executor: tx }
      );
      return true;
    });
  }
}

export const defaultAdjustmentNoteService = new AdjustmentNoteService();
