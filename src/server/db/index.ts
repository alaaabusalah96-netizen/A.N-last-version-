import { ConnectionRegistry, defaultRegistry } from './ConnectionRegistry.js';
import { TenantDatabaseResolver, defaultResolver } from './TenantDatabaseResolver.js';
import { PostgresqlAdapter } from './adapters/PostgresqlAdapter.js';
import { assertSafeDbRole } from './roleGuard.js';
import { DbExecutor } from './types.js';
import { ValidationError } from '../http/errors.js';

export * from './types.js';
export * from './DatabaseEngine.js';
export * from './ConnectionRegistry.js';
export * from './TenantDatabaseResolver.js';
export * from './tenantContext.js';
export { PostgresqlAdapter, PostgresExecutor } from './adapters/PostgresqlAdapter.js';

/**
 * Connection-pool tuning is an explicit choice, not a default.
 *
 * The long-lived server is the only thing that benefits from a floor of warm connections: it serves
 * requests back to back and would otherwise pay a full handshake (TCP + TLS + auth) after every idle
 * gap. One-shot scripts and tests do the opposite - they run, finish, and must let their process exit -
 * so they keep the historical defaults (no floor, 30s idle timeout) and never inherit the server's.
 */
export interface PoolTuning {
  min: number;
  max: number;
  idleTimeoutMillis: number;
  keepAlive: boolean;
  keepAliveInitialDelayMillis: number;
  maxLifetimeSeconds: number;
}

/** Defaults for anything that does not ask for tuning: no warm floor, connections close after 30s idle. */
export const DEFAULT_POOL_TUNING: PoolTuning = {
  min: 0,
  max: 10,
  idleTimeoutMillis: 30_000,
  keepAlive: false,
  keepAliveInitialDelayMillis: 0,
  maxLifetimeSeconds: 0,
};

/** The server's tuning: two warm connections kept alive, idle window of five minutes. */
export const SERVER_POOL_TUNING: PoolTuning = {
  min: 2,
  max: 10,
  idleTimeoutMillis: 300_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
  maxLifetimeSeconds: 1_800,
};

function readInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Tuning for the server process. The values are adjustable per deployment (DB_POOL_MIN,
 * DB_POOL_IDLE_TIMEOUT_MS) but always resolve to a real number, and the floor is never below one
 * because a floor of zero is exactly the behaviour the server is trying to avoid.
 */
export function resolveServerPoolTuning(env: NodeJS.ProcessEnv = process.env): PoolTuning {
  const min = Math.max(1, readInt(env.DB_POOL_MIN, SERVER_POOL_TUNING.min));
  const max = Math.max(min, readInt(env.DB_POOL_MAX, SERVER_POOL_TUNING.max));
  const idle = readInt(env.DB_POOL_IDLE_TIMEOUT_MS, SERVER_POOL_TUNING.idleTimeoutMillis);
  return {
    ...SERVER_POOL_TUNING,
    min,
    max,
    idleTimeoutMillis: idle >= 1_000 ? idle : SERVER_POOL_TUNING.idleTimeoutMillis,
  };
}

const executorPromiseCache: Map<string, Promise<DbExecutor>> = new Map();

async function createGuardedExecutor(config: Record<string, string>): Promise<DbExecutor> {
  const adapter = new PostgresqlAdapter();
  const executor = await adapter.connect(config);
  try {
    await assertSafeDbRole(executor);
    const healthResult = await executor.health();
    if (!healthResult.ok) {
      throw new Error(`Database health check failed during initialization: ${healthResult.detail || 'unknown error'}`);
    }
    return executor;
  } catch (err) {
    try {
      await executor.close();
    } catch (closeErr) {
      console.error('[db] Error closing failed executor:', closeErr);
    }
    throw err;
  }
}

/**
 * Returns the default DbExecutor using PostgreSQL adapter and ConnectionRegistry.
 * Returns null if DATABASE_URL is not configured in non-production mode.
 * Throws DB_UNAVAILABLE in production if DATABASE_URL is missing or fails to connect/guard.
 */
