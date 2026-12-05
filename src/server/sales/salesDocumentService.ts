import { withTenantTransaction } from '../db/transactionManager.js';
import { DbExecutor } from '../db/types.js';
import { ConflictError, NotFoundError, ValidationError } from '../http/errors.js';
import { assertMaxDocumentLines } from '../http/documentLimits.js';
import { defaultSalesInvoiceService } from './salesInvoiceService.js';
import { computeSalesInvoiceTotals } from './salesInvoiceRepository.js';
import { defaultAuditService } from '../audit/auditService.js';
import { allocateDocumentNumber } from '../numbering/documentNumberingPolicy.js';
import { rethrowAsConflict } from '../http/pgErrors.js';

export type SalesDocType = 'quotation' | 'order';

export interface SalesDocumentLine {
  lineNo: number;
  itemId: string;
  qty: number;
  unitPrice: number;
  discountRate: number;
  taxRate: number;
}

export interface SalesDocument {
  id: string;
  docType: SalesDocType;
  docNo: string;
  customerId: string;
  customerName: string | null;
  docDate: string;
  validUntil: string | null;
  status: string;
  memo: string | null;
  totalAmount: number;
  /** Exact DB timestamp text; sent back as expectedUpdatedAt to detect a concurrent edit. */
  updatedAt: string;
  sourceId: string | null;
  invoiceId: string | null;
  lines: SalesDocumentLine[];
}

export interface SalesDocumentInput {
  customerId?: string;
  docDate?: string;
  validUntil?: string;
  memo?: string;
  /** The updatedAt the editor loaded. When given, the edit is refused if someone else saved first. */
  expectedUpdatedAt?: string;
  lines?: Array<{ itemId?: string; qty?: number; unitPrice?: number; discountRate?: number; taxRate?: number }>;
}

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const PREFIX: Record<SalesDocType, string> = { quotation: 'QUO', order: 'SO' };

export function computeDocumentTotal(lines: Array<{ qty: number; unitPrice: number; discountRate: number; taxRate: number }>): number {
  // Same decimal arithmetic as the invoice, so the order total always equals the invoice created from it.
  const t = computeSalesInvoiceTotals(lines.map((l) => ({ itemId: 'x', qty: l.qty, unitPrice: l.unitPrice, discountRate: l.discountRate, taxRate: l.taxRate })));
  return Number(t.totalAmount);
}

function cleanLines(input: SalesDocumentInput['lines']): SalesDocumentLine[] {
  if (!Array.isArray(input) || input.length === 0) throw new ValidationError('يجب إضافة بند واحد على الأقل');
  assertMaxDocumentLines(input);
  return input.map((l, i) => {
    if (!l || !l.itemId || !isUuid(l.itemId)) throw new ValidationError(`الصنف مطلوب فى البند ${i + 1}`);
    const qty = Number(l.qty);
    const unitPrice = Number(l.unitPrice);
    const discountRate = l.discountRate === undefined ? 0 : Number(l.discountRate);
    const taxRate = l.taxRate === undefined ? 0 : Number(l.taxRate);
    if (!Number.isFinite(qty) || qty <= 0) throw new ValidationError(`الكمية يجب أن تكون أكبر من صفر فى البند ${i + 1}`);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new ValidationError(`السعر غير صالح فى البند ${i + 1}`);
    if (!Number.isFinite(discountRate) || discountRate < 0 || discountRate > 100) throw new ValidationError(`نسبة الخصم يجب أن تكون بين 0 و 100 فى البند ${i + 1}`);
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) throw new ValidationError(`نسبة الضريبة يجب أن تكون بين 0 و 100 فى البند ${i + 1}`);
    return { lineNo: i + 1, itemId: l.itemId, qty, unitPrice, discountRate, taxRate };
  });
}

const SELECT_DOCS = `
  SELECT d.id, d.doc_type, d.doc_no, d.customer_id, c.name_ar AS customer_name, d.doc_date::text AS doc_date,
         d.valid_until::text AS valid_until, d.updated_at::text AS updated_at, d.status, d.memo, d.total_amount, d.source_id, d.invoice_id,
         COALESCE((SELECT json_agg(json_build_object('lineNo', l.line_no, 'itemId', l.item_id, 'qty', l.qty,
                  'unitPrice', l.unit_price, 'discountRate', l.discount_rate, 'taxRate', l.tax_rate) ORDER BY l.line_no)
                  FROM sales_document_lines l WHERE l.company_id = d.company_id AND l.document_id = d.id), '[]'::json) AS lines
  FROM sales_documents d
  LEFT JOIN sales_customers c ON c.company_id = d.company_id AND c.id = d.customer_id`;

