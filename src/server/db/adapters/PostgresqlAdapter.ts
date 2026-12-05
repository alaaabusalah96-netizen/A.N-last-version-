import pg from 'pg';
import { DatabaseEngine } from '../DatabaseEngine.js';
import { DbExecutor, QueryResult } from '../types.js';
import { buildPgConfig, resolveSslConfig } from '../connection.js';

export { resolveSslConfig };

const { Pool } = pg;

/**
 * A pool that holds no idle client pays a full connection setup (TCP + TLS + auth, several round trips)
 * on the next request. Against a database that is far away that setup dominates the request: a single
 * SELECT and three SELECTs cost the same, because the queries are free next to the handshake.
 *
 * Two things keep connections ready:
 *   - poolConfig.min leaves pg-pool's idle timer armed only while the pool holds more than `min`
 *     clients, so the floor is never closed as idle;
 *   - a prewarm tick tops the pool back up after an error, a server-side close or a restart, and each
 *     touch keeps a warm client well inside the idle window.
 * A tick never competes with real traffic and never runs twice at once. A failed touch is released with
 * its error, so the pool destroys the dead client instead of handing it to the next request.
 */
const prewarmStoppers = new WeakMap<pg.Pool, () => Promise<void>>();

export function startPrewarm(pool: pg.Pool, min: number, maxClients: number, idleTimeoutMillis: number): void {
  if (!Number.isFinite(min) || min <= 0) return;

  const interval = Math.max(5_000, Math.min(60_000, Math.floor(idleTimeoutMillis / 3)));
  let running = false;
  let stopped = false;
  let last: Promise<void> = Promise.resolve();

  const touch = async (): Promise<void> => {
    // Take the whole floor at once. pg-pool hands idle clients back LIFO, so connecting one at a time
    // would return the client we just released and leave the rest of the floor untouched; holding all
    // of them at the same moment guarantees `min` different connections get the ping.
    const held: pg.PoolClient[] = [];
    try {
      for (let i = 0; i < min; i++) {
        if (stopped) break;
        // real traffic first: never hold a client that a request is waiting for
        if (pool.waitingCount > 0) break;
        // never push the pool past its cap; a busy pool needs no help
        if (pool.totalCount - pool.idleCount >= maxClients) break;
        held.push(await pool.connect());
      }
    } catch (err) {
      console.warn('[db] pool prewarm connect failed:', err instanceof Error ? err.message : String(err));
    }

    for (const client of held) {
      try {
        await client.query('SELECT 1');
        client.release();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn('[db] pool prewarm ping failed:', message);
        // release WITH the error: pg-pool destroys the client instead of returning a dead one
        client.release(err instanceof Error ? err : new Error(message));
      }
    }
  };

  const tick = (): void => {
    if (stopped || running) return; // one tick at a time: a slow tick never stacks up behind itself
    running = true;
    last = touch().finally(() => {
      running = false;
    });
  };

  tick();
  const timer = setInterval(tick, interval);
  if (typeof timer.unref === 'function') timer.unref();

  prewarmStoppers.set(pool, async () => {
    stopped = true;
    clearInterval(timer);
    await last;
  });
}

export class PostgresExecutor implements DbExecutor {
  private pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async query<T = unknown>(sql: string, params?: unknown[]): Promise<QueryResult<T>> {
    const result = await this.pool.query(sql, params);
    return {
      rows: result.rows as T[],
      rowCount: result.rowCount ?? result.rows.length,
    };
  }

  async withTransaction<T>(fn: (ex: DbExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let hasError = false;

    try {
      await client.query('BEGIN');
      const txExecutor: DbExecutor = {
        query: async <R = unknown>(sql: string, params?: unknown[]): Promise<QueryResult<R>> => {
          const res = await client.query(sql, params);
          return {
            rows: res.rows as R[],
            rowCount: res.rowCount ?? res.rows.length,
          };
        },
        withTransaction: async <R>(nestedFn: (nestedEx: DbExecutor) => Promise<R>): Promise<R> => {
          return nestedFn(txExecutor);
        },
        health: async () => {
          await client.query('SELECT 1');
          return { ok: true };
        },
        close: async () => {
          // No-op inside transaction client
        },
      };

      const result = await fn(txExecutor);
      await client.query('COMMIT');
      return result;
    } catch (originalErr) {
      hasError = true;
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        console.error('[db] Error rolling back transaction:', rollbackErr);
      }
      throw originalErr;
    } finally {
      client.release(hasError);
    }
  }

