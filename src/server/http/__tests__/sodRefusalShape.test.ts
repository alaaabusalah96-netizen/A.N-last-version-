import { describe, it, expect, vi } from 'vitest';
import { SeparationOfDutiesError, ForbiddenError } from '../errors.js';
import { errorHandler } from '../errorHandler.js';

function fakeRes() {
  const res: any = {
    headersSent: false,
    statusCode: 0,
    body: null,
    status(c: number) { this.statusCode = c; return this; },
    json(b: any) { this.body = b; return this; },
    headers: {} as Record<string, string>,
    setHeader(k: string, v: string) { this.headers[k] = v; },
    end() {},
  };
  return res;
}

describe('Separation-of-duties refusal shape', () => {
  it('carries a stable code, a 403 status and an Arabic message', () => {
    const err = new SeparationOfDutiesError('فصل المهام: لا يمكنك اعتماد رحلة أنشأتها بنفسك — لازم يعتمدها مستخدم آخر');
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe('SEPARATION_OF_DUTIES');
    expect(/[\u0600-\u06FF]/.test(err.message)).toBe(true);
  });

  it('errorHandler answers a /api request with JSON, never HTML', async () => {
    const err = new SeparationOfDutiesError('فصل المهام: منشئ المصروف لا يمكنه اعتماده بنفسه');
    const req: any = { method: 'POST', path: '/api/fleet/trips/approve', baseUrl: '', headers: { accept: 'text/html' }, requestId: 'rid-1' };
    const res = fakeRes();
    await errorHandler(err, req, res, vi.fn());
    expect(res.statusCode).toBe(403);
    expect(res.body).toBeTruthy();
    expect(res.body.code).toBe('SEPARATION_OF_DUTIES');
    expect(/[\u0600-\u06FF]/.test(res.body.message)).toBe(true);
  });

  it('keeps a refusal body byte-identical between requests and carries the request id in a header', async () => {
    const err = new SeparationOfDutiesError('فصل المهام: منشئ المستند لا يمكنه اعتماده');
    const run = async (rid: string) => {
      const req: any = { method: 'POST', path: '/api/approvals/1/decide', baseUrl: '', headers: {}, requestId: rid };
      const res = fakeRes();
      await errorHandler(err, req, res, vi.fn());
      return res;
    };
    const a = await run('rid-a');
    const b = await run('rid-b');
    expect(JSON.stringify(a.body)).toBe(JSON.stringify(b.body));
    expect(a.body.requestId).toBeUndefined();
    expect(a.headers['x-request-id']).toBe('rid-a');
    expect(b.headers['x-request-id']).toBe('rid-b');
  });

  it('a plain ForbiddenError still answers 403 JSON with its own code', async () => {
    const req: any = { method: 'GET', path: '/api/fleet/trips', baseUrl: '', headers: {}, requestId: 'rid-2' };
    const res = fakeRes();
    await errorHandler(new ForbiddenError('لا تملك صلاحية'), req, res, vi.fn());
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });
});
