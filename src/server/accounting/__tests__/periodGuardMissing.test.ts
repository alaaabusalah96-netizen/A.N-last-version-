import { describe, expect, it, vi } from 'vitest';
import { assertOpenPeriodForDate } from '../periodService.js';
import { ValidationError } from '../../http/errors.js';

/**
 * 7: a stock movement or a delivery dated in a month with no accounting period used to pass the period
 * guard silently. Only a closed period was rejected, so the movement landed with no period behind it and
 * stayed invisible to every period report until someone created the month afterwards. A movement dated
 * outside every period must be refused, exactly like one dated inside a closed period.
 */
function txReturning(rows: any[]) {
  return { query: vi.fn(async () => ({ rows })) } as any;
}

describe('assertOpenPeriodForDate', () => {
  it('refuses a date that no accounting period covers', async () => {
    await expect(assertOpenPeriodForDate('c1', '2026-12-15', txReturning([]))).rejects.toBeInstanceOf(ValidationError);
  });

  it('names the date in the refusal so the user knows which period to create', async () => {
    await expect(assertOpenPeriodForDate('c1', '2026-12-15', txReturning([]))).rejects.toThrow(/2026-12-15/);
  });

  it('accepts a date inside an open period', async () => {
    await expect(assertOpenPeriodForDate('c1', '2026-12-15', txReturning([{ code: '2026-12', isClosed: false }]))).resolves.toBeUndefined();
  });

  it('still refuses a closed period', async () => {
    await expect(assertOpenPeriodForDate('c1', '2026-12-15', txReturning([{ code: '2026-12', isClosed: true }]))).rejects.toThrow(/مغلقة/);
  });

  it('stays a no-op when no date is given (the caller has nothing to check yet)', async () => {
    await expect(assertOpenPeriodForDate('c1', null, txReturning([]))).resolves.toBeUndefined();
  });
});
