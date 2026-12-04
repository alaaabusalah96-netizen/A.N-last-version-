import fs from 'fs';
import { describe, expect, it } from 'vitest';
import { CustomerStatementService } from '../customerStatementService.js';

const COMP = '11111111-1111-4111-8111-111111111111';
const CUST = '22222222-2222-4222-8222-222222222222';

function exec(movements: any[]) {
  return {
    query: async (sql: string) => {
      if (sql.includes('FROM sales_customers')) {
        return { rows: [{ id: CUST, code: 'C1', name_ar: 'عميل' }] };
      }
      return { rows: movements };
    },
  } as any;
}

/**
 * 5c: the customer statement showed invoices, collections and returns but not customer adjustment
 * notes, so its closing balance disagreed with the aging report for the same customer. The movement
 * rows here are what the SQL now returns; the running balance is behavioural, the SQL checks are
 * contract checks and the live proof is scripts/verifyArAdjustmentNotes1.ts.
 */
describe('customer statement with adjustment notes', () => {
  const svc = new CustomerStatementService();
  const rows = [
    { type: 'invoice', date: '2026-01-05', doc_no: 'SINV-000001', debit: '1000.00', credit: '0', ord: 1 },
    { type: 'collection', date: '2026-01-10', doc_no: 'COL-000001', debit: '0', credit: '300.00', ord: 2 },
    { type: 'adjustment_decrease', date: '2026-01-15', doc_no: 'ADJN-000001', debit: '0', credit: '100.00', ord: 3 },
    { type: 'adjustment_increase', date: '2026-01-20', doc_no: 'ADJN-000002', debit: '50.00', credit: '0', ord: 4 },
    { type: 'return', date: '2026-02-01', doc_no: 'SRTN-000001', debit: '0', credit: '100.00', ord: 5 },
  ];

  it('includes both note directions in the running balance', () => {
    // 1000 - 300 - 100 + 50 - 100 = 550
    return svc.getStatement(COMP, CUST, undefined, undefined, exec(rows)).then((s) => {
      expect(s.lines.map((l) => l.balance)).toEqual([1000, 700, 600, 650, 550]);
      expect(s.totalDebit).toBe(1050);
      expect(s.totalCredit).toBe(500);
      expect(s.closingBalance).toBe(550);
      expect(s.lines.map((l) => l.type)).toEqual([
        'invoice',
        'collection',
        'adjustment_decrease',
        'adjustment_increase',
        'return',
      ]);
    });
  });

  it('carries a note posted before the from date into the opening balance', async () => {
    const s = await svc.getStatement(COMP, CUST, '2026-01-16', undefined, exec(rows));
    expect(s.openingBalance).toBe(600);
    expect(s.closingBalance).toBe(550);
  });

  const src = fs.readFileSync(new URL('../customerStatementService.ts', import.meta.url), 'utf8');

  it('selects posted customer adjustment notes as movements', () => {
    expect(src).toContain('FROM adjustment_notes');
    expect(src).toContain("party_type = 'customer'");
    expect(src).toContain("status = 'posted'");
  });

  it('books an increase as debit and a decrease as credit', () => {
    expect(src).toMatch(/WHEN an\.direction = 'increase' THEN an\.total_amount ELSE 0 END/);
    expect(src).toMatch(/WHEN an\.direction = 'decrease' THEN an\.total_amount ELSE 0 END/);
  });
});
