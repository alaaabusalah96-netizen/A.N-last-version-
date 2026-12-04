import { check, blocked, summary, CookieJarFetch, loginAs, resetLoopbackRateLimits, addTestMembership } from './lib/testkit.js';
import { createApp } from '../src/server/app.js';
import { defaultUserRepository } from '../src/server/auth/userRepository.js';
import { defaultCompanyRepository } from '../src/server/org/companyRepository.js';
import { defaultMembershipRepository } from '../src/server/org/membershipRepository.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { Server } from 'http';
import pg from 'pg';
import { buildPgConfig } from '../src/server/db/connection.js';

// Audit coverage for denied requests: a rejected permission check or a missing/invalid session must
// leave a security event, using only authenticated context (never the denied request's company id)
// and never the session token, cookie or payload.

interface AuditRow { action: string; actor_user_id: string | null; company_id: string | null; metadata: any }

async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('REFUSED: NODE_ENV=test only'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) {
    blocked('DATABASE_URL missing or not loopback. Audit denial coverage is BLOCKED.');
    process.exit(summary().exitCode);
  }
  const executor = await getDefaultExecutor();
  if (!executor) { blocked('Database executor unavailable.'); process.exit(summary().exitCode); }

  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const admin = await defaultUserRepository.createUser({ username: `aud_admin_${sfx}`, passwordHash: await hashPassword('Aud-Pass-12345'), role: 'platform_admin' as any });
  const company = await defaultCompanyRepository.create({ code: `AUD_${sfx}`, nameAr: 'شركة تدقيق', createdBy: admin.id });
  const limited = await defaultUserRepository.createUser({ username: `aud_lim_${sfx}`, passwordHash: await hashPassword('Aud-Pass-12345'), role: 'company_user' as any });
  await addTestMembership(defaultMembershipRepository, limited.id, company.id, 'company_user');

  const app = createApp();
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
  const mark = new Date().toISOString();

  try {
    await resetLoopbackRateLimits(executor);

    // 1) no session at all -> 401 from requireAuth
    const anon = new CookieJarFetch();
    const noSession = await anon.fetch(`${baseUrl}/api/sales/customers?companyId=${company.id}`);
    const noSessionBody = await noSession.json().catch(() => ({} as any));
    await check('D1: a request with no session is rejected with 401', noSession.status === 401, `status=${noSession.status}`);

    // 2) logged in but not allowed -> 403 thrown by the sales guard (goes through the error handler)
    const jar = new CookieJarFetch();
    const { csrfToken } = await loginAs(jar, baseUrl, `aud_lim_${sfx}`, 'Aud-Pass-12345');
    const sessionToken = jar.getCookie('an_session') || '';
    const salesDenied = await jar.fetch(`${baseUrl}/api/sales/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ companyId: company.id, code: `AUDC-${sfx}`, nameAr: 'عميل تدقيق' }),
    });
    const salesBody = await salesDenied.json().catch(() => ({} as any));
    await check('D2: the sales guard rejects with 403 and keeps its response shape',
      salesDenied.status === 403 && salesBody?.code === 'FORBIDDEN', `status=${salesDenied.status} code=${salesBody?.code}`);

    // 3) 403 straight from the permission middleware
    const middlewareDenied = await jar.fetch(`${baseUrl}/api/users?companyId=${company.id}`);
    await check('D3: the permission middleware rejects with 403', middlewareDenied.status === 403, `status=${middlewareDenied.status}`);

    // 3b) a denial whose untrusted values try to forge extra log lines (CR/LF, control characters, CWE-117).
    // Node's HTTP client refuses to send control characters in a header, so the values are handed to the
    // recorder directly: this tests the sanitiser, which is the defence being verified.
    const { recordSecurityDenial, SECURITY_EVENT } = await import('../src/server/audit/securityAudit.js');
    await recordSecurityDenial(SECURITY_EVENT.permissionDenied, {
      method: 'GET',
      path: '/api/sales/customers\r\nX-Injected: admin',
      userAgent: 'evil\tagent\u000bX-Injected: 1',
      reason: 'forged\r\nline',
      actorUserId: limited.id,
      permission: 'SALES_WRITE\u0007',
    });
    await check('D3b: a denial carrying CR/LF and control characters is recorded without throwing', true, 'recorded');

    // 4) what actually landed in the audit log.
    // audit_logs is tenant-guarded, so the app role cannot read rows that carry no company; read as the owner.
    const auditUrl = process.env.MIGRATION_DATABASE_URL || dbUrl;
    const auditClient = new pg.Client(buildPgConfig(auditUrl));
    await auditClient.connect();
    let rows: { rows: AuditRow[] };
    try {
      rows = await auditClient.query<AuditRow>(
        `SELECT action, actor_user_id, company_id, metadata FROM audit_logs WHERE created_at >= $1 ORDER BY created_at`,
        [mark],
      );
    } finally {
      await auditClient.end();
    }
    const denials = rows.rows.filter((r) => r.action.startsWith('authz.') || r.action.startsWith('auth.session'));
    const sessionEvents = denials.filter((r) => r.action === 'auth.session.invalid');
    const permissionEvents = denials.filter((r) => r.action === 'authz.permission.denied');

    await check('D4: the rejected session leaves an auth.session.invalid event', sessionEvents.length === 1,
      `events=${sessionEvents.length}`);
    await check('D5: the thrown 403 and the middleware 403 each leave an authz.permission.denied event',
      permissionEvents.some((r) => r.metadata?.reason === 'forbidden_thrown') &&
        permissionEvents.some((r) => r.metadata?.reason === 'missing_permission'),
      JSON.stringify(permissionEvents.map((r) => r.metadata?.reason ?? null)));
    await check('D6: denial events carry the authenticated actor and no company identity',
      permissionEvents.every((r) => r.actor_user_id === limited.id && r.company_id === null),
      JSON.stringify(permissionEvents.map((r) => ({ actor: r.actor_user_id, company: r.company_id }))));
    await check('D7: a caller-supplied company id is recorded only as metadata, never as the event company',
      permissionEvents.some((r) => r.metadata?.requestedCompanyId === company.id) &&
        permissionEvents.every((r) => r.company_id === null),
      JSON.stringify(permissionEvents.map((r) => ({ requested: r.metadata?.requestedCompanyId ?? null, company: r.company_id }))));
    const raw = JSON.stringify(denials);
    await check('D8: no session token, cookie or password is written to the audit log',
      !!sessionToken && !raw.includes(sessionToken) && !/"(cookie|password|token)"/i.test(raw));
    await check('D9: the recorded path carries no query string, so a query value cannot leak into the log',
      denials.length > 0 &&
        denials.every((r) => typeof r.metadata?.path === 'string' && !r.metadata.path.includes('?')) &&
        denials.some((r) => r.metadata?.path === '/api/users'),
      JSON.stringify(denials.map((r) => r.metadata?.path ?? null)));

    // 6) a failing audit store must not change the denial response or leave an unhandled rejection.
    let unhandled = 0;
    const onUnhandled = () => { unhandled += 1; };
    process.on('unhandledRejection', onUnhandled);
    const auditSvc = (await import('../src/server/audit/auditService.js')).defaultAuditService as any;
    const originalRecord = auditSvc.record.bind(auditSvc);
    auditSvc.record = async () => { throw new Error('audit store unavailable'); };
    const failingAnon = await new CookieJarFetch().fetch(`${baseUrl}/api/sales/customers?companyId=${company.id}`);
    const failingAnonBody = await failingAnon.json().catch(() => ({} as any));
    const failingThrown = await jar.fetch(`${baseUrl}/api/sales/customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({ companyId: company.id, code: `AUDF-${sfx}`, nameAr: 'عميل تدقيق ٢' }),
    });
    const failingThrownBody = await failingThrown.json().catch(() => ({} as any));
    auditSvc.record = originalRecord;
    await new Promise((resolve) => setTimeout(resolve, 150));
    process.off('unhandledRejection', onUnhandled);
    await check('D10: a failing audit store leaves both denial responses byte-identical and raises no unhandled rejection',
      failingAnon.status === noSession.status &&
        JSON.stringify(failingAnonBody) === JSON.stringify(noSessionBody) &&
        failingThrown.status === salesDenied.status &&
        JSON.stringify(failingThrownBody) === JSON.stringify(salesBody) &&
        unhandled === 0,
      `401=${failingAnon.status} same401=${JSON.stringify(failingAnonBody) === JSON.stringify(noSessionBody)} 403=${failingThrown.status} same403=${JSON.stringify(failingThrownBody) === JSON.stringify(salesBody)} unhandled=${unhandled}`);

    const flat = denials.flatMap((r) => Object.values(r.metadata || {}));
    await check('D11: no recorded metadata value keeps a control character, and the forged User-Agent was sanitised',
      flat.every((v) => typeof v !== 'string' || !/[\u0000-\u001f\u007f]/.test(v)) &&
        denials.some((r) => typeof r.metadata?.userAgent === 'string' && /evil\s+agent/.test(r.metadata.userAgent)),
      JSON.stringify(denials.map((r) => r.metadata?.userAgent ?? null)));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeAllExecutors().catch(() => {});
  }

  const s = summary();
  console.log(`passed=${s.passed} failed=${s.failed} blocked=${s.blocked}`);
  process.exit(s.exitCode);
}

main().catch(async (e) => { console.error(e); try { await closeAllExecutors(); } catch {} process.exit(1); });
