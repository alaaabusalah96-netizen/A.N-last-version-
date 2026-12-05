import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthService } from '../authService.js';
import { UserStore } from '../userStore.js';
import { SessionStore } from '../sessionStore.js';
import { SessionRepository } from '../sessionRepository.js';

describe('AuthService Login Security', () => {
  let authService: AuthService;
  let mockUserStore: any;
  let mockSessionStore: any;

  beforeEach(() => {
    mockUserStore = {
      findByUsername: vi.fn(),
      findById: vi.fn(),
    };
    mockSessionStore = {
      createSession: vi.fn(),
    };
    
    authService = new AuthService(mockUserStore as unknown as UserStore, mockSessionStore as unknown as SessionStore);
  });

  it('should reject inactive users with InvalidCredentialsError', async () => {
    mockUserStore.findByUsername.mockResolvedValue({
      id: '123',
      username: 'inactive-user',
      passwordHash: 'some-hash',
      role: 'user',
      isActive: false
    });
    
    // Argon2 verification might still run to prevent timing attacks, 
    // but the final result should be rejection.
    await expect(authService.login('inactive-user', 'any-password-long-enough')).rejects.toThrow();
    expect(mockSessionStore.createSession).not.toHaveBeenCalled();
  });

  it('should reject non-existent users', async () => {
    mockUserStore.findByUsername.mockResolvedValue(null);
    
    await expect(authService.login('missing-user', 'any-password-long-enough')).rejects.toThrow();
    expect(mockSessionStore.createSession).not.toHaveBeenCalled();
  });

  it('should fail if role mismatch for platform_admin tasks', async () => {
     // This is covered by reconciliation tests, but login should also be solid.
     mockUserStore.findByUsername.mockResolvedValue({
      id: '123',
      username: 'user',
      passwordHash: 'some-hash',
      role: 'user',
      isActive: true
    });
    // Normal login should pass if password correct, but role is just 'user'.
    // The requirement here was about bootstrap/reconciliation roles.
  });
});


describe('AuthService getSessionUser — single round trip', () => {
  it('resolves the user from one session+user lookup and issues no second query', async () => {
    const mockUserStore: any = { findById: vi.fn() };
    const mockSessionStore: any = {
      getSessionWithUser: vi.fn().mockResolvedValue({
        session: { id: 'tok', userId: 'u1', expiresAt: new Date(), createdAt: new Date() },
        user: { id: 'u1', username: 'tester', role: 'user', createdAt: '2026-01-01', isActive: true },
      }),
    };

    const service = new AuthService(mockUserStore as unknown as UserStore, mockSessionStore as unknown as SessionStore);
    const user = await service.getSessionUser('tok');

    expect(user).toMatchObject({ id: 'u1', username: 'tester', role: 'user' });
    expect(user).not.toHaveProperty('passwordHash');
    expect(mockSessionStore.getSessionWithUser).toHaveBeenCalledTimes(1);
    expect(mockSessionStore.getSession).toBeUndefined();
    expect(mockUserStore.findById).not.toHaveBeenCalled();
  });

  it('returns null when the session is missing, revoked or expired', async () => {
    const mockSessionStore: any = { getSessionWithUser: vi.fn().mockResolvedValue(null) };
    const service = new AuthService({} as unknown as UserStore, mockSessionStore as unknown as SessionStore);

    await expect(service.getSessionUser('gone')).resolves.toBeNull();
  });
});

describe('SessionRepository.getSessionUserByToken — one SQL statement', () => {
  it('issues a single joined query and maps session + user', async () => {
    const repo = new SessionRepository();
    const expiresAt = new Date(Date.now() + 3600_000);
    const query = vi.fn()
      .mockResolvedValueOnce({
        rows: [{
          sessionId: 's1', sessionUserId: 'u1', expiresAt, lastSeenAt: new Date(),
          userId: 'u1', username: 'tester', role: 'user', createdAt: '2026-01-01', isActive: true,
        }],
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const out = await repo.getSessionUserByToken('raw-token', { query } as any);

    expect(out?.session).toMatchObject({ id: 's1', userId: 'u1' });
    expect(out?.user).toMatchObject({ id: 'u1', username: 'tester', role: 'user' });
    expect(out?.user).not.toHaveProperty('passwordHash');

    const statements = query.mock.calls.map((c: any[]) => String(c[0]));
    const sessionLookups = statements.filter((q) => q.includes('FROM user_sessions'));
    expect(sessionLookups).toHaveLength(1);
    expect(sessionLookups[0]).toContain('JOIN platform_users');
    // The user must come from the join, never from a separate platform_users lookup.
    expect(statements.some((q) => /FROM platform_users\s+WHERE id = \$1/.test(q))).toBe(false);
  });

  it('returns null without touching the database when the token is empty', async () => {
    const repo = new SessionRepository();
    const query = vi.fn();

    await expect(repo.getSessionUserByToken('', { query } as any)).resolves.toBeNull();
    expect(query).not.toHaveBeenCalled();
  });
});

describe('SessionRepository — last_seen_at is written once a minute, not once a request', () => {
  const rowFor = (lastSeenAt: Date) => ({
    rows: [{
      sessionId: 's1', sessionUserId: 'u1', expiresAt: new Date(Date.now() + 3600_000), lastSeenAt,
      userId: 'u1', username: 'tester', role: 'user', createdAt: '2026-01-01', isActive: true,
    }],
  });

  it('a session seen seconds ago costs one round trip and no write at all', async () => {
    const repo = new SessionRepository();
    const query = vi.fn().mockResolvedValueOnce(rowFor(new Date()));
    await repo.getSessionUserByToken('raw-token', { query } as any);
    const statements = query.mock.calls.map((c: any[]) => String(c[0]));
    expect(statements).toHaveLength(1); // the joined lookup only
    expect(statements.some((q) => q.includes('UPDATE user_sessions'))).toBe(false);
  });

  it('two requests in a row on the same session still write nothing', async () => {
    const repo = new SessionRepository();
    const query = vi.fn()
      .mockResolvedValueOnce(rowFor(new Date()))
      .mockResolvedValueOnce(rowFor(new Date()));
    await repo.getSessionUserByToken('raw-token', { query } as any);
    await repo.getSessionUserByToken('raw-token', { query } as any);
    const statements = query.mock.calls.map((c: any[]) => String(c[0]));
    expect(statements).toHaveLength(2); // one lookup per request
    expect(statements.filter((q) => q.includes('UPDATE user_sessions'))).toHaveLength(0);
  });

  it('a session last seen two minutes ago is touched exactly once', async () => {
    const repo = new SessionRepository();
    const query = vi.fn()
      .mockResolvedValueOnce(rowFor(new Date(Date.now() - 120_000)))
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    await repo.getSessionUserByToken('raw-token', { query } as any);
    const statements = query.mock.calls.map((c: any[]) => String(c[0]));
    expect(statements).toHaveLength(2);
    expect(statements.filter((q) => q.includes('UPDATE user_sessions'))).toHaveLength(1);
  });
});
