import { Router, Response } from 'express';
import { AuthenticatedRequest, requireAuth } from '../auth/authMiddleware.js';
import { defaultCompanySettingsService } from '../org/companySettingsService.js';
import { wrap } from '../http/asyncHandler.js';
import { requirePermission } from '../rbac/requirePermission.js';
import { PERMISSIONS } from '../rbac/permissions.js';
import { ValidationError } from '../http/errors.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import {
  listDocumentNumberingPolicies,
  upsertDocumentNumberingPolicy,
} from '../numbering/documentNumberingPolicy.js';

// Account-mapping fields: these (and only these) can be saved with accounting.mapping.write.
export const ACCOUNT_MAPPING_FIELDS = [
  'inventoryAccountId',
  'purchasesClearingAccountId',
  'accountsPayableAccountId',
  'inventoryAdjustmentAccountId',
  'openingBalanceEquityAccountId',
  'custodyReceivableAccountId',
  'cogsAccountId',
  'salesReturnsAccountId',
  'operatingExpenseAccountId',
  'accountsReceivableAccountId',
  'salesRevenueAccountId',
  'vatPayableAccountId',
  'vatInputAccountId',
] as const;

export const companySettingsRoutes = Router({ mergeParams: true });

// GET /api/companies/:companyId/settings
companySettingsRoutes.get('/settings',
  requireAuth,
  requirePermission(PERMISSIONS.COMPANY_SETTINGS_READ),
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const { companyId } = req.params;
    const settings = await defaultCompanySettingsService.getSettings(companyId);
    return res.status(200).json({ status: 'ok', settings });
  })
);

// PUT /api/companies/:companyId/settings
companySettingsRoutes.put('/settings',
  requireAuth,
  requirePermission(PERMISSIONS.COMPANY_SETTINGS_WRITE),
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const { companyId } = req.params;
    const actorId = req.user!.id;
    const settings = await defaultCompanySettingsService.upsertSettings(actorId, companyId, req.body);
    return res.status(200).json({ status: 'ok', settings });
  })
);

// GET /api/companies/:companyId/settings/mapping
// The mapping fields only, for roles that own the chart mapping but may not read the whole company settings.
companySettingsRoutes.get('/settings/mapping',
  requireAuth,
  requirePermission(PERMISSIONS.ACCOUNTING_MAPPING_WRITE),
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const { companyId } = req.params;
    const settings = (await defaultCompanySettingsService.getSettings(companyId)) as unknown as Record<string, unknown>;
    const mapping: Record<string, unknown> = {};
    for (const k of ACCOUNT_MAPPING_FIELDS) mapping[k] = settings?.[k] ?? null;
    return res.status(200).json({ status: 'ok', settings: mapping });
  })
);

// PUT /api/companies/:companyId/settings/mapping
// Accounting-mapping fields only, for roles that own the chart mapping but not the whole company settings.
companySettingsRoutes.put('/settings/mapping',
  requireAuth,
  requirePermission(PERMISSIONS.ACCOUNTING_MAPPING_WRITE),
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const { companyId } = req.params;
    const actorId = req.user!.id;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const allowed = new Set<string>(ACCOUNT_MAPPING_FIELDS);
    const extra = Object.keys(body).filter((k) => !allowed.has(k));
    if (extra.length > 0) {
      throw new ValidationError(`هذا المسار يقبل حقول الربط المحاسبي فقط. حقول غير مسموحة: ${extra.join(', ')}`);
    }
    if (Object.keys(body).length === 0) {
      throw new ValidationError('لا توجد حقول ربط محاسبي للحفظ');
    }
    const settings = await defaultCompanySettingsService.upsertSettings(actorId, companyId, body);
    return res.status(200).json({ status: 'ok', settings });
  })
);

// Per-company document numbering (table document_numbering_policies): the prefix, width, mode,
// allocation point and fiscal-year reset of every document type's number.
const NUMBERING_POLICY_FIELDS = new Set(['mode', 'prefix', 'numberWidth', 'allocationPoint', 'fiscalYearReset']);

// GET /api/companies/:companyId/settings/numbering
// Every document type the allocator knows, with the company's policy merged over the code defaults.
companySettingsRoutes.get('/settings/numbering',
  requireAuth,
  requirePermission(PERMISSIONS.COMPANY_SETTINGS_READ),
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const { companyId } = req.params;
    const policies = await withTenantTransaction(companyId, (tx) => listDocumentNumberingPolicies(tx, companyId));
    return res.status(200).json({ status: 'ok', policies });
  })
);

// PUT /api/companies/:companyId/settings/numbering/:docType
companySettingsRoutes.put('/settings/numbering/:docType',
  requireAuth,
  requirePermission(PERMISSIONS.COMPANY_SETTINGS_WRITE),
  wrap(async (req: AuthenticatedRequest, res: Response) => {
    const { companyId } = req.params;
    const docType = decodeURIComponent(req.params.docType || '');
    const actorId = req.user!.id;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const extra = Object.keys(body).filter((k) => !NUMBERING_POLICY_FIELDS.has(k));
    if (extra.length > 0) {
      throw new ValidationError(`هذا المسار يقبل حقول الترقيم فقط. حقول غير مسموحة: ${extra.join(', ')}`);
    }
    const policy = await upsertDocumentNumberingPolicy(companyId, docType, body, actorId);
    return res.status(200).json({ status: 'ok', policy });
  })
);
