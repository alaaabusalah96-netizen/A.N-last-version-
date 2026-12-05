import { Router, Response } from 'express';
import { AuthenticatedRequest, requireAuth } from '../auth/authMiddleware.js';
import { PERMISSIONS } from '../rbac/permissions.js';
import { defaultCustomerService } from '../sales/customerService.js';
import { defaultSalesDeliveryService } from '../sales/salesDeliveryService.js';
import { defaultSalesInvoiceService } from '../sales/salesInvoiceService.js';
import { defaultSalesCollectionService } from '../sales/salesCollectionService.js';
import { defaultSalesReturnService } from '../sales/salesReturnService.js';
import { defaultArAgingService } from '../sales/arAgingService.js';
import { defaultCustomerStatementService } from '../sales/customerStatementService.js';
import { defaultTaxCodeService } from '../sales/taxCodeService.js';
import { defaultAdjustmentNoteService } from '../adjustments/adjustmentNoteService.js';
import { defaultSalesDocumentService, SalesDocType } from '../sales/salesDocumentService.js';
import { defaultCompanyStore } from '../org/companyStore.js';
import { defaultRbacService } from '../rbac/rbacService.js';
import { wrap } from '../http/asyncHandler.js';
import { isUuid } from '../http/validators.js';
import { ValidationError, ForbiddenError, NotFoundError } from '../http/errors.js';
import { assertOnlyKnownFields } from '../http/knownFields.js';

/**
 * Keyset cursor for the invoice list: createdAt + id of the last row of the previous page.
 * A malformed cursor is the caller's mistake, so it is answered with 400 and a clear message instead of
 * reaching SQL as an invalid uuid (which used to surface as a generic INVALID_UUID, or worse, as a 500).
 */
export function parseSalesInvoiceCursor(query: Record<string, unknown>): { cursorCreatedAt?: string; cursorId?: string } {
  const cursorCreatedAt = typeof query.cursorCreatedAt === 'string' && query.cursorCreatedAt ? query.cursorCreatedAt : undefined;
  const cursorId = typeof query.cursorId === 'string' && query.cursorId ? query.cursorId : undefined;
  if (cursorId !== undefined && !isUuid(cursorId)) {
    throw new ValidationError('مؤشر ترقيم الصفحات غير صالح');
  }
  if (cursorCreatedAt !== undefined && Number.isNaN(Date.parse(cursorCreatedAt))) {
    throw new ValidationError('مؤشر ترقيم الصفحات غير صالح');
  }
  return { cursorCreatedAt, cursorId };
}

export const salesRoutes = Router();

async function assertSalesPermission(
  user: AuthenticatedRequest['user'],
  permission: string,
  companyId: string
): Promise<void> {
  if (!companyId || !isUuid(companyId)) {
    throw new ValidationError('Invalid or missing company ID format');
  }

  const company = await defaultCompanyStore.getById(companyId);
  if (!company) {
    throw new NotFoundError('Company not found');
  }

  const allowed = await defaultRbacService.hasPermission(user!, permission, companyId);
  if (!allowed) {
    throw new ForbiddenError('ليس لديك صلاحية لتنفيذ هذه العملية في هذه الشركة');
  }
}

// 1. Customers API
salesRoutes.get(
  '/customers',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    const customers = await defaultCustomerService.listCustomers(companyId);
    return res.status(200).json({ status: 'ok', customers });
  })
);

salesRoutes.get(
  '/customers/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid customer ID format');
    const customer = await defaultCustomerService.getCustomer(companyId, id);
    return res.status(200).json({ status: 'ok', customer });
  })
);

salesRoutes.post(
  '/customers',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    const { code, nameAr, nameEn, phone, email, taxNumber, address, creditLimit, isActive } = req.body || {};
    const customer = await defaultCustomerService.createCustomer(
      companyId,
      { code, nameAr, nameEn, phone, email, taxNumber, address, creditLimit, isActive },
      user.id
    );
    return res.status(201).json({ status: 'ok', customer });
  })
);

