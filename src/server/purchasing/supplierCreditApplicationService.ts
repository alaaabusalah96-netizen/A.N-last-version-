import { randomUUID } from 'crypto';
import { withTenantTransaction } from '../db/transactionManager.js';
import type { DbExecutor } from '../db/types.js';
import { NotFoundError, ValidationError } from '../http/errors.js';
import { defaultAuditService, AuditService } from '../audit/auditService.js';
import { assertOptionalCalendarDate, resolveCompanyToday } from '../lib/calendarDate.js';
import { toMinorUnits, fromMinorUnits, MONEY_SCALE } from '../lib/numeric.js';
import { POSTED_PAYMENT_ALLOCATIONS_SQL, creditAppliedNetSql, creditRefundedSql, creditNotedSql } from './paymentAllocationSql.js';
import { defaultCashRegisterRepository, CashRegisterRepository } from '../cash/cashRegisterRepository.js';
import { defaultCompanySettingsRepository, CompanySettingsRepository } from '../org/companySettingsRepository.js';
import { defaultJournalRepository, JournalRepository } from '../accounting/journalRepository.js';
import { defaultJournalService, JournalService } from '../accounting/journalService.js';
import { defaultConfigService, ConfigService } from '../config-platform/configService.js';
import { defaultAccountRepository, AccountRepository } from '../accounting/accountRepository.js';
import { GlMappingService } from '../accounting/glMappingService.js';
import { defaultInventoryValuationService, InventoryValuationService } from '../inventory/inventoryValuationService.js';

export interface ApplySupplierCreditInput {
  sourceInvoiceId: string;
  targetInvoiceId: string;
  amount: number;
  applicationDate?: string;
  memo?: string;
}

export interface RefundSupplierCreditInput {
  sourceInvoiceId: string;
  registerId: string;
  amount: number;
  refundDate?: string;
  memo?: string;
}

export interface IssueSupplierCreditNoteInput {
  invoiceId: string;
  amount: number;
  /** Manual path: the single counter account the user picked. Required unless splitPriceDifference is true. */
  counterAccountId?: string;
  /**
   * Price reduction on invoiced goods: split the note between inventory (goods still on hand) and COGS
   * (goods already consumed) instead of booking it to one counter account.
   */
  splitPriceDifference?: boolean;
  noteDate?: string;
  reason?: string;
}

export interface SupplierCreditNote {
  id: string;
  supplierId: string;
  invoiceId: string;
  noteNo: string | null;
  noteDate: string;
  amount: number;
  counterAccountId: string | null;
  splitPriceDifference?: boolean | null;
  inventoryAmount?: number | null;
  cogsAmount?: number | null;
  reason: string | null;
  journalEntryId: string | null;
}

export interface SupplierCreditRefund {
  id: string;
  supplierId: string;
  sourceInvoiceId: string;
  registerId: string;
  amount: number;
  refundDate: string;
  refundNo: string | null;
  journalEntryId: string | null;
  memo: string | null;
}

export interface SupplierCreditApplication {
  id: string;
  supplierId: string;
  sourceInvoiceId: string;
  targetInvoiceId: string;
  amount: number;
  applicationDate: string;
  memo: string | null;
}

/**
 * Apply the credit left on one supplier invoice (a purchase return after full payment) to another open invoice of the same supplier.
 * Both invoices belong to the supplier control account, so the general ledger does not change and no journal entry is posted.
 */
export class SupplierCreditApplicationService {
  private glMappingService: GlMappingService;

  constructor(
    private auditService: AuditService = defaultAuditService,
    private registerRepo: CashRegisterRepository = defaultCashRegisterRepository,
    private settingsRepo: CompanySettingsRepository = defaultCompanySettingsRepository,
    private journalRepo: JournalRepository = defaultJournalRepository,
    private journalService: Pick<JournalService, 'createDraftEntry' | 'postEntry'> = defaultJournalService,
    private configService: ConfigService = defaultConfigService,
    private accountRepo: AccountRepository = defaultAccountRepository,
    private valuationService: Pick<
      InventoryValuationService,
      'allocateCreditNotePriceReduction' | 'applySupplierAdjustmentNote' | 'linkCostAdjustmentsJournal'
    > = defaultInventoryValuationService
  ) {
    this.glMappingService = new GlMappingService(this.configService, this.accountRepo);
  }

