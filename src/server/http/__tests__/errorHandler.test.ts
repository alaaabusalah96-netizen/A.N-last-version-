import http from 'node:http';
import express from 'express';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const alerts: Array<{ severity?: string; event?: string }> = [];

vi.mock('../../ops/opsAlerts.js', () => ({
  emitOpsAlert: (alert: { severity?: string; event?: string }) => {
    alerts.push(alert);
  },
  redactSecrets: (value: string) => value,
}));

const { errorHandler, requestIdMiddleware } = await import('../errorHandler.js');
const { ValidationError } = await import('../errors.js');

type Probe = { status: number; body: any };

async function withServer(run: (baseUrl: string) => Promise<void>, register: (app: express.Express) => void): Promise<void> {
  const app = express();
  app.use(requestIdMiddleware);
  app.use(express.json({ limit: '100kb' }));
  register(app);
  app.use(errorHandler);
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as any).port;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function postJson(url: string, body: string): Promise<Probe> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

describe('errorHandler', () => {
  beforeEach(() => {
    alerts.length = 0;
  });

  it('answers a body over the parser limit with 413 PAYLOAD_TOO_LARGE and raises no ops alert', async () => {
    await withServer(
      async (baseUrl) => {
        const big = JSON.stringify({ note: 'x'.repeat(140_000) });
        const res = await postJson(`${baseUrl}/__probe`, big);
        expect(res.status).toBe(413);
        expect(res.body).toEqual({ error: 'Payload Too Large', code: 'PAYLOAD_TOO_LARGE' });
        expect(alerts).toEqual([]);
      },
      (app) => {
        app.post('/__probe', (_req, res) => {
          res.status(200).json({ ok: true });
        });
      },
    );
  });

  it('still answers a validation error with 400 and raises no ops alert', async () => {
    await withServer(
      async (baseUrl) => {
        const res = await postJson(`${baseUrl}/__probe`, '{}');
        expect(res.status).toBe(400);
        expect(res.body?.code).toBe('VALIDATION_ERROR');
        expect(alerts).toEqual([]);
      },
      (app) => {
        app.post('/__probe', () => {
          throw new ValidationError('قيمة غير صحيحة');
        });
      },
    );
  });

  it.each(['40001', '40P01'])(
    'answers a transient transaction failure (%s) with 409 CONFLICT_RETRY and raises no ops alert',
    async (pgCode) => {
      await withServer(
        async (baseUrl) => {
          const res = await postJson(`${baseUrl}/__probe`, '{}');
          expect(res.status).toBe(409);
          expect(res.body).toEqual({ error: 'Conflict', code: 'CONFLICT_RETRY' });
          // a lost race is not a server fault: no critical alert, unlike a genuine 500
          expect(alerts).toEqual([]);
        },
        (app) => {
          app.post('/__probe', () => {
            throw Object.assign(new Error('could not serialize access'), { code: pgCode });
          });
        },
      );
    },
  );

  it('still reports an unexpected failure as 500 INTERNAL with one critical alert', async () => {
    await withServer(
      async (baseUrl) => {
        const res = await postJson(`${baseUrl}/__probe`, '{}');
        expect(res.status).toBe(500);
        expect(res.body?.code).toBe('INTERNAL');
        expect(alerts).toHaveLength(1);
        expect(alerts[0]).toMatchObject({ severity: 'critical', event: 'internal_error' });
      },
      (app) => {
        app.post('/__probe', () => {
          throw new Error('boom');
        });
      },
    );
  });

  it.each(['22007', '22008', '2201X', '2201W'])('answers a Postgres bad-parameter error (%s) with 400 INVALID_INPUT and raises no ops alert', async (pgCode) => {
    await withServer(
      async (baseUrl) => {
        const res = await postJson(`${baseUrl}/__probe`, '{}');
        expect(res.status).toBe(400);
        expect(res.body).toEqual({ error: 'Bad Request', code: 'INVALID_INPUT' });
        expect(alerts).toEqual([]);
      },
      (app) => {
        app.post('/__probe', () => {
          throw Object.assign(new Error('invalid input syntax for type timestamp with time zone: "zzz"'), { code: pgCode });
        });
      },
    );
  });
});
