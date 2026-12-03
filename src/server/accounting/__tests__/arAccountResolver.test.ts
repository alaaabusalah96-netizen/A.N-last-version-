import { describe, it, expect, vi } from 'vitest';
import { resolveArAccountId } from '../arAccountResolver.js';

const COMP_ID = '11111111-1111-4111-8111-111111111111';

function executorWith(rowsByPattern: Array<[RegExp, any[]]>) {
  const query = vi.fn(async (sql: string) => {
    for (const [pattern, rows] of rowsByPattern) {
      if (pattern.test(sql)) return { rows };
    }
    return { rows: [] };
  });
  return { query } as any;
}

describe('resolveArAccountId — two allowed branches and then refusal', () => {
  it('uses the account configured in company settings', async () => {
    const executor = executorWith([
      [/FROM company_settings/, [{ arAccountId: 'acc-configured' }]],
      [/FROM accounts/, [{ id: 'acc-1200' }]],
    ]);
    await expect(resolveArAccountId(COMP_ID, executor, 'الفواتير')).resolves.toBe('acc-configured');
    const accountQueries = executor.query.mock.calls.filter((c: any[]) => /FROM accounts/.test(String(c[0])));
    expect(accountQueries).toHaveLength(0);
  });

  it('falls back to the conventional 1200 / عملاء account when settings are empty', async () => {
    const executor = executorWith([
      [/FROM company_settings/, [{ arAccountId: null }]],
      [/FROM accounts/, [{ id: 'acc-1200' }]],
    ]);
    await expect(resolveArAccountId(COMP_ID, executor, 'الفواتير')).resolves.toBe('acc-1200');
  });

  it('refuses instead of guessing, and never asks for an arbitrary asset account', async () => {
    const executor = executorWith([
      [/FROM company_settings/, [{ arAccountId: null }]],
      [/FROM accounts/, []],
    ]);
    await expect(resolveArAccountId(COMP_ID, executor, 'التحصيلات')).rejects.toThrow(/حساب العملاء/);
    await expect(resolveArAccountId(COMP_ID, executor, 'التحصيلات')).rejects.toThrow(/التحصيلات/);
    const guessing = executor.query.mock.calls.filter((c: any[]) =>
      /account_type = 'asset'\s+ORDER BY code ASC/.test(String(c[0]))
    );
    expect(guessing).toHaveLength(0);
  });
});
