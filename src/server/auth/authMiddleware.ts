import { Request, Response, NextFunction } from 'express';
import { defaultAuthService } from './authService.js';
import { User } from './userStore.js';
import { wrap } from '../http/asyncHandler.js';
import { recordSecurityDenial, SECURITY_EVENT } from '../audit/securityAudit.js';

export interface AuthenticatedRequest extends Request {
  user?: Omit<User, 'passwordHash'>;
  sessionId?: string;
}

export function getSessionCookieName(): string {
  return process.env.SESSION_COOKIE_NAME || 'an_session';
}

/**
 * Middleware requiring a valid active session.
 * Reads token from httpOnly cookie (or Bearer Authorization header).
 * Rejects inactive users with 401.
 */
export const requireAuth = wrap(async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const cookieName = getSessionCookieName();
  let token = req.cookies?.[cookieName];

  if (!token && req.headers.authorization) {
    const authHeader = req.headers.authorization;
    if (authHeader.startsWith('Bearer ')) {
      token = authHeader.substring(7).trim();
    }
  }

  if (!token) {
    await recordSecurityDenial(SECURITY_EVENT.sessionInvalid, {
      method: req.method,
      path: `${req.baseUrl || ''}${req.path}`,
      ip: req.ip,
      userAgent: req.headers?.['user-agent'] as string | undefined,
      reason: 'missing_session',
    });
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Authentication session required',
    });
    return;
  }

  const user = await defaultAuthService.getSessionUser(token);
  if (!user || (user as any).isActive === false) {
    await recordSecurityDenial(SECURITY_EVENT.sessionInvalid, {
      method: req.method,
      path: `${req.baseUrl || ''}${req.path}`,
      ip: req.ip,
      userAgent: req.headers?.['user-agent'] as string | undefined,
      actorUserId: user?.id ?? null,
      reason: user ? 'inactive_user' : 'invalid_session',
    });
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Session has expired or is invalid',
    });
    return;
  }

  req.user = user;
  req.sessionId = token;
  next();
});
