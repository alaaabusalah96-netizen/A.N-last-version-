import crypto from 'crypto';
import { getDefaultExecutor } from '../db/index.js';
import { DbExecutor } from '../db/types.js';

export interface SessionUserRecord {
  session: { id: string; userId: string; expiresAt: Date };
  user: { id: string; username: string; role: 'platform_admin' | 'user'; createdAt: string; isActive?: boolean };
}

export interface SessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
}

export class SessionRepository {
  private async getExecutor() {
    const executor = await getDefaultExecutor();
    if (!executor) {
      throw new Error('DB_UNAVAILABLE: Database executor not available for SessionRepository');
    }
    return executor;
  }

  private hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  private getTtlHours(): number {
    const parsed = parseInt(process.env.SESSION_TTL_HOURS || '12', 10);
    return isNaN(parsed) || parsed <= 0 ? 12 : parsed;
  }

  /** Idle timeout in minutes (SESSION_IDLE_MINUTES, default 30). 0 disables it. */
  getIdleMinutes(): number {
    const raw = process.env.SESSION_IDLE_MINUTES;
    if (raw === undefined || raw === '') return 30;
    const parsed = parseInt(raw, 10);
    return isNaN(parsed) || parsed < 0 ? 30 : parsed;
  }

  async createSession(userId: string): Promise<{ id: string; userId: string; rawToken: string; expiresAt: Date }> {
    const executor = await this.getExecutor();
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(rawToken);

    const now = new Date();
    const ttlHours = this.getTtlHours();
    const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000);

    const sql = `
      INSERT INTO user_sessions (user_id, token_hash, expires_at)
      VALUES ($1, $2, $3)
      RETURNING id, user_id as "userId", expires_at as "expiresAt", created_at as "createdAt";
    `;

    const res = await executor.query<{ id: string; userId: string; expiresAt: Date }>(sql, [
      userId,
      tokenHash,
      expiresAt,
    ]);

    return {
      id: res.rows[0].id,
      userId,
      rawToken,
      expiresAt: new Date(res.rows[0].expiresAt),
    };
  }

  /**
   * Refreshes last_seen_at at most once a minute, and decides that in code from the value the session lookup just
   * returned. Sending the UPDATE on every authenticated request cost a second round trip per request even when the
   * row was not due, and it is a write on the session row: concurrent requests on the same session contended on it.
   * The SQL predicate stays as the last line of defence for clock skew between instances.
   */
  private async touchLastSeen(sessionId: string, lastSeenAt: Date | string | null, executor: DbExecutor): Promise<void> {
    const lastSeenMs = lastSeenAt ? new Date(lastSeenAt).getTime() : 0;
    if (lastSeenMs && Date.now() - lastSeenMs <= 60_000) {
      return;
    }
    await executor.query(
      `UPDATE user_sessions SET last_seen_at = NOW() WHERE id = $1 AND last_seen_at < NOW() - INTERVAL '1 minute'`,
      [sessionId]
    );
  }

  async getSessionByToken(rawToken: string): Promise<{ id: string; userId: string; expiresAt: Date } | null> {
    if (!rawToken) return null;
    const executor = await this.getExecutor();
    const tokenHash = this.hashToken(rawToken);

    const sql = `
      SELECT id, user_id as "userId", expires_at as "expiresAt", last_seen_at as "lastSeenAt"
      FROM user_sessions
      WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()
        AND ($2::int <= 0 OR last_seen_at > NOW() - make_interval(mins => $2::int));
    `;

    const res = await executor.query<{ id: string; userId: string; expiresAt: Date; lastSeenAt: Date | null }>(sql, [
      tokenHash,
      this.getIdleMinutes(),
    ]);
    if (!res.rows[0]) return null;

    await this.touchLastSeen(res.rows[0].id, res.rows[0].lastSeenAt, executor);

    return {
      id: res.rows[0].id,
      userId: res.rows[0].userId,
      expiresAt: new Date(res.rows[0].expiresAt),
    };
  }

  /**
   * Resolves a session and its user in a single round trip.
   * Same validity rules as getSessionByToken, plus the platform_users join,
   * so an authenticated request no longer pays for two separate queries.
   */
  async getSessionUserByToken(
    rawToken: string,
    customExecutor?: DbExecutor
  ): Promise<SessionUserRecord | null> {
    if (!rawToken) return null;
    const executor = customExecutor ?? (await this.getExecutor());
    const tokenHash = this.hashToken(rawToken);

    const sql = `
      SELECT s.id AS "sessionId", s.user_id AS "sessionUserId", s.expires_at AS "expiresAt", s.last_seen_at AS "lastSeenAt",
             u.id AS "userId", u.username, u.role, u.created_at AS "createdAt", u.is_active AS "isActive"
      FROM user_sessions s
      JOIN platform_users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW()
        AND ($2::int <= 0 OR s.last_seen_at > NOW() - make_interval(mins => $2::int));
    `;

    const res = await executor.query<{
      sessionId: string;
      sessionUserId: string;
      expiresAt: Date;
      lastSeenAt: Date;
      userId: string;
      username: string;
      role: 'platform_admin' | 'user';
      createdAt: string;
      isActive: boolean;
    }>(sql, [tokenHash, this.getIdleMinutes()]);

    const row = res.rows[0];
    if (!row) return null;

    await this.touchLastSeen(row.sessionId, row.lastSeenAt, executor);

    return {
      session: {
        id: row.sessionId,
        userId: row.sessionUserId,
        expiresAt: new Date(row.expiresAt),
      },
      user: {
        id: row.userId,
        username: row.username,
        role: row.role,
        createdAt: row.createdAt,
        isActive: row.isActive,
      },
    };
  }

  async revokeSessionByToken(rawToken: string): Promise<boolean> {
    if (!rawToken) return false;
    const executor = await this.getExecutor();
    const tokenHash = this.hashToken(rawToken);

    const sql = `
      UPDATE user_sessions
      SET revoked_at = NOW()
      WHERE token_hash = $1 AND revoked_at IS NULL;
    `;

    const res = await executor.query(sql, [tokenHash]);
    return (res.rowCount ?? 0) > 0;
  }

  async revokeAllForUser(userId: string): Promise<number> {
    const executor = await this.getExecutor();
    const sql = `
      UPDATE user_sessions
      SET revoked_at = NOW()
      WHERE user_id = $1 AND revoked_at IS NULL;
    `;

    const res = await executor.query(sql, [userId]);
    return res.rowCount ?? 0;
  }

  async purgeExpired(): Promise<number> {
    try {
      const executor = await this.getExecutor();
      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const sql = `
        DELETE FROM user_sessions
        WHERE expires_at < $1 OR (revoked_at IS NOT NULL AND revoked_at < $1);
      `;
      const res = await executor.query(sql, [cutoff]);
      return res.rowCount ?? 0;
    } catch (err) {
      console.error('[session] Error purging expired sessions:', err);
      return 0;
    }
  }
}

export const defaultSessionRepository = new SessionRepository();
