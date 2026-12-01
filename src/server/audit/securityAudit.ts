import { defaultAuditService } from './auditService.js';

// Security events for denied requests. Only authenticated context is used as an identity: the actor
// comes from the validated session, and the company is left empty because a denied request's company
// id is caller-supplied. Credentials, cookies and payloads are never written.
export const SECURITY_EVENT = {
  sessionInvalid: 'auth.session.invalid',
  permissionDenied: 'authz.permission.denied',
} as const;

export type SecurityEventAction = typeof SECURITY_EVENT[keyof typeof SECURITY_EVENT];

export interface DenialContext {
  method?: string;
  path?: string;
  ip?: string;
  userAgent?: string;
  actorUserId?: string | null;
  permission?: string;
  reason: string;
  requestedCompanyId?: string | null;
}

const AUDIT_WRITE_TIMEOUT_MS = 250;

// OWASP Logging Cheat Sheet (Log Injection, CWE-117): untrusted values must not carry CR/LF or other
// control characters into the record, and their length must be bounded.
function clean(value: unknown, max: number): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, max);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function recordSecurityDenial(action: SecurityEventAction, ctx: DenialContext): Promise<void> {
  try {
    const metadata: Record<string, unknown> = {
      reason: clean(ctx.reason, 60),
      method: clean(ctx.method, 12),
      path: clean(ctx.path, 300).replace(/\/+$/, '') || '/',
    };
    if (ctx.permission) metadata.permission = clean(ctx.permission, 120);
    if (ctx.requestedCompanyId && UUID.test(ctx.requestedCompanyId)) {
      metadata.requestedCompanyId = ctx.requestedCompanyId;
    }
    if (ctx.userAgent) metadata.userAgent = clean(ctx.userAgent, 200);

    // Bounded wait: a slow or hanging audit store must not delay the denial the caller receives.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, AUDIT_WRITE_TIMEOUT_MS); });
    try {
      await Promise.race([
        defaultAuditService.record(
          {
            actorUserId: ctx.actorUserId || null,
            companyId: null,
            action,
            entityType: 'request',
            ipAddress: ctx.ip,
            metadata,
          },
          { mode: 'best_effort' },
        ),
        timeout,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (err) {
    // A denial must never turn into a server error because the audit write failed.
    console.error('[securityAudit] failed to record denial:', err instanceof Error ? err.message : err);
  }
}