export async function getDefaultExecutor(tuning?: PoolTuning): Promise<DbExecutor | null> {
  const isProd = process.env.NODE_ENV === 'production';
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl || databaseUrl.trim() === '') {
    if (isProd) {
      throw new Error('DB_UNAVAILABLE: DATABASE_URL is strictly required in production mode');
    }
    return null;
  }

  const cacheKey = 'default';
  if (executorPromiseCache.has(cacheKey)) {
    return executorPromiseCache.get(cacheKey)!;
  }

  if (!defaultRegistry.has('default')) {
    defaultRegistry.register('default', { connectionString: databaseUrl });
  }

  const rawConfig = defaultRegistry.get('default') || { connectionString: databaseUrl };
  const config: Record<string, string> = {
    connectionString: rawConfig.connectionString || (rawConfig as any).url || databaseUrl,
  };
  if (tuning) {
    config.min = String(tuning.min);
    config.max = String(tuning.max);
    config.idleTimeoutMillis = String(tuning.idleTimeoutMillis);
    config.keepAlive = String(tuning.keepAlive);
    config.keepAliveInitialDelayMillis = String(tuning.keepAliveInitialDelayMillis);
    config.maxLifetimeSeconds = String(tuning.maxLifetimeSeconds);
  }

  const promise = createGuardedExecutor(config).catch((err) => {
    executorPromiseCache.delete(cacheKey);
    throw err;
  });

  executorPromiseCache.set(cacheKey, promise);
  return promise;
}

/**
 * Resolves and provides a DbExecutor for a specific company/tenant.
 * Routes through TenantDatabaseResolver and ConnectionRegistry.
 *
 * FAIL-CLOSED: Throws TENANT_CONTEXT_REQUIRED if companyId is blank or whitespace.
 */
export async function getExecutorForCompany(companyId: string): Promise<DbExecutor> {
  if (companyId !== undefined && companyId !== null && typeof companyId !== 'string') {
    throw new ValidationError('Invalid or missing company ID format');
  }
  if (!companyId || !companyId.trim()) {
    throw new Error('TENANT_CONTEXT_REQUIRED: companyId must be provided and non-empty');
  }

  const normalizedCompanyId = companyId.trim();

  // 1) Resolve tenant reference
  const ref = defaultResolver.resolve(normalizedCompanyId);

  if (ref.mode !== 'central' && ref.connectionKey === 'default') {
    throw new Error(
      `TENANT_DB_ROUTE_MISSING: company '${normalizedCompanyId}' resolved to the central connection `
      + `while DB_MODE='${ref.mode}'. This is a fail-closed guard.`
    );
  }

  // 2) Check cache
  if (executorPromiseCache.has(ref.connectionKey)) {
    return executorPromiseCache.get(ref.connectionKey)!;
  }

  // 3) Resolve config from registry or fallback to central DATABASE_URL
  let rawConfig = defaultRegistry.get(ref.connectionKey);
  if (!rawConfig && ref.connectionKey === 'default' && ref.mode === 'central') {
    const databaseUrl = process.env.DATABASE_URL;
    if (databaseUrl && databaseUrl.trim() !== '') {
      rawConfig = { connectionString: databaseUrl };
      defaultRegistry.register('default', rawConfig);
    }
  }

  if (!rawConfig) {
    throw new Error(`DB_UNAVAILABLE: No database configuration found for tenant connection key '${ref.connectionKey}'`);
  }

  const config = {
    connectionString: rawConfig.connectionString || (rawConfig as any).url || process.env.DATABASE_URL || '',
  };

  const cacheKey = ref.connectionKey;
  const promise = createGuardedExecutor(config).catch((err) => {
    executorPromiseCache.delete(cacheKey);
    throw err;
  });

  executorPromiseCache.set(cacheKey, promise);
  return promise;
}

/**
 * Closes all cached database executors and clears the cache
 */
export async function closeAllExecutors(): Promise<void> {
  const promises = Array.from(executorPromiseCache.values());
  executorPromiseCache.clear();

  const executors = await Promise.allSettled(promises);
  for (const result of executors) {
    if (result.status === 'fulfilled') {
      try {
        await result.value.close();
      } catch (err) {
        console.error('[db] Error closing executor during shutdown:', err);
      }
    }
  }
}