  private async resolveApAccount(companyId: string): Promise<string> {
    // Single source: company settings. Never the published mapping version (2100 defect class).
    const settings = await this.settingsRepo.getByCompanyId(companyId);
    if (!settings || !settings.accountsPayableAccountId) {
      throw new ValidationError('يرجى ضبط حساب الدائنين (الموردون) في إعدادات الشركة لترحيل الاسترداد.');
    }
    return settings.accountsPayableAccountId;
  }

  /** Inventory account used when a credit note's price reduction is split (same resolution as the PPV posting). */
  private async resolveSplitInventoryAccount(companyId: string, tx: DbExecutor): Promise<string> {
    // Single source: company settings. Never the published mapping version (2100 defect class).
    const settings = await this.settingsRepo.getByCompanyId(companyId, tx);
    let inventoryAccountId = (settings?.inventoryAccountId || '').trim();
    if (!inventoryAccountId) {
      throw new ValidationError('لا يمكن توزيع إشعار الدائن على المخزون قبل ضبط "حساب المخزون" في إعدادات الشركة.');
    }
    const acc = await this.accountRepo.findById(companyId, inventoryAccountId, tx);
    if (!acc || !acc.isActive || !acc.isPostable || acc.accountType !== 'asset') {
      throw new ValidationError('حساب المخزون المحدد غير صالح أو غير قابل للترحيل لتوزيع إشعار الدائن');
    }
    return acc.id;
  }

  /** COGS account used when a credit note's price reduction is split. */
  private async resolveSplitCogsAccount(companyId: string, tx: DbExecutor): Promise<string> {
    const settings = await this.settingsRepo.getByCompanyId(companyId, tx);
    let cogsAccountId = ((settings as any)?.cogsAccountId || '').trim();
    if (!cogsAccountId) {
      const res = await tx.query<{ cogsAccountId?: string | null }>(
        `SELECT cogs_account_id as "cogsAccountId" FROM company_settings WHERE company_id = $1`,
        [companyId]
      );
      cogsAccountId = (res.rows[0]?.cogsAccountId || '').trim();
    }
    if (!cogsAccountId) {
      throw new ValidationError('لا يمكن توزيع إشعار الدائن على تكلفة البضاعة المباعة قبل ضبط "حساب تكلفة البضاعة المباعة (COGS)" في إعدادات الشركة.');
    }
    const acc = await this.accountRepo.findById(companyId, cogsAccountId, tx);
    if (!acc || !acc.isActive || !acc.isPostable || acc.accountType !== 'expense') {
      throw new ValidationError('حساب تكلفة البضاعة المباعة المحدد غير صالح أو غير قابل للترحيل أو ليس من نوع مصروف (expense)');
    }
    return acc.id;
  }