function mapDoc(r: any): SalesDocument {
  const lines = (typeof r.lines === 'string' ? JSON.parse(r.lines) : r.lines || []).map((l: any) => ({
    lineNo: Number(l.lineNo), itemId: l.itemId, qty: Number(l.qty), unitPrice: Number(l.unitPrice),
    discountRate: Number(l.discountRate), taxRate: Number(l.taxRate),
  }));
  return {
    id: r.id, docType: r.doc_type, docNo: r.doc_no, customerId: r.customer_id, customerName: r.customer_name ?? null,
    docDate: r.doc_date, validUntil: r.valid_until ?? null, status: r.status, memo: r.memo ?? null,
    totalAmount: Number(r.total_amount), updatedAt: String(r.updated_at), sourceId: r.source_id ?? null, invoiceId: r.invoice_id ?? null, lines,
  };
}

async function validateDocumentInput(ex: DbExecutor, companyId: string, input: SalesDocumentInput): Promise<ReturnType<typeof cleanLines>> {
  if (!input.customerId || !isUuid(input.customerId)) throw new ValidationError('العميل مطلوب');
  if (input.docDate && !isDate(input.docDate)) throw new ValidationError('تاريخ المستند غير صالح');
  if (input.validUntil && !isDate(input.validUntil)) throw new ValidationError('تاريخ الصلاحية غير صالح');
  const lines = cleanLines(input.lines);
  const cust = await ex.query<any>(`SELECT is_active FROM sales_customers WHERE company_id = $1 AND id = $2`, [companyId, input.customerId]);
  if (cust.rows.length === 0 || !cust.rows[0].is_active) throw new ValidationError('العميل غير موجود أو غير نشط');
  const itemIds = Array.from(new Set(lines.map((l) => l.itemId)));
  const itemRes = await ex.query<any>(`SELECT id, is_active FROM inv_items WHERE company_id = $1 AND id = ANY($2::uuid[])`, [companyId, itemIds]);
  const found = new Map<string, boolean>((itemRes.rows || []).map((r: any) => [r.id, r.is_active !== false]));
  for (const id of itemIds) {
    if (!found.has(id)) throw new ValidationError('أحد الأصناف غير موجود فى هذه الشركة');
    if (found.get(id) === false) throw new ValidationError('أحد الأصناف غير نشط');
  }
  return lines;
}