salesRoutes.post(
  '/customers/import',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    assertOnlyKnownFields(req.body || {}, ['companyId', 'customers'], 'استيراد العملاء');
    const customers = Array.isArray(req.body?.customers) ? req.body.customers : [];
    for (const c of customers) {
      assertOnlyKnownFields(c || {}, ['code', 'nameAr', 'nameEn', 'phone', 'email', 'taxNumber', 'address', 'creditLimit'], 'صف العميل');
    }
    const result = await defaultCustomerService.importCustomers(companyId, customers, user.id);
    return res.status(201).json({ status: 'ok', ...result });
  })
);

salesRoutes.put(
  '/customers/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid customer ID format');
    const { nameAr, nameEn, phone, email, taxNumber, address, creditLimit, isActive } = req.body || {};
    const customer = await defaultCustomerService.updateCustomer(
      companyId,
      id,
      { nameAr, nameEn, phone, email, taxNumber, address, creditLimit, isActive },
      user.id
    );
    return res.status(200).json({ status: 'ok', customer });
  })
);

salesRoutes.delete(
  '/customers/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid customer ID format');
    await defaultCustomerService.deleteCustomer(companyId, id, user.id);
    return res.status(200).json({ status: 'ok', deleted: true });
  })
);

// 2. Sales Delivery Notes API (Goods Issue)
salesRoutes.get(
  '/deliveries',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    const deliveries = await defaultSalesDeliveryService.listDeliveries(companyId);
    return res.status(200).json({ status: 'ok', deliveries });
  })
);

salesRoutes.get(
  '/deliveries/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid delivery ID format');
    const delivery = await defaultSalesDeliveryService.getDelivery(companyId, id);
    return res.status(200).json({ status: 'ok', delivery });
  })
);

salesRoutes.post(
  '/deliveries',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    const { customerId, warehouseId, deliveryDate, memo, lines } = req.body || {};
    const delivery = await defaultSalesDeliveryService.createDelivery(
      companyId,
      {
        orgUnitId: (req.body && req.body.orgUnitId) || null, customerId, warehouseId, deliveryDate, memo, lines },
      user.id
    );
    return res.status(201).json({ status: 'ok', delivery });
  })
);

salesRoutes.post(
  '/deliveries/:id/post',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_POST, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid delivery ID format');
    const delivery = await defaultSalesDeliveryService.postDelivery(companyId, id, user.id);
    return res.status(200).json({ status: 'ok', delivery });
  })
);

salesRoutes.delete(
  '/deliveries/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid delivery ID format');
    await defaultSalesDeliveryService.deleteDelivery(companyId, id, user.id);
    return res.status(200).json({ status: 'ok', deleted: true });
  })
);

// 3. Sales Invoices API (AR Invoices)
salesRoutes.get(
  '/invoices',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    const rawLimit = Number(req.query.limit);
    const page = {
      limit: Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined,
      ...parseSalesInvoiceCursor(req.query as Record<string, unknown>),
    };
    const invoices = await defaultSalesInvoiceService.listInvoices(companyId, page);
    return res.status(200).json({ status: 'ok', invoices });
  })
);

salesRoutes.get(
  '/invoices/outstanding',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    const customerId = (req.query.customerId as string) || undefined;
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    const outstandingInvoices = await defaultSalesInvoiceService.listOutstandingInvoices(companyId, customerId);
    return res.status(200).json({ status: 'ok', outstandingInvoices });
  })
);

salesRoutes.get(
  '/invoices/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid invoice ID format');
    const invoice = await defaultSalesInvoiceService.getInvoice(companyId, id);
    return res.status(200).json({ status: 'ok', invoice });
  })
);

salesRoutes.post(
  '/invoices',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    assertOnlyKnownFields(req.body || {}, ['companyId', 'customerId', 'deliveryId', 'warehouseId', 'invoiceDate', 'dueDate', 'memo', 'lines', 'orgUnitId'], 'الفاتورة');
    for (const l of Array.isArray(req.body?.lines) ? req.body.lines : []) {
      assertOnlyKnownFields(l || {}, ['itemId', 'deliveryLineId', 'qty', 'unitPrice', 'taxRate', 'discountRate'], 'بند الفاتورة');
    }
    const { customerId, deliveryId, warehouseId, invoiceDate, dueDate, memo, lines } = req.body || {};
    const invoice = await defaultSalesInvoiceService.createInvoice(
      companyId,
      {
        orgUnitId: (req.body && req.body.orgUnitId) || null, customerId, deliveryId, warehouseId, invoiceDate, dueDate, memo, lines },
      user.id
    );
    return res.status(201).json({ status: 'ok', invoice });
  })
);