  private async balances(companyId: string, ids: string[], tx: DbExecutor) {
    // Lock the invoice rows in their own statement first. The balance read must be a SECOND statement so it gets
    // a fresh READ COMMITTED snapshot: credit consumption lives in other tables (applications/refunds), and a
    // single locking SELECT evaluates its target-list subqueries on the pre-wait snapshot, which would let two
    // concurrent applications/refunds both pass against the same credit.
    await tx.query(
      `SELECT id FROM purch_supplier_invoices WHERE company_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE`,
      [companyId, [...ids].sort()]
    );
    const res = await tx.query<any>(
      `SELECT si.id, si.status, si.supplier_id AS "supplierId",
         COALESCE((SELECT SUM(qty * unit_cost) FROM purch_supplier_invoice_lines WHERE company_id = $1 AND invoice_id = si.id), 0)::text AS total,
         COALESCE((SELECT SUM(prl.qty * prl.unit_cost) FROM purch_return_lines prl INNER JOIN purch_returns pr ON pr.id = prl.return_id AND pr.company_id = prl.company_id WHERE pr.company_id = $1 AND pr.status = 'posted' AND pr.invoice_id = si.id), 0)::text AS credited,
         COALESCE((SELECT SUM(a.amount) FROM ${POSTED_PAYMENT_ALLOCATIONS_SQL} a WHERE a.invoice_id = si.id), 0)::text AS paid,
         ${creditAppliedNetSql('si.id')}::text AS applied,
         ${creditRefundedSql('si.id')}::text AS refunded,
         ${creditNotedSql('si.id')}::text AS noted
       FROM purch_supplier_invoices si
       WHERE si.company_id = $1 AND si.id = ANY($2::uuid[])
       ORDER BY si.id`,
      [companyId, [...ids].sort()]
    );
    const m = new Map<string, { status: string; supplierId: string; total: string; credited: string; noted: string; signed: bigint }>();
    for (const r of res.rows) {
      const signed =
        toMinorUnits(r.total, MONEY_SCALE) -
        toMinorUnits(r.credited, MONEY_SCALE) -
        toMinorUnits(r.noted, MONEY_SCALE) -
        toMinorUnits(r.paid, MONEY_SCALE) -
        toMinorUnits(r.applied, MONEY_SCALE) +
        toMinorUnits(r.refunded, MONEY_SCALE);
      m.set(r.id, { status: r.status, supplierId: r.supplierId, total: r.total, credited: r.credited, noted: r.noted, signed });
    }
    return m;
  }

