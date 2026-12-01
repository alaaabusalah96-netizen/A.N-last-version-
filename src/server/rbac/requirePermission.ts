import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from '../auth/authMiddleware.js';
import { PermissionCode } from './permissions.js';
import { defaultRbacService, RbacService } from './rbacService.js';
import { wrap } from '../http/asyncHandler.js';
import { isUuid } from '../http/validators.js';
import { ValidationError } from '../http/errors.js';
import { recordSecurityDenial, SECURITY_EVENT } from '../audit/securityAudit.js';

/**
 * Middleware factory requiring a specific permission.
 * Validates against user role and optional company context (from params only).
 * Returns 403 Forbidden if not authorized.
 */
export function requirePermission(
  permission: PermissionCode,
  rbacService: RbacService = defaultRbacService
) {
  return wrap(async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      await recordSecurityDenial(SECURITY_EVENT.sessionInvalid, {
        method: req.method,
        path: `${req.baseUrl || ''}${req.path}`,
        ip: req.ip,
        userAgent: req.headers?.['user-agent'] as string | undefined,
        reason: 'no_user_context',
      });
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Authentication required before checking permissions',
      });
      return;
    }

    const companyId = req.params.companyId || req.params.id;

    if (companyId) {
      if (!isUuid(companyId)) {
        throw new ValidationError('Invalid company ID format');
      }
    }

    const allowed = await rbacService.hasPermission(req.user, permission, companyId);
    if (!allowed) {
      await recordSecurityDenial(SECURITY_EVENT.permissionDenied, {
        method: req.method,
        path: `${req.baseUrl || ''}${req.path}`,
        ip: req.ip,
        userAgent: req.headers?.['user-agent'] as string | undefined,
        actorUserId: req.user.id,
        permission,
        reason: 'missing_permission',
        requestedCompanyId: companyId || null,
      });
      res.status(403).json({
        error: 'Forbidden',
        code: 'FORBIDDEN',
        message: `Missing required permission: '${permission}'`,
      });
      return;
    }

    next();
  });
}