salesRoutes.post(
  '/invoices/:id/post',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_POST, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid invoice ID format');
    const idemKey = typeof req.body?.idempotencyKey === 'string' && req.body.idempotencyKey.trim()
      ? req.body.idempotencyKey.trim()
      : undefined;
    const invoice = await defaultSalesInvoiceService.postInvoice(companyId, id, user.id, idemKey);
    return res.status(200).json({ status: 'ok', invoice });
  })
);

salesRoutes.post(
  '/invoices/:id/cancel',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_POST, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid invoice ID format');
    const reason = (req.body?.reason as string) || '';
    const invoice = await defaultSalesInvoiceService.cancelPostedInvoice(companyId, id, reason, user.id);
    return res.status(200).json({ status: 'ok', invoice });
  })
);

salesRoutes.delete(
  '/invoices/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid invoice ID format');
    await defaultSalesInvoiceService.deleteInvoice(companyId, id, user.id);
    return res.status(200).json({ status: 'ok', deleted: true });
  })
);

// 4. Sales Collections API
salesRoutes.get(
  '/collections',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    const collections = await defaultSalesCollectionService.listCollections(companyId);
    return res.status(200).json({ status: 'ok', collections });
  })
);

salesRoutes.get(
  '/collections/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid collection ID format');
    const collection = await defaultSalesCollectionService.getCollection(companyId, id);
    return res.status(200).json({ status: 'ok', collection });
  })
);

salesRoutes.post(
  '/collections',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    const { customerId, invoiceId, lines, registerId, collectionDate, amount, reference, memo } = req.body || {};
    const collection = await defaultSalesCollectionService.createCollection(
      companyId,
      {
        orgUnitId: (req.body && req.body.orgUnitId) || null, customerId, invoiceId, lines, registerId, collectionDate, amount, reference, memo },
      user.id
    );
    return res.status(201).json({ status: 'ok', collection });
  })
);

salesRoutes.post(
  '/collections/:id/post',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_POST, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid collection ID format');
    const collection = await defaultSalesCollectionService.postCollection(companyId, id, user.id);
    return res.status(200).json({ status: 'ok', collection });
  })
);

salesRoutes.delete(
  '/collections/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid collection ID format');
    await defaultSalesCollectionService.deleteCollection(companyId, id, user.id);
    return res.status(200).json({ status: 'ok', deleted: true });
  })
);

// 5. Sales Returns API
salesRoutes.get(
  '/returns',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    const returns = await defaultSalesReturnService.listReturns(companyId);
    return res.status(200).json({ status: 'ok', returns });
  })
);

salesRoutes.get(
  '/returns/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid return ID format');
    const salesReturn = await defaultSalesReturnService.getReturn(companyId, id);
    return res.status(200).json({ status: 'ok', return: salesReturn });
  })
);

salesRoutes.post(
  '/returns',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    const { customerId, invoiceId, warehouseId, returnDate, reason, memo, lines } = req.body || {};
    const salesReturn = await defaultSalesReturnService.createReturn(
      companyId,
      {
        orgUnitId: (req.body && req.body.orgUnitId) || null, customerId, invoiceId, warehouseId, returnDate, reason, memo, lines },
      user.id
    );
    return res.status(201).json({ status: 'ok', return: salesReturn });
  })
);

salesRoutes.post(
  '/returns/:id/post',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_POST, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid return ID format');
    const salesReturn = await defaultSalesReturnService.postReturn(companyId, id, user.id);
    return res.status(200).json({ status: 'ok', return: salesReturn });
  })
);

salesRoutes.delete(
  '/returns/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid return ID format');
    await defaultSalesReturnService.deleteReturn(companyId, id, user.id);
    return res.status(200).json({ status: 'ok', deleted: true });
  })
);

// 5b. Invoice adjustment notes for customers (Egyptian naming: إشعار إضافة = increase, إشعار خصم = decrease)
salesRoutes.get(
  '/adjustment-notes',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    const notes = (await defaultAdjustmentNoteService.listNotes(companyId)).filter((n) => n.partyType === 'customer');
    return res.status(200).json({ status: 'ok', notes });
  })
);