  async health(): Promise<{ ok: boolean; detail?: string }> {
    try {
      await this.pool.query('SELECT 1');
      return { ok: true, detail: 'PostgreSQL connection healthy' };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, detail: message };
    }
  }

  async close(): Promise<void> {
    const stopPrewarm = prewarmStoppers.get(this.pool);
    if (stopPrewarm) {
      prewarmStoppers.delete(this.pool);
      await stopPrewarm(); // let an in-flight prewarm settle before the pool is ended
    }
    await this.pool.end();
  }
}

export type PoolFactory = (config: pg.PoolConfig) => any;

export class PostgresqlAdapter implements DatabaseEngine {
  readonly id = 'postgresql';

  constructor(private poolFactory?: PoolFactory) {}

  async connect(config: Record<string, string>): Promise<DbExecutor> {
    const connectionString =
      config.connectionString ||
      process.env.DATABASE_URL ||
      config.url;

    if (!connectionString) {
      throw new Error('DATABASE_URL or config.connectionString is required to connect to PostgreSQL');
    }

    const pgConfig = buildPgConfig(connectionString, process.env);

    // Pool tuning is only applied when the caller asks for it (the server bootstrap does). Scripts and
    // tests pass nothing and keep the historical defaults: no warm floor, 30s idle timeout, no keepalive.
    const readConfigInt = (raw: string | undefined): number | null => {
      if (raw === undefined) return null;
      const trimmed = raw.trim();
      if (trimmed === '') return null;
      const parsed = Number.parseInt(trimmed, 10);
      return Number.isFinite(parsed) ? parsed : null;
    };

    const configuredMax = readConfigInt(config.max);
    const maxClients = configuredMax !== null && configuredMax > 0 ? configuredMax : 10;

    const configuredMaxLifetime = readConfigInt(config.maxLifetimeSeconds);

    const configuredMin = readConfigInt(config.min);
    const poolMin = Math.min(Math.max(0, configuredMin ?? 0), maxClients);

    const configuredIdle = readConfigInt(config.idleTimeoutMillis);
    const idleTimeoutMillis = configuredIdle !== null && configuredIdle >= 1_000 ? configuredIdle : 30_000;

    const keepAlive = config.keepAlive === 'true';
    const keepAliveInitialDelayMillis = readConfigInt(config.keepAliveInitialDelayMillis);

    const poolConfig: pg.PoolConfig = {
      ...pgConfig,
      // Connection budget, measured 2026-12-05 against the production database:
      //   the server ceiling is max_connections = 60; the platform's own services hold ~17 in steady state
      //   (PostgREST, pg_cron, pg_net, Supavisor auth_query, exporter, idle pooler connections);
      //   3 are reserved for the superuser and ~10 are kept free for migrations and admin work.
      //   That leaves ~30 server-side connections for the app.
      // The app connects through Supavisor in transaction mode, so instances multiplex onto a small
      // server-side pool and this per-instance cap is a client-side queue, not a server connection each.
      // 10 per instance x at most 4 instances = 40 client slots, which stays under the ~30 server budget
      // once the pooler folds them. Raising this needs a new measurement, not a guess.
      max: maxClients,
      min: poolMin,
      connectionTimeoutMillis: 5000,
      // Idle clients used to be closed after 30s, which on bursty traffic meant a brand-new connection
      // (and its handshake) for almost every request. Five minutes keeps them across ordinary gaps; the
      // keep-alive below touches them well inside that window. Both values are adjustable per deployment.
      idleTimeoutMillis,
      keepAlive,
      ...(keepAliveInitialDelayMillis !== null ? { keepAliveInitialDelayMillis } : {}),
      // Recycle connections periodically so a failover cannot leave every client pinned to a dead node.
      ...(configuredMaxLifetime !== null && configuredMaxLifetime > 0
        ? { maxLifetimeSeconds: configuredMaxLifetime }
        : {}),
      statement_timeout: 15000,
      application_name: 'an-erp-platform',
    };

    const pool = this.poolFactory ? this.poolFactory(poolConfig) : new Pool(poolConfig);
    startPrewarm(pool, poolMin, maxClients, idleTimeoutMillis);

    pool.on('error', (err: any) => {
      console.error('[db] Idle client error on pool:', err instanceof Error ? err.message : String(err));
    });

    return new PostgresExecutor(pool);
  }
}
