import { describe, it, expect } from 'vitest';
import { withTenantTransaction } from '../transactionManager.js';
import { DEFAULT_POOL_TUNING, getExecutorForCompany, resolveServerPoolTuning } from '../index.js';
import { PostgresqlAdapter, startPrewarm } from '../adapters/PostgresqlAdapter.js';
import { ValidationError } from '../../http/errors.js';
import { TaxCodeService } from '../../sales/taxCodeService.js';

describe('non-string input is a 400, not a server error', () => {
  it('withTenantTransaction rejects array/object company id with ValidationError', async () => {
    await expect(withTenantTransaction(['x'] as any, async () => 1)).rejects.toBeInstanceOf(ValidationError);
    await expect(withTenantTransaction({ a: 1 } as any, async () => 1)).rejects.toBeInstanceOf(ValidationError);
  });
  it('getExecutorForCompany rejects non-string company id with ValidationError', async () => {
    await expect(getExecutorForCompany(5 as any)).rejects.toBeInstanceOf(ValidationError);
  });
  it('blank company id still fails closed', async () => {
    await expect(withTenantTransaction('  ', async () => 1)).rejects.toThrow(/TENANT_CONTEXT_REQUIRED/);
  });
  it('tax code with array code is a ValidationError', async () => {
    const svc: any = new (TaxCodeService as any)();
    await expect(svc.create('c1', { code: [1], nameAr: 123 } as any)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('pool tuning: server bootstrap vs defaults', () => {
  const CONNECTION_STRING = 'postgresql://user:pass@localhost:5432/an_erp';

  function fakePoolFactory() {
    const captured: { config?: Record<string, unknown> } = {};
    const pool = {
      on() {},
      query: async () => ({ rows: [], rowCount: 0 }),
      connect: async () => ({ query: async () => ({ rows: [], rowCount: 0 }), release() {} }),
      end: async () => {},
      totalCount: 0,
      idleCount: 0,
      waitingCount: 0,
    };
    const factory = (config: Record<string, unknown>) => {
      captured.config = config;
      return pool as never;
    };
    return { captured, factory };
  }

  it('gives the server a warm floor and a five minute idle window', () => {
    const tuning = resolveServerPoolTuning({} as NodeJS.ProcessEnv);
    expect(tuning.min).toBeGreaterThanOrEqual(1);
    expect(tuning.idleTimeoutMillis).toBe(300_000);
    expect(tuning.keepAlive).toBe(true);
    expect(tuning.keepAliveInitialDelayMillis).toBe(10_000);
  });

  it('never drops the server floor below one and ignores an unusable idle value', () => {
    const tuning = resolveServerPoolTuning({
      DB_POOL_MIN: '0',
      DB_POOL_IDLE_TIMEOUT_MS: 'not-a-number',
    } as unknown as NodeJS.ProcessEnv);
    expect(tuning.min).toBeGreaterThanOrEqual(1);
    expect(tuning.idleTimeoutMillis).toBe(300_000);
  });

  it('leaves anything that does not ask for tuning on the old defaults', async () => {
    expect(DEFAULT_POOL_TUNING.min).toBe(0);
    expect(DEFAULT_POOL_TUNING.idleTimeoutMillis).toBe(30_000);

    const { captured, factory } = fakePoolFactory();
    const adapter = new PostgresqlAdapter(factory as never);
    await adapter.connect({ connectionString: CONNECTION_STRING });

    expect(captured.config?.min).toBe(0);
    expect(captured.config?.idleTimeoutMillis).toBe(30_000);
    expect(captured.config?.keepAlive).toBe(false);
    expect(captured.config?.keepAliveInitialDelayMillis).toBeUndefined();
  });

  it('applies the server tuning when the bootstrap passes it', async () => {
    const { captured, factory } = fakePoolFactory();
    const adapter = new PostgresqlAdapter(factory as never);
    const tuning = resolveServerPoolTuning({} as NodeJS.ProcessEnv);
    await adapter.connect({
      connectionString: CONNECTION_STRING,
      min: String(tuning.min),
      idleTimeoutMillis: String(tuning.idleTimeoutMillis),
      keepAlive: String(tuning.keepAlive),
      keepAliveInitialDelayMillis: String(tuning.keepAliveInitialDelayMillis),
    });

    expect(captured.config?.min).toBe(2);
    expect(captured.config?.idleTimeoutMillis).toBe(300_000);
    expect(captured.config?.keepAlive).toBe(true);
    expect(captured.config?.keepAliveInitialDelayMillis).toBe(10_000);
  });

  it('reads DB_POOL_MAX for the server and never lets it fall below the floor', () => {
    const tuned = resolveServerPoolTuning({ DB_POOL_MAX: '25' } as unknown as NodeJS.ProcessEnv);
    expect(tuned.max).toBe(25);
    const guarded = resolveServerPoolTuning({ DB_POOL_MAX: '1', DB_POOL_MIN: '4' } as unknown as NodeJS.ProcessEnv);
    expect(guarded.max).toBeGreaterThanOrEqual(guarded.min);
    expect(DEFAULT_POOL_TUNING.max).toBe(10);
  });

  it('passes DB_POOL_MAX through to the adapter and recycles long-lived connections', async () => {
    const { captured, factory } = fakePoolFactory();
    const adapter = new PostgresqlAdapter(factory as never);
    const tuning = resolveServerPoolTuning({ DB_POOL_MAX: '25' } as unknown as NodeJS.ProcessEnv);
    await adapter.connect({
      connectionString: CONNECTION_STRING,
      min: String(tuning.min),
      max: String(tuning.max),
      idleTimeoutMillis: String(tuning.idleTimeoutMillis),
      keepAlive: String(tuning.keepAlive),
      keepAliveInitialDelayMillis: String(tuning.keepAliveInitialDelayMillis),
      maxLifetimeSeconds: String(tuning.maxLifetimeSeconds),
    });
    expect(captured.config?.max).toBe(25);
    expect(captured.config?.maxLifetimeSeconds).toBe(1_800);
    expect(DEFAULT_POOL_TUNING.maxLifetimeSeconds).toBe(0);
  });

  it('prewarms every connection in the floor, not the same one twice', async () => {
    // pg-pool keeps released clients on a stack and connect() hands back the last one (LIFO). The fake
    // has to do the same, otherwise it hands out a fresh client every time and would pass even against
    // a prewarm that pings one connection over and over.
    const idle: Array<Record<string, unknown>> = [];
    const pinged: string[] = [];
    let created = 0;
    const makeClient = () => {
      const client: Record<string, unknown> = {
        id: `client-${++created}`,
        query: async () => {
          pinged.push(String(client.id));
          return { rows: [], rowCount: 0 };
        },
        release: () => {
          idle.push(client);
        },
      };
      return client;
    };
    const pool = {
      on() {},
      query: async () => ({ rows: [], rowCount: 0 }),
      connect: async () => (idle.length ? idle.pop()! : makeClient()),
      end: async () => {},
      totalCount: 0,
      idleCount: 0,
      waitingCount: 0,
    };

    startPrewarm(pool as never, 2, 10, 300_000);
    await new Promise((r) => setTimeout(r, 25));

    expect(pinged).toHaveLength(2);
    expect(new Set(pinged).size).toBe(2);
  });
});