salesRoutes.get(
  '/adjustment-notes/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid adjustment note ID format');
    const note = await defaultAdjustmentNoteService.getNote(companyId, id);
    if (note.partyType !== 'customer') throw new NotFoundError('إشعار التسوية غير موجود');
    return res.status(200).json({ status: 'ok', note });
  })
);

salesRoutes.post(
  '/adjustment-notes',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    assertOnlyKnownFields(
      req.body || {},
      ['companyId', 'direction', 'invoiceId', 'netAmount', 'taxAmount', 'reason', 'noteDate'],
      'إشعار التسوية'
    );
    const note = await defaultAdjustmentNoteService.createDraft(
      companyId,
      {
        direction: req.body?.direction,
        partyType: 'customer',
        invoiceId: req.body?.invoiceId,
        netAmount: req.body?.netAmount,
        taxAmount: req.body?.taxAmount,
        reason: req.body?.reason,
        noteDate: req.body?.noteDate,
      },
      user.id
    );
    return res.status(201).json({ status: 'ok', note });
  })
);

salesRoutes.post(
  '/adjustment-notes/:id/post',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_POST, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid adjustment note ID format');
    const note = await defaultAdjustmentNoteService.post(companyId, id, user.id);
    return res.status(200).json({ status: 'ok', note });
  })
);

salesRoutes.delete(
  '/adjustment-notes/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || (req.query.companyId as string) || '';
    const id = req.params.id;
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    if (!isUuid(id)) throw new ValidationError('Invalid adjustment note ID format');
    await defaultAdjustmentNoteService.deleteDraft(companyId, id, user.id);
    return res.status(200).json({ status: 'ok', deleted: true });
  })
);

// 6. AR Aging Report API
salesRoutes.get(
  '/ar/aging',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    const agingReport = await defaultArAgingService.getAgingReport(companyId);
    return res.status(200).json({ status: 'ok', agingReport });
  })
);

// 7. Customer statement (posted invoices, collections and returns with running balance)
salesRoutes.get(
  '/customers/:id/statement',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    const from = (req.query.from as string) || undefined;
    const to = (req.query.to as string) || undefined;
    const statement = await defaultCustomerStatementService.getStatement(companyId, req.params.id, from, to);
    return res.status(200).json({ status: 'ok', statement });
  })
);

// 8. Tax codes (named rates selectable on invoice lines)
salesRoutes.get(
  '/tax-codes',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    const taxCodes = await defaultTaxCodeService.list(companyId);
    return res.status(200).json({ status: 'ok', taxCodes });
  })
);

salesRoutes.post(
  '/tax-codes',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    const { code, nameAr, rate } = req.body || {};
    const taxCode = await defaultTaxCodeService.create(companyId, { code, nameAr, rate });
    return res.status(201).json({ status: 'ok', taxCode });
  })
);

salesRoutes.put(
  '/tax-codes/:id/active',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    const taxCode = await defaultTaxCodeService.setActive(companyId, req.params.id, req.body?.isActive);
    return res.status(200).json({ status: 'ok', taxCode });
  })
);

salesRoutes.get(
  '/quotations',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    const documents = await defaultSalesDocumentService.list(companyId, 'quotation' as SalesDocType);
    return res.status(200).json({ status: 'ok', documents });
  })
);

salesRoutes.post(
  '/quotations',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    assertOnlyKnownFields(req.body || {}, ['companyId', 'customerId', 'docDate', 'validUntil', 'memo', 'lines'], 'عرض السعر');
    for (const l of Array.isArray(req.body?.lines) ? req.body.lines : []) {
      assertOnlyKnownFields(l || {}, ['itemId', 'qty', 'unitPrice', 'taxRate', 'discountRate'], 'بند عرض السعر');
    }
    const { customerId, docDate, validUntil, memo, lines } = req.body || {};
    const document = await defaultSalesDocumentService.create(companyId, 'quotation' as SalesDocType, { customerId, docDate, validUntil, memo, lines }, user.id);
    return res.status(201).json({ status: 'ok', document });
  })
);

