import pg from 'pg';
import { DatabaseEngine } from '../DatabaseEngine.js';
import { DbExecutor, QueryResult } from '../types.js';
import { buildPgConfig, resolveSslConfig } from '../connection.js';

export { resolveSslConfig };

const { Pool } = pg;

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
      max: config.max ? parseInt(config.max, 10) : parseInt(process.env.DB_POOL_MAX || '10', 10),
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      statement_timeout: 15000,
      application_name: 'an-erp-platform',
    };

    const pool = this.poolFactory ? this.poolFactory(poolConfig) : new Pool(poolConfig);

    pool.on('error', (err: any) => {
      console.error('[db] Idle client error on pool:', err instanceof Error ? err.message : String(err));
    });

    return new PostgresExecutor(pool);
  }
}
