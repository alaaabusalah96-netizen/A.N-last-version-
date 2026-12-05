import fs from 'fs';
import path from 'path';
import { Request, Response } from 'express';
import { getDefaultExecutor } from '../db/index.js';
import { getBuildInfo } from './buildInfo.js';
import { assertSafeDbRole } from '../db/roleGuard.js';
import { redactSecrets, emitOpsAlert } from '../ops/opsAlerts.js';
import { DbExecutor } from '../db/types.js';

export function handleLiveness(_req: Request, res: Response): void {
  res.status(200).json({
    status: 'ok',
    service: 'an-erp-platform',
    version: process.env.APP_VERSION || '1.0.0',
    build: getBuildInfo(),
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
}

/**
 * The two expensive checks behind readiness are not cheap: the role guard runs three queries
 * (pg_roles, pg_has_role, pg_tables) and the migration check runs another one. A probe that
 * repeats all of them on every call pays four round trips for information that only changes when
 * someone changes the role or applies a migration.
 *
 * So each of them is cached for at most one minute. A role that drifts away from the policy, or a
 * migration that becomes pending, still surfaces on the next probe after the window - never later
 * than 60s - because the cache is a short-lived memo, not a stored verdict. A cached failure is
 * kept and re-thrown, so readiness keeps failing exactly as it does when the check runs live.
 *
 * The liveness of the database itself is NOT cached: every readiness call still runs a real query,
 * so a database that goes away is reported immediately.
 */
export const READINESS_CHECK_TTL_MS = 60_000;

export interface ReadinessChecksOptions {
  ttlMs?: number;
  now?: () => number;
  migrationsDir?: string;
  isProduction?: boolean;
}

export interface SchemaFailure {
  body: Record<string, unknown>;
}

export interface ReadinessChecks {
  /** Cached role guard: throws the same error the live check throws, for at most `ttlMs`. */
  roleGuard(executor: DbExecutor): Promise<void>;
  /** Cached migration check: returns the failure body the live check returns, or null when fine. */
  schema(executor: DbExecutor): Promise<SchemaFailure | null>;
  /** Drops both memoised results (tests and process restarts). */
  reset(): void;
}

export function createReadinessChecks(options: ReadinessChecksOptions = {}): ReadinessChecks {
  const ttlMs = options.ttlMs ?? READINESS_CHECK_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const migrationsDir = options.migrationsDir ?? path.resolve(process.cwd(), 'database/migrations');

  let roleCheckedAt = -Infinity;
  let roleError: Error | null = null;
  let roleRan = false;

  let schemaCheckedAt = -Infinity;
  let schemaFailure: SchemaFailure | null = null;
  let schemaRan = false;

  return {
    reset(): void {
      roleCheckedAt = -Infinity;
      roleError = null;
      roleRan = false;
      schemaCheckedAt = -Infinity;
      schemaFailure = null;
      schemaRan = false;
    },

    async roleGuard(executor: DbExecutor): Promise<void> {
      if (roleRan && now() - roleCheckedAt < ttlMs) {
        if (roleError) throw roleError;
        return;
      }
      try {
        await assertSafeDbRole(executor);
        roleError = null;
      } catch (err) {
        roleError = err instanceof Error ? err : new Error(String(err));
        throw roleError;
      } finally {
        roleCheckedAt = now();
        roleRan = true;
      }
    },

    async schema(executor: DbExecutor): Promise<SchemaFailure | null> {
      if (schemaRan && now() - schemaCheckedAt < ttlMs) {
        return schemaFailure;
      }

      let failure: SchemaFailure | null = null;
      const isProd = options.isProduction ?? process.env.NODE_ENV === 'production';

      if (!fs.existsSync(migrationsDir)) {
        if (isProd) {
          console.error('[readiness] FATAL: database/migrations directory missing in production');
          failure = { body: { ready: false, database: 'migrations_dir_missing' } };
        }
      } else {
        const sqlFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
        const migRes = await executor.query<{ version: string }>('SELECT version FROM schema_migrations;');
        const appliedSet = new Set(migRes.rows.map((r) => r.version));

        // Check for any on-disk migrations not yet applied
        const pendingFiles = sqlFiles.filter((f) => !appliedSet.has(f));
        if (pendingFiles.length > 0) {
          console.warn(`[readiness] Pending migrations detected: ${pendingFiles.join(', ')}`);
          failure = { body: { ready: false, database: 'migrations_pending' } };
        } else {
          // Check for any applied migrations missing from disk
          const diskSet = new Set(sqlFiles);
          const orphanApplied = Array.from(appliedSet).filter((v) => !diskSet.has(v));
          if (orphanApplied.length > 0) {
            console.warn(`[readiness] Unrecognized migrations in database: ${orphanApplied.join(', ')}`);
            failure = { body: { ready: false, database: 'migrations_mismatch' } };
          }
        }
      }

      schemaFailure = failure;
      schemaCheckedAt = now();
      schemaRan = true;
      return schemaFailure;
    },
  };
}

const defaultChecks = createReadinessChecks();

export async function handleReadiness(_req: Request, res: Response): Promise<void> {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    res.status(503).json({ ready: false, reason: 'DATABASE_URL not configured' });
    return;
  }

  try {
    const executor = await getDefaultExecutor();
    if (!executor) {
      res.status(503).json({ ready: false, reason: 'Database connection unavailable' });
      return;
    }

    // 1. Database Health - always live, never cached
    const health = await executor.health();
    if (!health.ok) {
      emitOpsAlert({ severity: 'critical', event: 'readiness_db_unhealthy', requestId: (_req as any).requestId });
      res.status(503).json({ ready: false, reason: 'Database health check failed' });
      return;
    }

    // 2. Role Guard - memoised for at most a minute
    await defaultChecks.roleGuard(executor);

    // 3. Complete Schema Migrations Verification - memoised for at most a minute
    const schemaFailure = await defaultChecks.schema(executor);
    if (schemaFailure) {
      res.status(503).json(schemaFailure.body);
      return;
    }

    res.status(200).json({
      ready: true,
      version: process.env.APP_VERSION || '1.0.0',
    });
  } catch (err) {
    const safeDetail = redactSecrets(err instanceof Error ? err.message : String(err));
    console.error(`[readiness] Readiness probe failed: ${safeDetail}`);
    emitOpsAlert({ severity: 'critical', event: 'readiness_failed', requestId: (_req as any).requestId, detail: safeDetail });
    res.status(503).json({ ready: false, reason: 'Readiness check failed' });
  }
}
