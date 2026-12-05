import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { AppError, CorsOriginError } from './errors.js';
import { redactSecrets, emitOpsAlert } from '../ops/opsAlerts.js';
import { ForbiddenError, UnauthorizedError } from './errors.js';
import { recordSecurityDenial, SECURITY_EVENT } from '../audit/securityAudit.js';

export interface ExtendedRequest extends Request {
  requestId?: string;
  user?: any;
  companyId?: string;
}

const REQUEST_ID_REGEX = /^[A-Za-z0-9._-]{8,64}$/;

export function requestIdMiddleware(req: ExtendedRequest, res: Response, next: NextFunction): void {
  const incomingId = req.headers['x-request-id'];
  const isValid = typeof incomingId === 'string' && REQUEST_ID_REGEX.test(incomingId.trim());
  const requestId = isValid ? (incomingId as string).trim() : crypto.randomUUID();

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}

function sanitizeErrorText(input: string): string {
  return redactSecrets(input);
}


/** Postgres SQLSTATE is five characters; anything else (Node errno strings like ECONNREFUSED) is not one. */
const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * The parts of a server error that are safe to hand back: names of things, never values, SQL text or a stack.
 * `detail` and `where` are deliberately excluded - the driver puts column values and the failing statement in them.
 */
function safeDiagnostic(err: any): Record<string, string> | null {
  if (!err || typeof err !== 'object') return null;
  const out: Record<string, string> = {};
  if (typeof err.code === 'string' && SQLSTATE.test(err.code)) out.sqlState = err.code;
  if (typeof err.table === 'string' && err.table) out.table = err.table;
  if (typeof err.constraint === 'string' && err.constraint) out.constraint = err.constraint;
  if (typeof err.column === 'string' && err.column) out.column = err.column;
  if (typeof err.step === 'string' && err.step) out.step = err.step;
  return Object.keys(out).length ? out : null;
}