async function insertDocument(
  ex: DbExecutor, companyId: string, docType: SalesDocType, input: SalesDocumentInput & { sourceId?: string }, userId?: string
): Promise<string> {
  const lines = await validateDocumentInput(ex, companyId, input);
  // Atomic allocation: one INSERT .. ON CONFLICT DO UPDATE .. RETURNING statement
  // (row lock held for microseconds) replaces the per-(company,docType) advisory
  // lock + COUNT(*)+1, which serialized every document creation of a type.
  // The number comes from the company's numbering policy for this document type (prefix, width,
  // fiscal-year reset); the caller prefix is only the fallback when no policy is configured.
  const { docNo } = await allocateDocumentNumber(ex, companyId, `sales_document:${docType}`, PREFIX[docType]);
  const total = computeDocumentTotal(lines);
  let res: any;
  try {
    res = await ex.query<any>(
      `INSERT INTO sales_documents (company_id, doc_type, doc_no, customer_id, doc_date, valid_until, status, memo, total_amount, source_id, created_by)
       VALUES ($1, $2, $3, $4, COALESCE($5::date, (now() AT TIME ZONE COALESCE((SELECT timezone FROM company_settings WHERE company_id = $1), 'Africa/Cairo'))::date), $6::date, $7, $8, $9, $10, $11) RETURNING id`,
      [companyId, docType, docNo, input.customerId, input.docDate || null, input.validUntil || null,
        docType === 'quotation' ? 'draft' : 'open', input.memo?.trim() || null, total, input.sourceId || null, userId || null]
    );
  } catch (err) {
    // uq_sales_documents_no / idx_sales_documents_company_type_no: the number is taken. Saying so beats a bare 409.
    rethrowAsConflict(err, 'رقم المستند مستخدم بالفعل؛ أعد المحاولة', [
      'uq_sales_documents_no',
      'idx_sales_documents_company_type_no',
    ]);
  }
  const id = res.rows[0].id as string;
  for (const l of lines) {
    await ex.query(
      `INSERT INTO sales_document_lines (company_id, document_id, line_no, item_id, qty, unit_price, discount_rate, tax_rate)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [companyId, id, l.lineNo, l.itemId, l.qty, l.unitPrice, l.discountRate, l.taxRate]
    );
  }
  return id;
}

async function loadOne(ex: DbExecutor, companyId: string, docType: SalesDocType, id: string): Promise<SalesDocument> {
  if (!isUuid(id)) throw new ValidationError('معرف المستند غير صالح');
  const res = await ex.query<any>(`${SELECT_DOCS} WHERE d.company_id = $1 AND d.doc_type = $2 AND d.id = $3`, [companyId, docType, id]);
  if (res.rows.length === 0) throw new NotFoundError(docType === 'quotation' ? 'عرض السعر غير موجود' : 'أمر البيع غير موجود');
  return mapDoc(res.rows[0]);
}

async function auditDoc(ex: DbExecutor, companyId: string, userId: string | undefined, action: string, id: string, metadata: Record<string, unknown>): Promise<void> {
  await defaultAuditService.record(
    { actorUserId: userId || null, companyId, action, entityType: 'sales_documents', entityId: id, metadata },
    { executor: ex }
  );
}

export class SalesDocumentService {
  async list(companyId: string, docType: SalesDocType): Promise<SalesDocument[]> {
    if (!companyId) throw new ValidationError('companyId is required');
    return withTenantTransaction(companyId, async (ex) => {
      const res = await ex.query<any>(`${SELECT_DOCS} WHERE d.company_id = $1 AND d.doc_type = $2 ORDER BY d.created_at DESC LIMIT 500`, [companyId, docType]);
      return res.rows.map(mapDoc);
    });
  }

  async create(companyId: string, docType: SalesDocType, input: SalesDocumentInput, userId?: string): Promise<SalesDocument> {
    if (!companyId) throw new ValidationError('companyId is required');
    return withTenantTransaction(companyId, async (ex) => {
      const id = await insertDocument(ex, companyId, docType, input, userId);
      const created = await loadOne(ex, companyId, docType, id);
      await auditDoc(ex, companyId, userId, docType === 'quotation' ? 'SALES_QUOTATION_CREATE' : 'SALES_ORDER_CREATE', id, { docNo: created.docNo, total: created.totalAmount });
      return created;
    });
  }

  async update(companyId: string, docType: SalesDocType, id: string, input: SalesDocumentInput, userId?: string): Promise<SalesDocument> {
    if (!companyId) throw new ValidationError('companyId is required');
    const editable = docType === 'quotation' ? 'draft' : 'open';
    return withTenantTransaction(companyId, async (ex) => {
      const cur = await loadOne(ex, companyId, docType, id);
      if (cur.status !== editable) throw new ConflictError(docType === 'quotation' ? 'يمكن تعديل عرض السعر وهو فى حالة مسودة فقط' : 'يمكن تعديل أمر البيع وهو مفتوح فقط');
      // Optimistic locking is mandatory: an update without the document version the user saw would overwrite a
      // concurrent edit silently. Refuse it before touching the row.
      if (typeof input.expectedUpdatedAt !== 'string' || input.expectedUpdatedAt.trim() === '') {
        throw new ValidationError('expectedUpdatedAt مطلوب لتعديل المستند: أعد تحميل المستند ثم عدّل على النسخة التي رأيتها');
      }
      if (input.expectedUpdatedAt !== cur.updatedAt) {
        throw new ConflictError('تم تعديل المستند من مستخدم آخر. أعد تحميل المستند ثم أعد التعديل');
      }
      const lines = await validateDocumentInput(ex, companyId, input);
      const total = computeDocumentTotal(lines);
      // Claim the row by status so a concurrent convert/cancel/invoice cannot interleave with the edit.
      const claim = await ex.query<any>(
        `UPDATE sales_documents SET customer_id = $4, doc_date = COALESCE($5::date, doc_date), valid_until = $6::date, memo = $7, total_amount = $8, updated_at = now()
         WHERE company_id = $1 AND doc_type = $2 AND id = $3 AND status = $9 AND ($10::text IS NULL OR updated_at::text = $10::text) RETURNING id`,
        [companyId, docType, id, input.customerId, input.docDate || null, input.validUntil || null, input.memo?.trim() || null, total, editable, input.expectedUpdatedAt ?? null]
      );
      if (claim.rows.length === 0) throw new ConflictError('تغيرت حالة المستند أو تم تعديله من مستخدم آخر أثناء التعديل');
      await ex.query(`DELETE FROM sales_document_lines WHERE company_id = $1 AND document_id = $2`, [companyId, id]);
      for (const l of lines) {
        await ex.query(
          `INSERT INTO sales_document_lines (company_id, document_id, line_no, item_id, qty, unit_price, discount_rate, tax_rate)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [companyId, id, l.lineNo, l.itemId, l.qty, l.unitPrice, l.discountRate, l.taxRate]
        );
      }
      await auditDoc(ex, companyId, userId, docType === 'quotation' ? 'SALES_QUOTATION_UPDATE' : 'SALES_ORDER_UPDATE', id, { docNo: cur.docNo, previousTotal: cur.totalAmount, total });
      return loadOne(ex, companyId, docType, id);
    });
  }

  async rejectQuotation(companyId: string, id: string, userId?: string): Promise<SalesDocument> {
    return this.setStatus(companyId, 'quotation', id, 'draft', 'rejected', 'يمكن رفض عرض السعر وهو فى حالة مسودة فقط', userId);
  }

  async cancelOrder(companyId: string, id: string, userId?: string): Promise<SalesDocument> {
    return this.setStatus(companyId, 'order', id, 'open', 'cancelled', 'يمكن إلغاء أمر البيع وهو مفتوح فقط', userId);
  }

  private async setStatus(companyId: string, docType: SalesDocType, id: string, from: string, to: string, msg: string, userId?: string): Promise<SalesDocument> {
    if (!companyId) throw new ValidationError('companyId is required');
    return withTenantTransaction(companyId, async (ex) => {
      await loadOne(ex, companyId, docType, id);
      const upd = await ex.query<any>(
        `UPDATE sales_documents SET status = $4, updated_at = now() WHERE company_id = $1 AND doc_type = $2 AND id = $3 AND status = $5 RETURNING id`,
        [companyId, docType, id, to, from]
      );
      if (upd.rows.length === 0) throw new ConflictError(msg);
      await auditDoc(ex, companyId, userId, to === 'rejected' ? 'SALES_QUOTATION_REJECT' : 'SALES_ORDER_CANCEL', id, { from, to });
      return loadOne(ex, companyId, docType, id);
    });
  }

  // Expiry and the default document date use the company's own calendar day (company_settings.timezone), not the database server's CURRENT_DATE.
  async convertQuotationToOrder(companyId: string, id: string, userId?: string): Promise<SalesDocument> {
    if (!companyId) throw new ValidationError('companyId is required');
    return withTenantTransaction(companyId, async (ex) => {
      const q = await loadOne(ex, companyId, 'quotation', id);
      if (q.status !== 'draft') throw new ConflictError('يمكن تحويل عرض السعر وهو فى حالة مسودة فقط');
      const claim = await ex.query<any>(
        `UPDATE sales_documents SET status = 'converted', updated_at = now()
         WHERE company_id = $1 AND doc_type = 'quotation' AND id = $2 AND status = 'draft'
           AND (valid_until IS NULL OR valid_until >= (now() AT TIME ZONE COALESCE((SELECT timezone FROM company_settings WHERE company_id = $1), 'Africa/Cairo'))::date) RETURNING id`,
        [companyId, id]
      );
      if (claim.rows.length === 0) throw new ConflictError('عرض السعر منتهى الصلاحية أو تم تحويله من قبل');
      const orderId = await insertDocument(ex, companyId, 'order', {
        customerId: q.customerId, memo: q.memo || undefined, sourceId: q.id,
        lines: q.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, discountRate: l.discountRate, taxRate: l.taxRate })),
      }, userId);
      await auditDoc(ex, companyId, userId, 'SALES_QUOTATION_CONVERT', id, { orderId });
      return loadOne(ex, companyId, 'order', orderId);
    });
  }

  async createInvoiceFromOrder(companyId: string, id: string, userId?: string): Promise<SalesDocument> {
    if (!companyId) throw new ValidationError('companyId is required');
    // One transaction: the order is claimed first (row lock), the invoice is created inside the same
    // transaction, and any failure rolls both back. A second concurrent request waits, then sees it is no longer open.
    return withTenantTransaction(companyId, async (ex) => {
      const order = await loadOne(ex, companyId, 'order', id);
      if (order.status !== 'open') throw new ConflictError('يمكن إنشاء فاتورة من أمر بيع مفتوح فقط');
      const claim = await ex.query<any>(
        `UPDATE sales_documents SET status = 'invoiced', updated_at = now()
         WHERE company_id = $1 AND doc_type = 'order' AND id = $2 AND status = 'open' RETURNING id`,
        [companyId, id]
      );
      if (claim.rows.length === 0) throw new ConflictError('تم إنشاء فاتورة لهذا الأمر من قبل أو تغيرت حالته');
      const invoice = await defaultSalesInvoiceService.createInvoice(
        companyId,
        {
          customerId: order.customerId,
          memo: `أمر بيع ${order.docNo}`,
          lines: order.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, taxRate: l.taxRate, discountRate: l.discountRate })),
        },
        userId
      );
      await ex.query(`UPDATE sales_documents SET invoice_id = $3 WHERE company_id = $1 AND id = $2`, [companyId, id, (invoice as any).id]);
      await auditDoc(ex, companyId, userId, 'SALES_ORDER_INVOICE', id, { invoiceId: (invoice as any).id });
      return loadOne(ex, companyId, 'order', id);
    });
  }
}

export const defaultSalesDocumentService = new SalesDocumentService();
