import { withTenantTransaction } from '../db/transactionManager.js';
import { DbExecutor } from '../db/types.js';
import { ValidationError } from '../http/errors.js';
import { isUuid } from '../http/validators.js';
import { defaultStockService, StockService, StockJournalCollector } from './stockService.js';
import { defaultJournalService } from '../accounting/journalService.js';
import { defaultJournalRepository } from '../accounting/journalRepository.js';
import { defaultAuditService } from '../audit/auditService.js';
import { defaultCompanySettingsRepository } from '../org/companySettingsRepository.js';
import { defaultOrgUnitRepository } from '../org/orgUnitRepository.js';
import type { StockAdjustmentKind, StockAdjustmentDirection } from './inventoryTypes.js';

export type StockDocumentType = 'receipt' | 'issue' | 'adjustment' | 'transfer';

export const MAX_STOCK_DOCUMENT_LINES = 100;

export interface StockDocumentLineInput {
  itemId: string;
  qty: number;
  unitCost?: number;
  costSource?: string;
  reason?: string;
  memo?: string;
  warehouseId?: string;
  direction?: StockAdjustmentDirection;
  adjustmentType?: StockAdjustmentKind;
  expenseAccountId?: string;
  costCenterId?: string;
  expiryDate?: string;
  /** Issue lines only: the original receipt movement this line reverses (issues at that receipt's cost). */
  fromReceiptMovementId?: string;
  /** Adjustment decrease lines only: the original increase movement this line reverses (valued at that layer's own cost). */
  fromAdjustmentMovementId?: string;
}

export interface StockDocumentInput {
  docType: StockDocumentType;
  warehouseId?: string;
  sourceWarehouseId?: string;
  destWarehouseId?: string;
  reason?: string;
  memo?: string;
  costSource?: string;
  entryDate?: string;
  expenseAccountId?: string;
  costCenterId?: string;
  orgUnitId?: string;
  adjustmentType?: StockAdjustmentKind;
  lines: StockDocumentLineInput[];
}

export interface StockDocumentResult {
  documentId: string;
  docNo: string;
  docType: StockDocumentType;
  lineCount: number;
  lines: Array<{ lineNo: number; itemId: string; movementIds: string[]; journalEntryId: string | null }>;
}


export const ASYNC_STOCK_DOCUMENT_MIN_LINES = 50;

export interface StockDocumentJob {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  docType: StockDocumentType;
  lineCount: number;
  result: StockDocumentResult | null;
  errorMessage: string | null;
  createdAt: string;
}

const JOB_STALE_MS = 15 * 60 * 1000;

function mapJob(r: any): StockDocumentJob {
  return {
    id: r.id, status: r.status, docType: r.doc_type, lineCount: r.line_count,
    result: r.result ?? null, errorMessage: r.error_message ?? null, createdAt: new Date(r.created_at).toISOString(),
  };
}

const PREFIX: Record<StockDocumentType, string> = { receipt: 'SR', issue: 'SI', adjustment: 'SA', transfer: 'ST' };

export class StockDocumentService {
  constructor(private stock: StockService = defaultStockService) {}