salesRoutes.put(
  '/quotations/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    assertOnlyKnownFields(req.body || {}, ['companyId', 'customerId', 'docDate', 'validUntil', 'memo', 'lines', 'expectedUpdatedAt'], 'عرض السعر');
    for (const l of Array.isArray(req.body?.lines) ? req.body.lines : []) {
      assertOnlyKnownFields(l || {}, ['itemId', 'qty', 'unitPrice', 'taxRate', 'discountRate'], 'بند المستند');
    }
    const { customerId, docDate, validUntil, memo, lines, expectedUpdatedAt } = req.body || {};
    if (typeof expectedUpdatedAt !== 'string' || expectedUpdatedAt.trim() === '') throw new ValidationError('expectedUpdatedAt مطلوب لتعديل المستند');
    const document = await defaultSalesDocumentService.update(companyId, 'quotation' as SalesDocType, req.params.id, { customerId, docDate, validUntil, memo, lines, expectedUpdatedAt }, user.id);
    return res.status(200).json({ status: 'ok', document });
  })
);

salesRoutes.post(
  '/quotations/:id/convert',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    assertOnlyKnownFields(req.body || {}, ['companyId'], 'الطلب');
    const document = await defaultSalesDocumentService.convertQuotationToOrder(companyId, req.params.id, user.id);
    return res.status(200).json({ status: 'ok', document });
  })
);

salesRoutes.post(
  '/quotations/:id/reject',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    assertOnlyKnownFields(req.body || {}, ['companyId'], 'الطلب');
    const document = await defaultSalesDocumentService.rejectQuotation(companyId, req.params.id, user.id);
    return res.status(200).json({ status: 'ok', document });
  })
);

salesRoutes.get(
  '/orders',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.query.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_READ, companyId);
    const documents = await defaultSalesDocumentService.list(companyId, 'order' as SalesDocType);
    return res.status(200).json({ status: 'ok', documents });
  })
);

salesRoutes.post(
  '/orders',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    assertOnlyKnownFields(req.body || {}, ['companyId', 'customerId', 'docDate', 'validUntil', 'memo', 'lines'], 'أمر البيع');
    for (const l of Array.isArray(req.body?.lines) ? req.body.lines : []) {
      assertOnlyKnownFields(l || {}, ['itemId', 'qty', 'unitPrice', 'taxRate', 'discountRate'], 'بند أمر البيع');
    }
    const { customerId, docDate, validUntil, memo, lines } = req.body || {};
    const document = await defaultSalesDocumentService.create(companyId, 'order' as SalesDocType, { customerId, docDate, validUntil, memo, lines }, user.id);
    return res.status(201).json({ status: 'ok', document });
  })
);

salesRoutes.put(
  '/orders/:id',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    assertOnlyKnownFields(req.body || {}, ['companyId', 'customerId', 'docDate', 'validUntil', 'memo', 'lines', 'expectedUpdatedAt'], 'أمر البيع');
    for (const l of Array.isArray(req.body?.lines) ? req.body.lines : []) {
      assertOnlyKnownFields(l || {}, ['itemId', 'qty', 'unitPrice', 'taxRate', 'discountRate'], 'بند المستند');
    }
    const { customerId, docDate, validUntil, memo, lines, expectedUpdatedAt } = req.body || {};
    if (typeof expectedUpdatedAt !== 'string' || expectedUpdatedAt.trim() === '') throw new ValidationError('expectedUpdatedAt مطلوب لتعديل المستند');
    const document = await defaultSalesDocumentService.update(companyId, 'order' as SalesDocType, req.params.id, { customerId, docDate, validUntil, memo, lines, expectedUpdatedAt }, user.id);
    return res.status(200).json({ status: 'ok', document });
  })
);

salesRoutes.post(
  '/orders/:id/invoice',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    assertOnlyKnownFields(req.body || {}, ['companyId'], 'الطلب');
    const document = await defaultSalesDocumentService.createInvoiceFromOrder(companyId, req.params.id, user.id);
    return res.status(200).json({ status: 'ok', document });
  })
);

salesRoutes.post(
  '/orders/:id/cancel',
  requireAuth,
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.user!;
    const companyId = (req.body?.companyId as string) || '';
    await assertSalesPermission(user, PERMISSIONS.SALES_WRITE, companyId);
    assertOnlyKnownFields(req.body || {}, ['companyId'], 'الطلب');
    const document = await defaultSalesDocumentService.cancelOrder(companyId, req.params.id, user.id);
    return res.status(200).json({ status: 'ok', document });
  })
);