export async function errorHandler(
  err: any,
  req: ExtendedRequest,
  res: Response,
  _next: NextFunction
): Promise<void> {
  const requestId = req.requestId || 'unknown-request';
  const rawMessage = err instanceof Error ? err.message : String(err);
  const safeMessage = sanitizeErrorText(rawMessage);
  const safeCode = err?.code ? ` | Code: ${String(err.code)}` : '';
  console.error(`[ErrorHandler] RequestId: ${requestId} | Method: ${req.method} | Path: ${req.path}${safeCode} | Message: ${safeMessage}`);

  if (res.headersSent) {
    return;
  }

  const message = err instanceof Error ? err.message : String(err);
  const code = err?.code;

  // Security events for denials thrown by services and guards (middleware denials record their own).
  if (err instanceof ForbiddenError || err instanceof UnauthorizedError) {
    const permission = err instanceof ForbiddenError ? /'([^']+)'/.exec(err.message)?.[1] : undefined;
    const requestedCompanyId = (req.params as any)?.companyId || (req.query as any)?.companyId || (req as any).body?.companyId || null;
    await recordSecurityDenial(
      err instanceof ForbiddenError ? SECURITY_EVENT.permissionDenied : SECURITY_EVENT.sessionInvalid,
      {
        method: req.method,
        path: `${req.baseUrl || ''}${req.path}`,
        ip: req.ip,
        userAgent: req.headers?.['user-agent'] as string | undefined,
        actorUserId: (req as any).user?.id ?? null,
        permission,
        reason: err instanceof ForbiddenError ? 'forbidden_thrown' : 'unauthorized_thrown',
        requestedCompanyId: typeof requestedCompanyId === 'string' ? requestedCompanyId : null,
      },
    );
  }

  // CORS Origin Error (identify strictly via CorsOriginError or code CORS_FORBIDDEN)
  if (err instanceof CorsOriginError || code === 'CORS_FORBIDDEN') {
    res.status(403).json({
      error: 'Forbidden',
      code: 'CORS_FORBIDDEN',
      message: 'مصدر الطلب غير مسموح به',
    });
    return;
  }

  // DB Unavailable / Tenant Context Required
  if (message.startsWith('DB_UNAVAILABLE') || message.startsWith('TENANT_CONTEXT_REQUIRED')) {
    if (message.startsWith('DB_UNAVAILABLE')) {
      emitOpsAlert({ severity: 'critical', event: 'db_unavailable', requestId, detail: safeMessage });
    }
    res.status(503).json({
      error: 'Service Unavailable',
      code: 'DB_UNAVAILABLE',
    });
    return;
  }

  // Body larger than the parser limit (body-parser PayloadTooLargeError, type "entity.too.large").
  // This is the caller's fault, not a server failure: answer 413 and raise no ops alert.
  if (err?.type === 'entity.too.large' || (err?.status === 413 && /too large|entity\.too\.large/i.test(message))) {
    res.status(413).json({
      error: 'Payload Too Large',
      code: 'PAYLOAD_TOO_LARGE',
    });
    return;
  }

  // Body parser syntax error
  if (err instanceof SyntaxError && 'body' in err && (err as any).status === 400) {
    res.status(400).json({
      error: 'Bad Request',
      code: 'INVALID_JSON',
    });
    return;
  }

  // Postgres unique constraint violation
  if (code === '23505') {
    res.status(409).json({
      error: 'Conflict',
      code: 'CONFLICT',
    });
    return;
  }

  // Postgres transient transaction failures: serialization_failure (40001) and deadlock_detected (40P01).
  // Postgres aborted the statement because it lost a race and expects the client to try again, so this is
  // not a server fault and must not read as 500. The client gets 409 with a retryable code; the tenant
  // transaction runner already retries these once on the server side.
  if (code === '40001' || code === '40P01') {
    res.status(409).json({
      error: 'Conflict',
      code: 'CONFLICT_RETRY',
    });
    return;
  }

  // Postgres invalid UUID representation
  if (code === '22P02') {
    res.status(400).json({
      error: 'Bad Request',
      code: 'INVALID_UUID',
    });
    return;
  }

  // Postgres rejected a value that came from the request: bad date or time text, negative OFFSET or LIMIT.
  // That is the caller's mistake, not a server failure: answer 400 and raise no critical ops alert.
  if (code === '22007' || code === '22008' || code === '2201X' || code === '2201W') {
    res.status(400).json({
      error: 'Bad Request',
      code: 'INVALID_INPUT',
    });
    return;
  }

  // AppError instance
  if (err instanceof AppError) {
    const isServerError = err.statusCode >= 500;
    const clientMessage = isServerError ? 'Service Unavailable' : err.message;
    // One shape for every refusal: a stable code and the human message under BOTH keys the screens
    // read (`message` and the legacy `error`). The request id travels in a header, never in the body:
    // a refusal body must stay byte-identical between requests (an audit-store failure must not
    // change what a denial looks like), and a per-request field would break that.
    if (requestId) {
      try { res.setHeader('x-request-id', String(requestId)); } catch { /* headers already sent */ }
    }
    res.status(err.statusCode).json({
      code: err.code,
      message: clientMessage,
      error: clientMessage,
    });
    return;
  }

  // Generic internal server error.
  // The log gets everything; the response gets structure without values: a support ticket can name the
  // SQLSTATE, table, constraint and failing step from the body alone, and nothing sensitive travels.
  const sanitizedStack = typeof (err as any)?.stack === 'string' ? sanitizeErrorText(String((err as any).stack)) : '';
  console.error(
    `[error] requestId=${requestId} ${(err as any)?.name || 'Error'}: ${safeMessage}${sanitizedStack ? `\n${sanitizedStack}` : ''}`
  );
  emitOpsAlert({ severity: 'critical', event: 'internal_error', requestId, detail: safeMessage });
  const diagnostic = safeDiagnostic(err);
  res.status(500).json({
    error: 'Internal Server Error',
    message: 'خطأ غير متوقع على السيرفر، ولم يتم تنفيذ العملية.',
    code: 'INTERNAL',
    requestId,
    ...(diagnostic ? { diagnostic } : {}),
  });
}
