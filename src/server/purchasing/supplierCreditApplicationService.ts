import { withTenantTransaction } from '../db/transactionManager.js';
import type { DbExecutor } from '../db/types.js';
import { NotFoundError, ValidationError } from '../http/errors.js';
import { defaultAuditService, AuditService } from '../audit/auditService.js';
import { assertOptionalCalendarDate, resolveCompanyToday } from '../lib/calendarDate.js';
import { toMinorUnits, fromMinorUnits, MONEY_SCALE } from '../lib/numeric.js';
import { POSTED_PAYMENT_ALLOCATIONS_SQL, creditAppliedNetSql } from './paymentAllocationSql.js';

export interface ApplySupplierCreditInput {
  sourceInvoiceId: string;
  targetInvoiceId: string;
  amount: number;
  applicationDate?: string;
  memo?: string;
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
  constructor(private auditService: AuditService = defaultAuditService) {}

  private async balances(companyId: string, ids: string[], tx: DbExecutor) {
    const res = await tx.query<any>(
      `SELECT si.id, si.status, si.supplier_id AS "supplierId",
         COALESCE((SELECT SUM(qty * unit_cost) FROM purch_supplier_invoice_lines WHERE company_id = $1 AND invoice_id = si.id), 0)::text AS total,
         COALESCE((SELECT SUM(prl.qty * prl.unit_cost) FROM purch_return_lines prl INNER JOIN purch_returns pr ON pr.id = prl.return_id AND pr.company_id = prl.company_id WHERE pr.company_id = $1 AND pr.status = 'posted' AND pr.invoice_id = si.id), 0)::text AS credited,
         COALESCE((SELECT SUM(a.amount) FROM ${POSTED_PAYMENT_ALLOCATIONS_SQL} a WHERE a.invoice_id = si.id), 0)::text AS paid,
         ${creditAppliedNetSql('si.id')}::text AS applied
       FROM purch_supplier_invoices si
       WHERE si.company_id = $1 AND si.id = ANY($2::uuid[])
       ORDER BY si.id FOR UPDATE OF si`,
      [companyId, [...ids].sort()]
    );
    const m = new Map<string, { status: string; supplierId: string; signed: bigint }>();
    for (const r of res.rows) {
      const signed =
        toMinorUnits(r.total, MONEY_SCALE) - toMinorUnits(r.credited, MONEY_SCALE) - toMinorUnits(r.paid, MONEY_SCALE) - toMinorUnits(r.applied, MONEY_SCALE);
      m.set(r.id, { status: r.status, supplierId: r.supplierId, signed });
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
