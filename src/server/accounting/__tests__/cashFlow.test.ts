import { describe, it, expect } from 'vitest';
import { CashFlowService, classifyCounterAccount } from '../cashFlowService.js';
import { ValidationError } from '../../http/errors.js';

const COMP = '11111111-1111-4111-8111-111111111111';

function exec(opening: string, closing: string, moves: any[]) {
  let balCalls = 0;
  return {
    query: async (sql: string) => {
      if (sql.includes('FROM accounts a') && sql.includes("'1100'")) return { rows: [{ id: 'c1' }] };
      if (sql.includes('SUM(l.debit - l.credit)')) { balCalls++; return { rows: [{ bal: balCalls === 1 ? opening : closing }] }; }
      return { rows: moves };
    },
  } as any;
}

describe('classifyCounterAccount', () => {
  it('puts equity and loans in financing, fixed assets in investing, the rest in operating', () => {
    expect(classifyCounterAccount({ accountType: 'equity', nameAr: 'رأس المال' })).toBe('financing');
    expect(classifyCounterAccount({ accountType: 'liability', nameAr: 'قرض بنكي' })).toBe('financing');
    expect(classifyCounterAccount({ accountType: 'liability', nameAr: 'الموردون' })).toBe('operating');
    expect(classifyCounterAccount({ accountType: 'asset', nameAr: 'معدات وآلات' })).toBe('investing');
    expect(classifyCounterAccount({ accountType: 'asset', nameAr: 'العملاء' })).toBe('operating');
    expect(classifyCounterAccount({ accountType: 'revenue', nameAr: 'مبيعات' })).toBe('operating');
  });
});

describe('CashFlowService', () => {
  const svc = new CashFlowService();
  const moves = [
    { account_id: 'a1', code: '1200', name_ar: 'العملاء', name_en: null, account_type: 'asset', amount: '600.00' },
    { account_id: 'a2', code: '1500', name_ar: 'معدات', name_en: null, account_type: 'asset', amount: '-200.00' },
    { account_id: 'a3', code: '3100', name_ar: 'رأس المال', name_en: null, account_type: 'equity', amount: '1000.00' },
    { account_id: 'a4', code: '5100', name_ar: 'مصروفات', name_en: null, account_type: 'expense', amount: '-50.25' },
  ];

  it('splits movements into the three sections and ties to opening and closing cash', async () => {
    const r = await svc.getReport(COMP, { fromDate: '2026-01-01', toDate: '2026-01-31' }, exec('100.00', '1449.75', moves));
    expect(r.operating.total).toBe('549.75');
    expect(r.investing.total).toBe('-200.00');
    expect(r.financing.total).toBe('1000.00');
    expect(r.netChange).toBe('1349.75');
    expect(r.openingCash).toBe('100.00');
    expect(r.closingCash).toBe('1449.75');
    expect(Number(r.openingCash) + Number(r.netChange)).toBeCloseTo(Number(r.closingCash), 2);
  });

  it('rejects missing or reversed dates with Arabic messages', async () => {
    await expect(svc.getReport(COMP, { toDate: '2026-01-31' }, exec('0', '0', []))).rejects.toThrow(ValidationError);
    await expect(svc.getReport(COMP, { fromDate: '2026-02-01', toDate: '2026-01-31' }, exec('0', '0', []))).rejects.toThrow(ValidationError);
  });
});