  async apply(companyId: string, input: ApplySupplierCreditInput, actorId?: string): Promise<SupplierCreditApplication> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!input?.sourceInvoiceId || !input?.targetInvoiceId) throw new ValidationError('فاتورة الرصيد الدائن وفاتورة التطبيق مطلوبتان');
    if (input.sourceInvoiceId === input.targetInvoiceId) throw new ValidationError('لا يمكن تطبيق رصيد الفاتورة على نفس الفاتورة');
    if (typeof input.amount !== 'number' || !Number.isFinite(input.amount) || input.amount <= 0) {
      throw new ValidationError('المبلغ المطبّق يجب أن يكون أكبر من الصفر');
    }
    const amountUnits = toMinorUnits(input.amount, MONEY_SCALE);
    if (amountUnits <= BigInt(0)) throw new ValidationError('المبلغ المطبّق يجب أن يكون أكبر من الصفر');
    assertOptionalCalendarDate(input.applicationDate, 'تاريخ التطبيق');

    return await withTenantTransaction(companyId, async (tx) => {
      const b = await this.balances(companyId, [input.sourceInvoiceId, input.targetInvoiceId], tx);
      const src = b.get(input.sourceInvoiceId);
      const tgt = b.get(input.targetInvoiceId);
      if (!src || !tgt) throw new NotFoundError('إحدى الفواتير غير موجودة');
      if (src.status !== 'posted' || tgt.status !== 'posted') throw new ValidationError('التطبيق يتم بين فواتير مرحّلة فقط');
      if (src.supplierId !== tgt.supplierId) throw new ValidationError('الفاتورتان يجب أن تكونا لنفس المورد');
      const credit = -src.signed;
      if (credit <= BigInt(0)) throw new ValidationError('الفاتورة المختارة ليس عليها رصيد دائن للمورد');
      if (amountUnits > credit) {
        throw new ValidationError(`المبلغ أكبر من رصيد المورد المتاح على الفاتورة (${fromMinorUnits(credit, MONEY_SCALE)})`);
      }
      if (tgt.signed <= BigInt(0)) throw new ValidationError('الفاتورة المستهدفة ليس عليها رصيد مستحق');
      if (amountUnits > tgt.signed) {
        throw new ValidationError(`المبلغ أكبر من المستحق على الفاتورة المستهدفة (${fromMinorUnits(tgt.signed, MONEY_SCALE)})`);
      }
      const date = input.applicationDate || (await resolveCompanyToday(companyId, tx));
      const ins = await tx.query<any>(
        `INSERT INTO purch_supplier_credit_applications (company_id, supplier_id, source_invoice_id, target_invoice_id, application_date, amount, memo, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING id, supplier_id AS "supplierId", source_invoice_id AS "sourceInvoiceId", target_invoice_id AS "targetInvoiceId",
                   amount::float8 AS amount, application_date::text AS "applicationDate", memo`,
        [companyId, src.supplierId, input.sourceInvoiceId, input.targetInvoiceId, date, fromMinorUnits(amountUnits, MONEY_SCALE), (input.memo || '').trim() || null, actorId || null]
      );
      const row = ins.rows[0] as SupplierCreditApplication;
      await this.auditService.record(
        {
          actorUserId: actorId || null,
          companyId,
          action: 'SUPPLIER_CREDIT_APPLY',
          entityType: 'purch_supplier_credit_applications',
          entityId: row.id,
          metadata: { amount: row.amount, sourceInvoiceId: row.sourceInvoiceId, targetInvoiceId: row.targetInvoiceId },
        },
        { executor: tx }
      );
      return row;
    });
  }

  /**
   * Refund supplier credit held on an invoice back as cash into a register (migration 111):
   * debit the register account, credit the supplier control account, and consume the credit so it can
   * neither be refunded twice nor applied to another invoice. Invoices are locked FOR UPDATE inside balances(),
   * so two concurrent refunds of one credit are serialized and the second is refused.
   */
  async refundCredit(companyId: string, input: RefundSupplierCreditInput, actorId?: string): Promise<SupplierCreditRefund> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!input?.sourceInvoiceId) throw new ValidationError('فاتورة الرصيد الدائن مطلوبة');
    if (!input?.registerId) throw new ValidationError('صندوق النقدية المستلم مطلوب');
    if (typeof input.amount !== 'number' || !Number.isFinite(input.amount) || input.amount <= 0) {
      throw new ValidationError('مبلغ الاسترداد يجب أن يكون أكبر من الصفر');
    }
    const amountUnits = toMinorUnits(input.amount, MONEY_SCALE);
    if (amountUnits <= BigInt(0)) throw new ValidationError('مبلغ الاسترداد يجب أن يكون أكبر من الصفر');
    assertOptionalCalendarDate(input.refundDate, 'تاريخ الاسترداد');

    return await withTenantTransaction(companyId, async (tx) => {
      const b = await this.balances(companyId, [input.sourceInvoiceId], tx);
      const src = b.get(input.sourceInvoiceId);
      if (!src) throw new NotFoundError('الفاتورة غير موجودة');
      if (src.status !== 'posted') throw new ValidationError('الاسترداد يتم من فاتورة مرحّلة فقط');
      const credit = -src.signed;
      if (credit <= BigInt(0)) throw new ValidationError('الفاتورة المختارة ليس عليها رصيد دائن للمورد');
      if (amountUnits > credit) {
        throw new ValidationError(`مبلغ الاسترداد أكبر من رصيد المورد المتاح على الفاتورة (${fromMinorUnits(credit, MONEY_SCALE)})`);
      }
      const register = await this.registerRepo.findById(companyId, input.registerId, tx);
      if (!register || !register.isActive) throw new ValidationError('صندوق النقدية غير موجود أو غير نشط');
      if (!register.glAccountId) throw new ValidationError('صندوق النقدية غير مرتبط بحساب محاسبي (glAccountId)');

      const apAccountId = await this.resolveApAccount(companyId);
      const date = input.refundDate || (await resolveCompanyToday(companyId, tx));
      const refundNo = await this.journalRepo.allocateSequenceNumber(companyId, 'supplier_credit_refund', 'SCRF', tx);
      const amount = Number(fromMinorUnits(amountUnits, MONEY_SCALE));
      const draftJe = await this.journalService.createDraftEntry(
        companyId,
        {
          entryDate: date,
          memo: `سند استرداد رصيد مورد رقم ${refundNo} إلى صندوق ${register.nameAr}`,
          lines: [
            { accountId: register.glAccountId, debit: amount, credit: 0, lineMemo: `تحصيل استرداد رصيد مورد سند ${refundNo}` },
            { accountId: apAccountId, debit: 0, credit: amount, lineMemo: `تسوية رصيد دائن للمورد سند ${refundNo}` },
          ],
        },
        actorId || '',
        false,
        tx
      );
      const postedJe = await this.journalService.postEntry(companyId, draftJe.id, actorId || '', false, tx);

      const ins = await tx.query<any>(
        `INSERT INTO purch_supplier_credit_refunds (company_id, supplier_id, source_invoice_id, register_id, refund_no, refund_date, amount, memo, journal_entry_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING id, supplier_id AS "supplierId", source_invoice_id AS "sourceInvoiceId", register_id AS "registerId",
                   refund_no AS "refundNo", journal_entry_id AS "journalEntryId",
                   amount::float8 AS amount, refund_date::text AS "refundDate", memo`,
        [companyId, src.supplierId, input.sourceInvoiceId, input.registerId, refundNo, date, amount, (input.memo || '').trim() || null, postedJe.id, actorId || null]
      );
      const row = ins.rows[0] as SupplierCreditRefund;
      await this.auditService.record(
        {
          actorUserId: actorId || null,
          companyId,
          action: 'SUPPLIER_CREDIT_REFUND',
          entityType: 'purch_supplier_credit_refunds',
          entityId: row.id,
          metadata: { amount: row.amount, sourceInvoiceId: row.sourceInvoiceId, registerId: row.registerId, journalEntryId: row.journalEntryId },
        },
        { executor: tx }
      );
      return row;
    });
  }

  async listRefunds(companyId: string, supplierId?: string): Promise<SupplierCreditRefund[]> {
    return await withTenantTransaction(companyId, async (tx) => {
      const res = await tx.query<any>(
        `SELECT id, supplier_id AS "supplierId", source_invoice_id AS "sourceInvoiceId", register_id AS "registerId",
                refund_no AS "refundNo", journal_entry_id AS "journalEntryId",
                amount::float8 AS amount, refund_date::text AS "refundDate", memo
           FROM purch_supplier_credit_refunds
          WHERE company_id = $1 AND ($2::uuid IS NULL OR supplier_id = $2::uuid)
          ORDER BY created_at DESC`,
        [companyId, supplierId || null]
      );
      return res.rows;
    });
  }

  /**
   * Standalone supplier credit note (migration 112): reduces what is owed on an invoice without returning goods.
   * Debits supplier control (AP) and credits a counter account chosen by the user.
   * If the invoice was already paid, issuing the credit note creates supplier credit that can be applied to another
   * invoice (migration 099) or refunded as cash (migration 111).
   */
  async issueCreditNote(companyId: string, input: IssueSupplierCreditNoteInput, actorId?: string): Promise<SupplierCreditNote> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!input?.invoiceId) throw new ValidationError('فاتورة المورد مطلوبة');
    const split = input?.splitPriceDifference === true;
    if (!split && !input?.counterAccountId) throw new ValidationError('الحساب المقابل مطلوب');
    if (typeof input.amount !== 'number' || !Number.isFinite(input.amount) || input.amount <= 0) {
      throw new ValidationError('مبلغ إشعار الدائن يجب أن يكون أكبر من الصفر');
    }
    const amountUnits = toMinorUnits(input.amount, MONEY_SCALE);
    if (amountUnits <= BigInt(0)) throw new ValidationError('مبلغ إشعار الدائن يجب أن يكون أكبر من الصفر');
    assertOptionalCalendarDate(input.noteDate, 'تاريخ الإشعار');

    return await withTenantTransaction(companyId, async (tx) => {
      const b = await this.balances(companyId, [input.invoiceId], tx);
      const inv = b.get(input.invoiceId);
      if (!inv) throw new NotFoundError('الفاتورة غير موجودة');
      if (inv.status !== 'posted') throw new ValidationError('إصدار الإشعار يتم على فاتورة مرحّلة فقط');

      const totalUnits = toMinorUnits(inv.total, MONEY_SCALE);
      const creditedUnits = toMinorUnits(inv.credited, MONEY_SCALE);
      const notedUnits = toMinorUnits(inv.noted, MONEY_SCALE);
      const maxAvailable = totalUnits - creditedUnits - notedUnits;
      if (maxAvailable <= BigInt(0)) {
        throw new ValidationError('لا يمكن إصدار إشعار دائن؛ تم استنفاد كامل قيمة الفاتورة بالمرتجعات أو إشعارات سابقة');
      }
      if (amountUnits > maxAvailable) {
        throw new ValidationError(`مبلغ الإشعار الدائن أكبر من القيمة المتاحة في الفاتورة (${fromMinorUnits(maxAvailable, MONEY_SCALE)})`);
      }

      const apAccountId = await this.resolveApAccount(companyId);
      const date = input.noteDate || (await resolveCompanyToday(companyId, tx));
      const noteNo = await this.journalRepo.allocateSequenceNumber(companyId, 'supplier_credit_note', 'SCN', tx);
      const amount = Number(fromMinorUnits(amountUnits, MONEY_SCALE));

      const jeLines: Array<{ accountId: string; debit: number; credit: number; lineMemo: string }> = [
        { accountId: apAccountId, debit: amount, credit: 0, lineMemo: `تسوية إشعار دائن مورد سند ${noteNo}` },
      ];
      let counterAccountId: string | null = null;
      let inventoryAmount: number | null = null;
      let cogsAmount: number | null = null;
      const noteId = randomUUID();
      let costAdjustmentIds: string[] = [];

      if (split) {
        // Price reduction: the part of the note that belongs to goods still on hand reduces inventory, and the
        // part that belongs to goods already sold reduces cost of sales. The allocation reads the real remaining
        // quantity per invoice line; it never guesses.
        // The same engine that moves the cost layers / moving-average sources decides the split, so the ledger
        // and the inventory valuation cannot drift apart. Only receipt-linked lines carry a valuation.
        const applied = await this.valuationService.applySupplierAdjustmentNote(
          companyId,
          {
            noteId,
            invoiceId: input.invoiceId,
            signedNetMoneyUnits: -amountUnits,
            reason: (input.reason || '').trim() || 'إشعار دائن مورد',
            createdBy: actorId || null,
            sourceType: 'SUPPLIER_CREDIT_NOTE',
            stockLinesOnly: true,
          },
          tx
        );
        if (applied.stockLineCount === 0) {
          throw new ValidationError('لا توجد سطور مفوترة على فاتورة المورد لتوزيع الإشعار عليها');
        }
        costAdjustmentIds = applied.adjustmentIds;
        const inventoryUnits = -applied.inventoryMoneyUnits;
        const cogsUnits = -applied.cogsMoneyUnits;
        if (inventoryUnits < 0n || cogsUnits < 0n) {
          throw new ValidationError('توزيع الإشعار على المخزون وتكلفة البضاعة عكس اتجاه الإشعار؛ أُوقف الترحيل');
        }
        if (inventoryUnits + cogsUnits !== amountUnits) {
          throw new ValidationError('توزيع الإشعار بين المخزون والتكلفة لا يساوي مبلغ الإشعار؛ أُوقف الترحيل');
        }
        inventoryAmount = Number(fromMinorUnits(inventoryUnits, MONEY_SCALE));
        cogsAmount = Number(fromMinorUnits(cogsUnits, MONEY_SCALE));
        if (inventoryUnits > 0n) {
          jeLines.push({
            accountId: await this.resolveSplitInventoryAccount(companyId, tx),
            debit: 0,
            credit: inventoryAmount,
            lineMemo: `تخفيض مخزون من إشعار دائن مورد سند ${noteNo}`,
          });
        }
        if (cogsUnits > 0n) {
          jeLines.push({
            accountId: await this.resolveSplitCogsAccount(companyId, tx),
            debit: 0,
            credit: cogsAmount,
            lineMemo: `تخفيض تكلفة بضاعة مباعة من إشعار دائن مورد سند ${noteNo}`,
          });
        }
      } else {
        const counterAcc = await this.accountRepo.findById(companyId, input.counterAccountId!, tx);
        if (!counterAcc || !counterAcc.isPostable) {
          throw new ValidationError('الحساب المقابل غير موجود أو غير قابل للترحيل');
        }
        if (counterAcc.id === apAccountId || input.counterAccountId === apAccountId) {
          throw new ValidationError('الحساب المقابل لا يمكن أن يكون حساب الدائنين (الموردون) نفسه، لأن القيد يصبح متوازنا بلا أي أثر محاسبي');
        }
        counterAccountId = input.counterAccountId!;
        jeLines.push({
          accountId: counterAccountId,
          debit: 0,
          credit: amount,
          lineMemo: `إشعار دائن مورد سند ${noteNo}`,
        });
      }

      const draftJe = await this.journalService.createDraftEntry(
        companyId,
        {
          entryDate: date,
          memo: `إشعار دائن مورد رقم ${noteNo}`,
          lines: jeLines,
        },
        actorId || '',
        false,
        tx
      );
      const postedJe = await this.journalService.postEntry(companyId, draftJe.id, actorId || '', false, tx);

      if (costAdjustmentIds.length > 0) {
        await this.valuationService.linkCostAdjustmentsJournal(companyId, costAdjustmentIds, postedJe.id, tx);
      }

      const ins = await tx.query<any>(
        `INSERT INTO purch_supplier_credit_notes (id, company_id, supplier_id, invoice_id, note_no, note_date, amount, counter_account_id,
                                                  split_price_difference, inventory_amount, cogs_amount, reason, journal_entry_id, created_by)
         VALUES ($14,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING id, supplier_id AS "supplierId", invoice_id AS "invoiceId",
                   note_no AS "noteNo", note_date::text AS "noteDate",
                   amount::float8 AS amount, counter_account_id AS "counterAccountId",
                   split_price_difference AS "splitPriceDifference",
                   inventory_amount::float8 AS "inventoryAmount",
                   cogs_amount::float8 AS "cogsAmount",
                   reason, journal_entry_id AS "journalEntryId"`,
        [companyId, inv.supplierId, input.invoiceId, noteNo, date, amount, counterAccountId,
         split ? true : null, inventoryAmount, cogsAmount,
         (input.reason || '').trim() || null, postedJe.id, actorId || null, noteId]
      );
      const row = ins.rows[0] as SupplierCreditNote;
      await this.auditService.record(
        {
          actorUserId: actorId || null,
          companyId,
          action: 'SUPPLIER_CREDIT_NOTE',
          entityType: 'purch_supplier_credit_notes',
          entityId: row.id,
          metadata: { amount: row.amount, invoiceId: row.invoiceId, counterAccountId: row.counterAccountId, journalEntryId: row.journalEntryId },
        },
        { executor: tx }
      );
      return row;
    });
  }

  async listCreditNotes(companyId: string, supplierId?: string): Promise<SupplierCreditNote[]> {
    return await withTenantTransaction(companyId, async (tx) => {
      const res = await tx.query<any>(
        `SELECT id, supplier_id AS "supplierId", invoice_id AS "invoiceId",
                note_no AS "noteNo", note_date::text AS "noteDate",
                amount::float8 AS amount, counter_account_id AS "counterAccountId",
                split_price_difference AS "splitPriceDifference",
                inventory_amount::float8 AS "inventoryAmount",
                cogs_amount::float8 AS "cogsAmount",
                reason, journal_entry_id AS "journalEntryId"
           FROM purch_supplier_credit_notes
          WHERE company_id = $1 AND ($2::uuid IS NULL OR supplier_id = $2::uuid)
          ORDER BY created_at DESC`,
        [companyId, supplierId || null]
      );
      return res.rows;
    });
  }

  async list(companyId: string, supplierId?: string): Promise<SupplierCreditApplication[]> {
    return await withTenantTransaction(companyId, async (tx) => {
      const res = await tx.query<any>(
        `SELECT id, supplier_id AS "supplierId", source_invoice_id AS "sourceInvoiceId", target_invoice_id AS "targetInvoiceId",
                amount::float8 AS amount, application_date::text AS "applicationDate", memo
           FROM purch_supplier_credit_applications
          WHERE company_id = $1 AND ($2::uuid IS NULL OR supplier_id = $2::uuid)
          ORDER BY created_at DESC`,
        [companyId, supplierId || null]
      );
      return res.rows;
    });
  }
}

export const defaultSupplierCreditApplicationService = new SupplierCreditApplicationService();
