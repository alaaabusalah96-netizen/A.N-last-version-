import { Router, Response } from 'express';
import { AuthenticatedRequest, requireAuth } from '../auth/authMiddleware.js';
import { PERMISSIONS } from '../rbac/permissions.js';
import { defaultCompanyStore } from '../org/companyStore.js';
import { defaultRbacService } from '../rbac/rbacService.js';
import { wrap } from '../http/asyncHandler.js';
import { isUuid } from '../http/validators.js';
import { ValidationError, ForbiddenError, NotFoundError } from '../http/errors.js';
import { defaultFixedAssetService } from '../assets/fixedAssetService.js';

export const fixedAssetRoutes = Router();

async function assertPermission(user: AuthenticatedRequest['user'], permission: string, companyId: string): Promise<void> {
  if (!companyId || !isUuid(companyId)) throw new ValidationError('Invalid or missing company ID format');
  const company = await defaultCompanyStore.getById(companyId);
  if (!company) throw new NotFoundError('Company not found');
  const allowed = await defaultRbacService.hasPermission(user!, permission, companyId);
  if (!allowed) throw new ForbiddenError('ليس لديك صلاحية لتنفيذ هذه العملية');
}
const cid = (req: AuthenticatedRequest) => ((req.body?.companyId as string) || (req.query.companyId as string) || '');
const isPA = (req: AuthenticatedRequest) => (req.user as any)?.role === 'platform_admin';

fixedAssetRoutes.get('/classes', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_READ, companyId);
  return res.status(200).json({ status: 'ok', classes: await defaultFixedAssetService.listClasses(companyId) });
}));
fixedAssetRoutes.post('/classes', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_WRITE, companyId);
  return res.status(201).json({ status: 'ok', class: await defaultFixedAssetService.createClass(companyId, req.body || {}, req.user!.id) });
}));
fixedAssetRoutes.get('/', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_READ, companyId);
  return res.status(200).json({ status: 'ok', assets: await defaultFixedAssetService.listAssets(companyId) });
}));
fixedAssetRoutes.post('/', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_WRITE, companyId);
  return res.status(201).json({ status: 'ok', asset: await defaultFixedAssetService.createAsset(companyId, req.body || {}, req.user!.id) });
}));
fixedAssetRoutes.get('/runs', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_READ, companyId);
  return res.status(200).json({ status: 'ok', runs: await defaultFixedAssetService.listRuns(companyId) });
}));
fixedAssetRoutes.get('/depreciation/preview', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_READ, companyId);
  return res.status(200).json({ status: 'ok', preview: await defaultFixedAssetService.preview(companyId, String(req.query.periodEnd || '')) });
}));
fixedAssetRoutes.post('/depreciation/run', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_DEPRECIATE, companyId);
  return res.status(201).json({ status: 'ok', result: await defaultFixedAssetService.postRun(companyId, String(req.body?.periodEnd || ''), req.user!.id, isPA(req)) });
}));
fixedAssetRoutes.get('/:id/reviews', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_READ, companyId);
  return res.status(200).json({ status: 'ok', reviews: await defaultFixedAssetService.listReviews(companyId, String(req.params.id)) });
}));
fixedAssetRoutes.get('/:id/history', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_READ, companyId);
  return res.status(200).json({ status: 'ok', history: await defaultFixedAssetService.listHistory(companyId, String(req.params.id)) });
}));
fixedAssetRoutes.post('/:id/reviews', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_WRITE, companyId);
  return res.status(201).json({ status: 'ok', review: await defaultFixedAssetService.createReview(companyId, String(req.params.id), req.body || {}, req.user!.id) });
}));
fixedAssetRoutes.get('/disposals', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_READ, companyId);
  return res.status(200).json({ status: 'ok', disposals: await defaultFixedAssetService.listDisposals(companyId) });
}));
fixedAssetRoutes.post('/:id/dispose', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_WRITE, companyId);
  return res.status(201).json({ status: 'ok', disposal: await defaultFixedAssetService.disposeAsset(companyId, String(req.params.id), req.body || {}, req.user!.id, isPA(req)) });
}));
fixedAssetRoutes.get('/components', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_READ, companyId);
  return res.status(200).json({ status: 'ok', components: await defaultFixedAssetService.listComponents(companyId) });
}));
fixedAssetRoutes.post('/:id/components', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_WRITE, companyId);
  return res.status(201).json({ status: 'ok', component: await defaultFixedAssetService.createComponent(companyId, String(req.params.id), req.body || {}, req.user!.id, isPA(req)) });
}));
fixedAssetRoutes.get('/part-replacements', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_READ, companyId);
  return res.status(200).json({ status: 'ok', replacements: await defaultFixedAssetService.listPartReplacements(companyId) });
}));
fixedAssetRoutes.post('/:id/replace-part', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_WRITE, companyId);
  return res.status(201).json({ status: 'ok', replacement: await defaultFixedAssetService.replacePart(companyId, String(req.params.id), req.body || {}, req.user!.id, isPA(req)) });
}));
fixedAssetRoutes.get('/impairments', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_READ, companyId);
  return res.status(200).json({ status: 'ok', impairments: await defaultFixedAssetService.listImpairments(companyId) });
}));
fixedAssetRoutes.get('/impairment-reversals', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_READ, companyId);
  return res.status(200).json({ status: 'ok', reversals: await defaultFixedAssetService.listImpairmentReversals(companyId) });
}));
fixedAssetRoutes.post('/:id/impairment-reversal', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_WRITE, companyId);
  return res.status(201).json({ status: 'ok', reversal: await defaultFixedAssetService.reverseImpairment(companyId, String(req.params.id), req.body || {}, req.user!.id, isPA(req)) });
}));
fixedAssetRoutes.post('/:id/impairment', requireAuth, wrap(async (req: AuthenticatedRequest, res: Response) => {
  const companyId = cid(req); await assertPermission(req.user, PERMISSIONS.ASSETS_WRITE, companyId);
  return res.status(201).json({ status: 'ok', impairment: await defaultFixedAssetService.recordImpairment(companyId, String(req.params.id), req.body || {}, req.user!.id, isPA(req)) });
}));
