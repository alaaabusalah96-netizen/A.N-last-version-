import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fetchOkWithOneRetry, countFailedLoads, failedLoadMessage } from '../loadRetry.js';

const res = (status: number, type = 'application/json') =>
  ({ ok: status >= 200 && status < 300, status, headers: { get: () => type } }) as unknown as Response;

describe('purchasing load retry', () => {
  it('returns an ok response without a second call', async () => {
    const f = vi.fn().mockResolvedValue(res(200));
    expect((await fetchOkWithOneRetry(f)).ok).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('retries once after a non-ok response and returns the retry', async () => {
    const f = vi.fn().mockResolvedValueOnce(res(403, 'text/html')).mockResolvedValueOnce(res(200));
    expect((await fetchOkWithOneRetry(f)).ok).toBe(true);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('retries only once and then reports the failure', async () => {
    const f = vi.fn().mockResolvedValue(res(502));
    expect((await fetchOkWithOneRetry(f)).ok).toBe(false);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('does not retry or report an app answer (JSON 401, 403, 404)', async () => {
    for (const status of [401, 403, 404]) {
      const f = vi.fn().mockResolvedValue(res(status));
      expect((await fetchOkWithOneRetry(f)).status).toBe(status);
      expect(f).toHaveBeenCalledTimes(1);
    }
    expect(countFailedLoads([res(403), res(404), res(401)])).toBe(0);
  });

  it('retries a dropped connection once, and rethrows an abort at once', async () => {
    const f = vi.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(res(200));
    expect((await fetchOkWithOneRetry(f)).ok).toBe(true);
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const g = vi.fn().mockRejectedValue(abort);
    await expect(fetchOkWithOneRetry(g)).rejects.toThrow('aborted');
    expect(g).toHaveBeenCalledTimes(1);
  });

  it('counts failed loads and words the message', () => {
    expect(countFailedLoads([res(200), res(500), undefined, res(403, 'text/html'), res(403)])).toBe(2);
    expect(failedLoadMessage(2, 13)).toContain('2 من 13');
  });

  it('the workspace uses the retry, reports partial failures, and shows a choose-company notice instead of silent zeros', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/components/purchasing/PurchasingWorkspace.tsx'), 'utf8');
    expect(src).toContain('fetchOkWithOneRetry');
    expect(src).toContain('countFailedLoads');
    expect(src).toContain('failedLoadMessage');
    expect(src).toContain('data-testid="purchasing-choose-company"');
  });
});