  private validate(companyId: string, input: StockDocumentInput): void {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!input || !(input.docType in PREFIX)) throw new ValidationError('نوع المستند غير صالح');
    if (!Array.isArray(input.lines) || input.lines.length === 0) {
      throw new ValidationError('المستند يجب أن يحتوي على سطر واحد على الأقل');
    }
    if (input.lines.length > MAX_STOCK_DOCUMENT_LINES) {
      throw new ValidationError(`عدد الأسطر يتجاوز الحد الأقصى (${MAX_STOCK_DOCUMENT_LINES})`);
    }
    if (input.docType === 'transfer') {
      if (!input.sourceWarehouseId || !input.destWarehouseId) {
        throw new ValidationError('مستودع المصدر ومستودع الوجهة مطلوبان لمستند التحويل');
      }
    } else if (!input.warehouseId && input.lines.some((l) => !l?.warehouseId)) {
      throw new ValidationError('المستودع مطلوب (في رأس المستند أو في كل سطر)');
    }
    input.lines.forEach((l, i) => {
      if (!l || typeof l.itemId !== 'string' || !l.itemId) throw new ValidationError(`السطر ${i + 1}: الصنف مطلوب`);
      if (!(Number(l.qty) > 0)) throw new ValidationError(`السطر ${i + 1}: الكمية يجب أن تكون أكبر من الصفر`);
      const n = i + 1;
      const reason = (l.reason || input.reason || input.memo || l.memo || '').trim();
      const costSource = (l.costSource || input.costSource || '').trim();
      const hasCost = l.unitCost !== undefined && l.unitCost !== null && Number(l.unitCost) > 0;
      if (input.docType === 'receipt') {
        if (!reason) throw new ValidationError(`السطر ${n}: السبب (reason) مطلوب، في رأس المستند أو في السطر`);
        if (!costSource) throw new ValidationError(`السطر ${n}: مصدر التكلفة (costSource) مطلوب للاستلام، في رأس المستند أو في السطر`);
        if (!hasCost) throw new ValidationError(`السطر ${n}: تكلفة الوحدة (unitCost) مطلوبة وأكبر من الصفر للاستلام`);
      } else if (input.docType === 'adjustment') {
        if (l.direction !== 'increase' && l.direction !== 'decrease') {
          throw new ValidationError(`السطر ${n}: الاتجاه (direction) مطلوب في كل سطر تسوية: increase أو decrease`);
        }
        if (!reason) throw new ValidationError(`السطر ${n}: السبب (reason) مطلوب للتسوية، في رأس المستند أو في السطر`);
        if (l.direction === 'increase') {
          if (!costSource) throw new ValidationError(`السطر ${n}: مصدر التكلفة (costSource) مطلوب للتسوية بالزيادة`);
          if (!hasCost) throw new ValidationError(`السطر ${n}: تكلفة الوحدة (unitCost) مطلوبة وأكبر من الصفر للتسوية بالزيادة`);
        }
      } else if (input.docType === 'issue') {
        if (!reason) throw new ValidationError(`السطر ${n}: السبب (reason) مطلوب للصرف، في رأس المستند أو في السطر`);
      }
    });
  }

  /**
   * Post a multi-line stock document. Every line goes through the same single-line engine
   * (balance check, costing, journal) inside ONE transaction, so the document is all or nothing and
   * the balance check is cumulative (lines are applied in order and later lines see earlier ones).
   */
  async postDocument(
    companyId: string,
    input: StockDocumentInput,
    actorId?: string,
    jobId?: string
  ): Promise<StockDocumentResult> {
    this.validate(companyId, input);

    return await withTenantTransaction(companyId, async (tx: DbExecutor) => {
      let docOrgUnitId: string | null = null;
      if (input.orgUnitId) {
        if (!isUuid(input.orgUnitId)) {
          throw new ValidationError('معرف الوحدة التنظيمية غير صالح');
        }
        const unit = await defaultOrgUnitRepository.findById(companyId, input.orgUnitId, tx);
        if (!unit) {
          throw new ValidationError('الوحدة التنظيمية (الفرع) المحددة غير موجودة');
        }
        if (!unit.isActive) {
          throw new ValidationError('الوحدة التنظيمية (الفرع) المحددة غير نشطة');
        }
        docOrgUnitId = unit.id;
      } else {
        const whIds =
          input.docType === 'transfer'
            ? [...new Set([input.sourceWarehouseId, input.destWarehouseId].filter(Boolean) as string[])]
            : [...new Set(input.lines.map((l) => l.warehouseId || input.warehouseId).filter(Boolean) as string[])];
        if (whIds.length > 0) {
          const whUnits = await tx.query<{ org_unit_id: string | null }>(
            'SELECT org_unit_id FROM inv_warehouses WHERE company_id = $1 AND id = ANY($2::uuid[])',
            [companyId, whIds]
          );
          const unique = new Set(whUnits.rows.map((r) => r.org_unit_id ?? null));
          docOrgUnitId = unique.size === 1 ? ([...unique][0] ?? null) : null;
        }
      }

      // Atomic allocation (one statement, microsecond row lock) replaces the
      // company-wide advisory lock + COUNT(*)+1. Stock balance rows are still
      // locked per (warehouse, item) by stockRepository, so item-level
      // concurrency stays safe and a movement on item A never blocks item B.
      const seqRes = await tx.query<{ prefix: string | null; allocated: string }>(
        `INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
         VALUES ($1, $2, $3, 2, NOW())
         ON CONFLICT (company_id, doc_type) DO UPDATE
         SET next_value = accounting_sequences.next_value + 1, updated_at = NOW()
         RETURNING prefix, next_value - 1 AS allocated`,
        [companyId, `stock_document:${input.docType}`, PREFIX[input.docType]]
      );
      const docNo = `${seqRes.rows[0].prefix || PREFIX[input.docType]}-${String(parseInt(seqRes.rows[0].allocated, 10)).padStart(6, '0')}`;
      const ins = await tx.query<any>(
        `INSERT INTO inv_stock_documents
           (company_id, doc_no, doc_type, entry_date, warehouse_id, dest_warehouse_id, org_unit_id, reason, memo, line_count, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [
          companyId,
          docNo,
          input.docType,
          input.entryDate || null,
          input.docType === 'transfer' ? input.sourceWarehouseId : input.warehouseId || null,
          input.docType === 'transfer' ? input.destWarehouseId : null,
          docOrgUnitId,
          input.reason || null,
          input.memo || null,
          input.lines.length,
          actorId || null,
        ]
      );
      const documentId: string = ins.rows[0].id;
      const out: StockDocumentResult['lines'] = [];
      const collector: StockJournalCollector = { orgUnitId: docOrgUnitId, lines: [], valuationMovementIds: [] };

      for (let i = 0; i < input.lines.length; i++) {
        const l = input.lines[i];
        const lineNo = i + 1;
        const tag = `${docNo}#${lineNo}`;
        try {
          const memo = [input.memo, l.memo].filter(Boolean).join(' — ') || undefined;
          const reason = l.reason || input.reason;
          const warehouseId = l.warehouseId || input.warehouseId || '';
          let movementIds: string[] = [];
          let journalEntryId: string | null = null;
          if (input.docType === 'receipt') {
            const r = await this.stock.receiveStock(companyId, {
              warehouseId, itemId: l.itemId, qty: Number(l.qty), unitCost: l.unitCost,
              costSource: l.costSource || input.costSource, reason, memo: memo ? `${memo} [${tag}]` : tag,
              entryDate: input.entryDate, expenseAccountId: l.expenseAccountId || input.expenseAccountId,
              expiryDate: l.expiryDate || undefined,
            }, actorId, collector);
            movementIds = [r.movement.id]; journalEntryId = r.journalEntryId;
          } else if (input.docType === 'issue') {
            const r = await this.stock.issueStock(companyId, {
              warehouseId, itemId: l.itemId, qty: Number(l.qty), reason,
              memo: memo ? `${memo} [${tag}]` : tag, entryDate: input.entryDate,
              expenseAccountId: l.expenseAccountId || input.expenseAccountId,
              costCenterId: l.costCenterId || input.costCenterId,
              fromReceiptMovementId: l.fromReceiptMovementId,
            }, actorId, collector);
            movementIds = [r.movement.id]; journalEntryId = r.journalEntryId;
          } else if (input.docType === 'adjustment') {
            const adjustmentType = l.adjustmentType || input.adjustmentType || 'adjustment';
            if (l.direction !== 'increase' && l.direction !== 'decrease') {
              throw new ValidationError('اتجاه التسوية (زيادة/نقص) مطلوب');
            }
            const r = await this.stock.adjustStock(companyId, {
              warehouseId, itemId: l.itemId, adjustmentType, direction: l.direction, qty: Number(l.qty),
              unitCost: l.unitCost, costSource: l.costSource || input.costSource, reason: reason || '',
              memo: memo ? `${memo} [${tag}]` : tag, entryDate: input.entryDate,
              expenseAccountId: l.expenseAccountId || input.expenseAccountId,
              fromAdjustmentMovementId: l.fromAdjustmentMovementId,
            }, actorId, collector);
            movementIds = [r.movement.id]; journalEntryId = r.journalEntryId;
          } else {
            const r = await this.stock.transfer(companyId, {
              itemId: l.itemId, sourceWarehouseId: input.sourceWarehouseId!, destWarehouseId: input.destWarehouseId!,
              qty: Number(l.qty), memo: memo ? `${memo} [${tag}]` : tag,
            }, actorId);
            movementIds = [r.movementOut.id, r.movementIn.id];
          }
          await tx.query(
            'UPDATE inv_stock_movements SET document_id = $1, line_no = $2 WHERE company_id = $3 AND id = ANY($4::uuid[])',
            [documentId, lineNo, companyId, movementIds]
          );
          out.push({ lineNo, itemId: l.itemId, movementIds, journalEntryId });
        } catch (err: any) {
          if (err && typeof err.message === 'string' && !err.message.startsWith('السطر ')) {
            err.message = `السطر ${lineNo}: ${err.message}`;
          }
          throw err;
        }
      }

      // One journal entry for the whole document: a debit and a credit line per item line.
      let documentJournalId: string | null = null;
      if (collector.lines.length > 0) {
        const draft = await defaultJournalService.createDraftEntry(
          companyId,
          {
            entryDate: collector.entryDate || input.entryDate || new Date().toISOString().slice(0, 10),
            memo: `مستند مخزني ${docNo} (${input.lines.length} سطر)`,
            orgUnitId: docOrgUnitId || undefined,
            lines: collector.lines,
          },
          actorId,
          false,
          tx
        );
        const posted = await defaultJournalService.postEntry(companyId, draft.id, actorId || '', false, tx);
        documentJournalId = posted.id;
        if (collector.valuationMovementIds.length > 0) {
          await tx.query(
            'UPDATE inv_valuation_movements SET journal_entry_id = $3 WHERE company_id = $1 AND id = ANY($2::uuid[])',
            [companyId, collector.valuationMovementIds, documentJournalId]
          );
        }
        await tx.query('UPDATE inv_stock_documents SET journal_entry_id = $3 WHERE company_id = $1 AND id = $2', [companyId, documentId, documentJournalId]);
        for (const row of out) {
          if (row.journalEntryId === null) row.journalEntryId = documentJournalId;
        }
      }

      await defaultAuditService.record(
        {
          actorUserId: actorId || null,
          companyId,
          action: 'STOCK_DOCUMENT_POST',
          entityType: 'inv_stock_document',
          entityId: documentId,
          metadata: { docNo, docType: input.docType, lineCount: input.lines.length, journalEntryId: documentJournalId },
        },
        { executor: tx }
      );

      const result: StockDocumentResult = { documentId, docNo, docType: input.docType, lineCount: input.lines.length, lines: out };

      if (jobId) {
        // The job is marked done in the SAME transaction that posts the document, so "posted" and
        // "done" can never disagree (a crash leaves both or neither).
        const upd = await tx.query<any>(
          `UPDATE inv_stock_document_jobs SET status = 'done', result = $3::jsonb, error_message = NULL, finished_at = now()
            WHERE company_id = $1 AND id = $2 AND status = 'running' RETURNING id`,
          [companyId, jobId, JSON.stringify(result)]
        );
        if (upd.rows.length === 0) {
          // The job is no longer running (for example recovered as failed): do not leave a posted document behind it.
          throw new Error('لم تعد مهمة الترحيل قيد التنفيذ، أُلغي الترحيل');
        }
      }

      return result;
    });
  }

  /**
   * A110/A111: reverse a posted stock document by posting its counter document (receipt <-> issue,
   * adjustment up <-> down, transfer back), so quantity, value and the journal entry move together.
   * Refuses a second reversal, a reversal of a reversal, a document whose journal was already reversed by hand,
   * and any case where the counter document cannot post (for example the goods were already used).
   */
  async reverseDocument(
    companyId: string,
    documentId: string,
    reason: string,
    actorId?: string
  ): Promise<StockDocumentResult & { reversesDocNo: string }> {
    const why = (reason || '').trim();
    if (!why) throw new ValidationError('سبب عكس المستند مطلوب');
    return await withTenantTransaction(companyId, async (tx: DbExecutor) => {
      const d = await tx.query<any>(
        'SELECT id, doc_no, doc_type, warehouse_id, dest_warehouse_id, org_unit_id, journal_entry_id FROM inv_stock_documents WHERE company_id = $1 AND id = $2 FOR UPDATE',
        [companyId, documentId]
      );
      const doc = d.rows[0];
      if (!doc) throw new ValidationError('مستند المخزون غير موجود');
      const prior = await tx.query<any>(
        `SELECT original_document_id, reversal_document_id FROM inv_stock_document_reversals
          WHERE company_id = $1 AND (original_document_id = $2 OR reversal_document_id = $2)`,
        [companyId, documentId]
      );
      if (prior.rows.some((r: any) => r.original_document_id === documentId)) {
        throw new ValidationError(`المستند ${doc.doc_no} تم عكسه من قبل`);
      }
      if (prior.rows.some((r: any) => r.reversal_document_id === documentId)) {
        throw new ValidationError(`المستند ${doc.doc_no} هو نفسه مستند عكس ولا يُعكس مرة أخرى`);
      }
      let counterAccountId: string | undefined;
      if (doc.journal_entry_id) {
        const je = await tx.query<any>(
          'SELECT reversed_by_entry_id FROM journal_entries WHERE company_id = $1 AND id = $2',
          [companyId, doc.journal_entry_id]
        );
        if (je.rows[0]?.reversed_by_entry_id) {
          throw new ValidationError(`قيد المستند ${doc.doc_no} سبق عكسه يدويًا دون عكس المخزون. يلزم تسوية يدوية للمخزون لتطابق القيد.`);
        }
        const settings: any = await defaultCompanySettingsRepository.getByCompanyId(companyId, tx);
        const lines = await tx.query<any>(
          'SELECT DISTINCT account_id FROM journal_lines WHERE company_id = $1 AND entry_id = $2',
          [companyId, doc.journal_entry_id]
        );
        const others = lines.rows.map((r: any) => r.account_id).filter((a: string) => a !== settings?.inventoryAccountId);
        if (others.length === 1) counterAccountId = others[0];
      }
      const mv = await tx.query<any>(
        `SELECT m.id, m.item_id, m.warehouse_id, m.movement_type, m.qty, m.line_no,
                (SELECT v.unit_cost FROM inv_valuation_movements v WHERE v.company_id = m.company_id AND v.source_id = m.id ORDER BY v.created_at LIMIT 1) AS unit_cost,
                (SELECT v.cost_source FROM inv_valuation_movements v WHERE v.company_id = m.company_id AND v.source_id = m.id ORDER BY v.created_at LIMIT 1) AS cost_source
           FROM inv_stock_movements m WHERE m.company_id = $1 AND m.document_id = $2 ORDER BY m.line_no, m.created_at`,
        [companyId, documentId]
      );
      if (mv.rows.length === 0) throw new ValidationError(`لا توجد حركات مرتبطة بالمستند ${doc.doc_no}`);
      const memo = `عكس ${doc.doc_no}: ${why}`;
      let input: StockDocumentInput;
      if (doc.doc_type === 'transfer') {
        const outs = mv.rows.filter((r: any) => r.movement_type === 'transfer_out');
        input = {
          docType: 'transfer', sourceWarehouseId: doc.dest_warehouse_id, destWarehouseId: doc.warehouse_id,
          reason: memo,
          lines: outs.map((r: any) => ({ itemId: r.item_id, qty: Number(r.qty) })),
        };
      } else if (doc.doc_type === 'receipt') {
        input = {
          docType: 'issue', warehouseId: doc.warehouse_id, reason: memo, expenseAccountId: counterAccountId,
          lines: mv.rows.map((r: any) => ({ itemId: r.item_id, qty: Number(r.qty), fromReceiptMovementId: r.id })),
        };
      } else if (doc.doc_type === 'issue') {
        input = {
          docType: 'receipt', warehouseId: doc.warehouse_id, reason: memo, costSource: 'REVERSAL', expenseAccountId: counterAccountId,
          lines: mv.rows.map((r: any) => ({ itemId: r.item_id, qty: Number(r.qty), unitCost: Number(r.unit_cost) })),
        };
      } else {
        input = {
          docType: 'adjustment', warehouseId: doc.warehouse_id, reason: memo, costSource: 'REVERSAL', expenseAccountId: counterAccountId,
          lines: mv.rows.map((r: any) => {
            // Adjustment movements are all stored as 'adjustment'; an increase carries the user's cost source, a decrease is valued by the system.
            const wasIncrease = r.cost_source !== 'SYSTEM_VALUATION';
            return {
              itemId: r.item_id, qty: Number(r.qty), direction: wasIncrease ? ('decrease' as const) : ('increase' as const),
              adjustmentType: 'adjustment' as const, unitCost: wasIncrease ? undefined : Number(r.unit_cost),
              // Reverse an increase at the cost of the layer it created, not at whatever the system would value next.
              fromAdjustmentMovementId: wasIncrease ? r.id : undefined,
            };
          }),
        };
      }
      if (doc.org_unit_id) input.orgUnitId = doc.org_unit_id;
      const posted = await this.postDocument(companyId, input, actorId);
      await tx.query(
        `INSERT INTO inv_stock_document_reversals (company_id, original_document_id, reversal_document_id, reason, created_by)
         VALUES ($1,$2,$3,$4,$5)`,
        [companyId, documentId, posted.documentId, why, actorId || null]
      );
      // Link the original journal entry to its reversing entry so the journal screen shows "reversed" and hides the reverse button.
      if (doc.journal_entry_id) {
        const rj = await tx.query<any>(
          'SELECT journal_entry_id FROM inv_stock_documents WHERE company_id = $1 AND id = $2',
          [companyId, posted.documentId]
        );
        const reversalJournalId = rj.rows[0]?.journal_entry_id;
        if (reversalJournalId && reversalJournalId !== doc.journal_entry_id) {
          await defaultJournalRepository.linkReversal(companyId, doc.journal_entry_id, reversalJournalId, tx);
        }
      }
      await defaultAuditService.record(
        {
          actorUserId: actorId || null, companyId, action: 'STOCK_DOCUMENT_REVERSE', entityType: 'inv_stock_document', entityId: documentId,
          metadata: { docNo: doc.doc_no, reversalDocNo: posted.docNo, reason: why },
        },
        { executor: tx }
      );
      return { ...posted, reversesDocNo: doc.doc_no };
    });
  }

  /** Queue a large document. The document is validated first so obvious input errors fail immediately. */
  async createJob(companyId: string, input: StockDocumentInput, actorId?: string): Promise<StockDocumentJob> {
    this.validate(companyId, input);
    return await withTenantTransaction(companyId, async (tx: DbExecutor) => {
      const r = await tx.query<any>(
        `INSERT INTO inv_stock_document_jobs (company_id, doc_type, payload, line_count, created_by)
         VALUES ($1,$2,$3::jsonb,$4,$5) RETURNING *`,
        [companyId, input.docType, JSON.stringify(input), input.lines.length, actorId || null]
      );
      return mapJob(r.rows[0]);
    });
  }

  /** Claim a queued job (only one caller wins). Returns the claimed job or null. */
  async claimJob(companyId: string, jobId: string): Promise<{ payload: StockDocumentInput; createdBy: string | null } | null> {
    const claim = await withTenantTransaction(companyId, async (tx: DbExecutor) => {
      const r = await tx.query<any>(
        `UPDATE inv_stock_document_jobs SET status = 'running', started_at = now()
          WHERE company_id = $1 AND id = $2 AND status = 'queued' RETURNING payload, created_by`,
        [companyId, jobId]
      );
      return r.rows[0] || null;
    });
    return claim ? { payload: claim.payload as StockDocumentInput, createdBy: claim.created_by || null } : null;
  }

  /**
   * Post a claimed job. On success the job is marked done inside the posting transaction itself.
   * Only a failure is recorded afterwards (nothing was posted in that case). Never throws.
   */
  async executeJob(companyId: string, jobId: string, claim: { payload: StockDocumentInput; createdBy: string | null }): Promise<void> {
    try {
      await this.postDocument(companyId, claim.payload, claim.createdBy || undefined, jobId);
    } catch (err: any) {
      const errMsg = String(err?.message || err || 'فشل ترحيل المستند').slice(0, 1000);
      await withTenantTransaction(companyId, async (tx: DbExecutor) => {
        await tx.query(
          `UPDATE inv_stock_document_jobs SET status = 'failed', result = NULL, error_message = $3, finished_at = now()
            WHERE company_id = $1 AND id = $2 AND status = 'running'`,
          [companyId, jobId, errMsg]
        );
      }).catch(() => undefined);
    }
  }

  /** Claim and post a queued job. Never throws: the outcome is stored on the job. */
  async runJob(companyId: string, jobId: string): Promise<void> {
    const claim = await this.claimJob(companyId, jobId);
    if (claim) await this.executeJob(companyId, jobId, claim);
  }

  /** Pure read of a job row. It changes nothing, so callers can check permission before anything moves. */
  async readJob(companyId: string, jobId: string): Promise<StockDocumentJob | null> {
    const row = await this.readJobRow(companyId, jobId);
    return row ? mapJob(row) : null;
  }

  private async readJobRow(companyId: string, jobId: string): Promise<any | null> {
    return await withTenantTransaction(companyId, async (tx: DbExecutor) => {
      const r = await tx.query<any>('SELECT * FROM inv_stock_document_jobs WHERE company_id = $1 AND id = $2', [companyId, jobId]);
      return r.rows[0] || null;
    });
  }

  /**
   * Move a job forward and return its current state: a queued job nobody started (CPU paused after the
   * response) is started here, and a job stuck in running for too long is marked failed. Call it only
   * after the caller was authorized. The state is always re-read when a conditional update did not win.
   */
  async advanceJob(companyId: string, jobId: string): Promise<StockDocumentJob | null> {
    const row = await this.readJobRow(companyId, jobId);
    if (!row) return null;
    if (row.status === 'queued') {
      const claim = await this.claimJob(companyId, jobId);
      if (claim) {
        void this.executeJob(companyId, jobId, claim).catch(() => undefined);
        return { ...mapJob(row), status: 'running' };
      }
      const fresh = await this.readJobRow(companyId, jobId);
      return fresh ? mapJob(fresh) : null;
    }
    if (row.status === 'running' && row.started_at && Date.now() - new Date(row.started_at).getTime() > JOB_STALE_MS) {
      // Posting and "done" commit together, so a job still running after this long posted nothing.
      const upd = await withTenantTransaction(companyId, async (tx: DbExecutor) => {
        const r = await tx.query<any>(
          `UPDATE inv_stock_document_jobs SET status = 'failed', error_message = $3, finished_at = now()
            WHERE company_id = $1 AND id = $2 AND status = 'running' RETURNING id`,
          [companyId, jobId, 'انقطعت المعالجة قبل الاكتمال ولم يُرحَّل شيء، أعد إرسال المستند']
        );
        return r.rows.length;
      });
      if (upd === 0) {
        // Someone finished it first: report the real state, never a stale "failed".
        const fresh = await this.readJobRow(companyId, jobId);
        return fresh ? mapJob(fresh) : null;
      }
      const fresh = await this.readJobRow(companyId, jobId);
      return fresh ? mapJob(fresh) : null;
    }
    return mapJob(row);
  }

  /** Read and advance in one call (service-level convenience; routes must authorize between the two). */
  async getJob(companyId: string, jobId: string): Promise<StockDocumentJob | null> {
    return await this.advanceJob(companyId, jobId);
  }
}

export const defaultStockDocumentService = new StockDocumentService();
