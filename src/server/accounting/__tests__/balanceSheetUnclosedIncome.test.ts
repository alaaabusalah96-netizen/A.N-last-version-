import { describe, it, expect, vi } from 'vitest';

let rows: any[] = [];

vi.mock('../../db/transactionManager.js', () => ({
  withTenantTransaction: async (_companyId: string, fn: any) => fn({ query: async () => ({ rows }) }),
}));

import { defaultReportsService } from '../reportsService.js';

// Row shape returned by the balance sheet query: d/c are decimal strings of summed debit/credit.
const r = (code: string, type: string, d: string, c: string) => ({
  accountId: `id-${code}`,
  accountCode: code,
  accountNameAr: `حساب ${code}`,
  accountType: type,
  d,
  c,
});

describe('getBalanceSheet: unclosed current-period net income', () => {
  it('B1: assets = liabilities + equity before year close, with the unclosed profit shown inside equity', async () => {
    // Cash 1000 debit; capital 600 credit; revenue 500 credit; expense 100 debit -> net income 400.
    rows = [
      r('1000', 'asset', '1000.00', '0.00'),
      r('3000', 'equity', '0.00', '600.00'),
      r('4000', 'revenue', '0.00', '500.00'),
      r('5000', 'expense', '100.00', '0.00'),
    ];
    const bs = await defaultReportsService.getBalanceSheet('c1');
    expect(bs.totalAssets).toBe('1000.00');
    expect(bs.totalEquity).toBe('1000.00');
    expect(bs.totalLiabilitiesAndEquity).toBe('1000.00');
    expect(bs.isBalanced).toBe(true);
    const line = bs.equity.find((e: any) => e.accountId === 'unclosed-net-income');
    expect(line?.amount).toBe('400.00');
    expect(line?.accountNameAr).toBe('صافي ربح الفترة غير المقفلة');
  });

  it('B2: a loss is shown as a negative equity line and the sheet still balances', async () => {
    rows = [
      r('1000', 'asset', '500.00', '0.00'),
      r('3000', 'equity', '0.00', '800.00'),
      r('5000', 'expense', '300.00', '0.00'),
    ];
    const bs = await defaultReportsService.getBalanceSheet('c1');
    expect(bs.equity.find((e: any) => e.accountId === 'unclosed-net-income')?.amount).toBe('-300.00');
    expect(bs.isBalanced).toBe(true);
  });

  it('B3: after year close the revenue and expense accounts net to zero, so no extra line appears', async () => {
    rows = [
      r('1000', 'asset', '1000.00', '0.00'),
      r('3200', 'equity', '0.00', '1000.00'),
      r('4000', 'revenue', '500.00', '500.00'),
    ];
    const bs = await defaultReportsService.getBalanceSheet('c1');
    expect(bs.equity.find((e: any) => e.accountId === 'unclosed-net-income')).toBeUndefined();
    expect(bs.totalEquity).toBe('1000.00');
    expect(bs.isBalanced).toBe(true);
  });
});
