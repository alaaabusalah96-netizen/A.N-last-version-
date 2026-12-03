import { describe, it, expect, vi } from 'vitest';
import { ArAgingService } from '../arAgingService.js';

const COMP_ID = '11111111-1111-4111-8111-111111111111';

/**
 * The aging report resolved receivables with COALESCE(settings, conventional account) and, when
 * neither existed, produced NULL: every join missed and the report rendered zero receivables with
 * nothing on screen saying why. A report that cannot identify the account must refuse and name the
 * setting, the same way every sales posting path does.
 */
describe('ArAgingService — an unconfigured receivables account refuses instead of reporting zeros', () => {
  it('refuses and names the receivables account', async () => {
    const executor = { query: vi.fn().mockResolvedValue({ rows: [] }) } as any;
    const err: any = await new ArAgingService()
      .getAgingReport(COMP_ID, executor)
      .then(() => null)
      .catch((e: any) => e);
    expect(err?.message ?? '').toMatch(/حساب العملاء/);
  });

  it('uses the configured account as the report parameter instead of resolving it in SQL', async () => {
    const calls: Array<{ sql: string; params: any[] }> = [];
    const executor = {
      query: vi.fn().mockImplementation((sql: string, params?: any[]) => {
        calls.push({ sql, params: params ?? [] });
        if (/accounts_receivable_account_id as "arAccountId"/.test(sql)) {
          return Promise.resolve({ rows: [{ arAccountId: 'acc-ar' }] });
        }
        return Promise.resolve({ rows: [] });
      }),
    } as any;
    const report = await new ArAgingService().getAgingReport(COMP_ID, executor);
    expect(report.grandTotalOpen).toBe(0);
    const reportCall = calls.find((c) => /WITH ar_acct AS/.test(c.sql));
    expect(reportCall).toBeTruthy();
    expect(reportCall!.sql).toContain('SELECT $3::uuid AS id');
    expect(reportCall!.params).toContain('acc-ar');
  });
});
