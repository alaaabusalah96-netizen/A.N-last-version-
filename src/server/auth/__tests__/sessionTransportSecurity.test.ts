import http from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { requireAuth, getSessionCookieName } from '../authMiddleware.js';
import { defaultAuthService } from '../authService.js';
import { applySecurityMiddleware } from '../../http/securityMiddleware.js';
import { createCsrfProtection } from '../../security/csrfProtection.js';
import { authRoutes } from '../../routes/authRoutes.js';
import { defaultRateLimitStore } from '../../security/rateLimitStore.js';
import { defaultAuditService } from '../../audit/auditService.js';
import { apiFetch } from '../../../lib/apiClient.js';

vi.mock('../authService.js', () => ({ defaultAuthService: { getSessionUser: vi.fn(), login: vi.fn(), logout: vi.fn() } }));

// In-process HTTP only. No external service or database is used.
describe('Session transport security regression', () => {
  const originalEnv = { ...process.env };
  let server: http.Server;
  let baseUrl: string;
  const lookup = vi.mocked(defaultAuthService.getSessionUser);

  beforeAll(async () => {
    process.env.NODE_ENV = 'production';
    const app = express();
    applySecurityMiddleware(app);
    app.use(cookieParser());
    app.use(express.json());
    app.use('/auth', authRoutes);
    app.get('/probe', requireAuth, (_req, res) => res.json({ ok: true }));
    app.post('/mutation', createCsrfProtection({
      secret: 'local-test-csrf-secret-over-32-characters', strict: true,
      sessionCookieName: 'an_session',
    }), requireAuth, (_req, res) => res.json({ ok: true }));
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        resolve();
      });
    });
  });

  beforeEach(() => {
    process.env.NODE_ENV = 'production';
    delete process.env.SESSION_COOKIE_NAME;
    lookup.mockReset();
    lookup.mockImplementation(async (token) => token === 'valid-session'
      ? { id: 'test-user', username: 'tester', role: 'user', isActive: true } as any : null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  });

  it('Helmet already sends HSTS on the production HTTP response', async () => {
    const res = await fetch(`${baseUrl}/probe`);
    expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
  });

  it('accepts a valid cookie session', async () => {
    const res = await fetch(`${baseUrl}/probe`, { headers: { Cookie: 'an_session=valid-session' } });
    expect(res.status).toBe(200);
    expect(lookup).toHaveBeenCalledWith('valid-session');
  });

  it('Bearer uses the same active session lookup as cookies', async () => {
    const res = await fetch(`${baseUrl}/probe`, { headers: { Authorization: 'Bearer valid-session' } });
    expect(res.status).toBe(200);
    expect(lookup).toHaveBeenCalledWith('valid-session');
  });

  it('rejects an expired or revoked Bearer session', async () => {
    const res = await fetch(`${baseUrl}/probe`, { headers: { Authorization: 'Bearer revoked-session' } });
    expect(res.status).toBe(401);
    expect(lookup).toHaveBeenCalledWith('revoked-session');
  });

  it('an invalid cookie cannot fall back to a valid Bearer', async () => {
    const res = await fetch(`${baseUrl}/probe`, { headers: {
      Cookie: 'an_session=revoked-session', Authorization: 'Bearer valid-session',
    } });
    expect(res.status).toBe(401);
    expect(lookup).toHaveBeenCalledExactlyOnceWith('revoked-session');
  });

  it('rejects inactive users even with a valid session token', async () => {
    lookup.mockResolvedValue({ id: 'inactive-user', isActive: false } as any);
    const res = await fetch(`${baseUrl}/probe`, { headers: { Authorization: 'Bearer valid-session' } });
    expect(res.status).toBe(401);
  });

  it('Bearer header cannot exempt cookie-authenticated mutations from CSRF', async () => {
    const res = await fetch(`${baseUrl}/mutation`, { method: 'POST', headers: {
      Cookie: 'an_session=valid-session', Authorization: 'Bearer valid-session',
      Origin: 'https://erp-platform-foundation.ai.studio',
    } });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('CSRF_INVALID');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('the Bearer-only CSRF exemption still rejects an invalid session at auth', async () => {
    const res = await fetch(`${baseUrl}/mutation`, { method: 'POST', headers: {
      Authorization: 'Bearer revoked-session',
    } });
    expect(res.status).toBe(401);
  });

  it('production login sets HttpOnly Secure host-only cookie and logout clears the same path', async () => {
    vi.spyOn(defaultRateLimitStore, 'isBlocked').mockResolvedValue({ blocked: false });
    vi.spyOn(defaultRateLimitStore, 'clearUser').mockResolvedValue(undefined);
    vi.spyOn(defaultAuditService, 'record').mockResolvedValue(undefined as any);
    vi.mocked(defaultAuthService.login).mockResolvedValue({
      session: { id: 'valid-session', expiresAt: new Date(Date.now() + 3600000) },
      user: { id: 'test-user', username: 'tester', role: 'user' },
    } as any);
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'tester', password: 'local-test-password' }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.getSetCookie().find(value => value.startsWith('an_session='))!;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toMatch(/Domain=/i);
    const body = await login.json();
    expect(body).not.toHaveProperty('session');
    expect(body).not.toHaveProperty('token');
    expect(body).not.toHaveProperty('sessionToken');
    const logout = await fetch(`${baseUrl}/auth/logout`, { method: 'POST' });
    expect(logout.status).toBe(200);
    const cleared = logout.headers.getSetCookie().find(value => value.startsWith('an_session='))!;
    expect(cleared).toContain('Path=/');
    expect(cleared).toContain('Secure');
    expect(cleared).toContain('HttpOnly');
    expect(cleared).not.toMatch(/Domain=/i);
  });

  it('the default cookie name remains compatible and can be configured', () => {
    expect(getSessionCookieName()).toBe('an_session');
    process.env.SESSION_COOKIE_NAME = '__Host-an_session';
    expect(getSessionCookieName()).toBe('__Host-an_session');
  });

  it('the UI API client sends cookies and does not create an Authorization header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"ok":true}', {
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    await apiFetch('/api/auth/me');
    const [, init] = fetchMock.mock.calls[0];
    expect(init.credentials).toBe('include');
    expect(new Headers(init.headers).has('authorization')).toBe(false);
  });
});
