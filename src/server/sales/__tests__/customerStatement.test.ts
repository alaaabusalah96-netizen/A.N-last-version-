import { describe, it, expect } from 'vitest';
import { CustomerStatementService } from '../customerStatementService.js';
import { ValidationError, NotFoundError } from '../../http/errors.js';

const COMP = '11111111-1111-4111-8111-111111111111';
const CUST = '22222222-2222-4222-8222-222222222222';

function exec(movements: any[], customerFound = true) {
  return {
    query: async (sql: string) => {
      if (sql.includes('FROM sales_customers')) {
        return { rows: customerFound ? [{ id: CUST, code: 'C1', name_ar: 'عميل' }] : [] };
      }
      return { rows: movements };
    },
  } as any;
}

const rows = [
  { type: 'invoice', date: '2026-01-05', doc_no: 'SINV-000001', debit: '1000.00', credit: '0', ord: 1 },
  { type: 'collection', date: '2026-01-10', doc_no: 'COL-000001', debit: '0', credit: '400.00', ord: 2 },
  { type: 'return', date: '2026-02-01', doc_no: 'SRTN-000001', debit: '0', credit: '100.00', ord: 3 },
  { type: 'invoice', date: '2026-02-05', doc_no: null, debit: '50.50', credit: '0', ord: 4 },
];

describe('CustomerStatementService', () => {
  const svc = new CustomerStatementService();

  it('builds a running balance over all movements', async () => {
    const s = await svc.getStatement(COMP, CUST, undefined, undefined, exec(rows));
    expect(s.openingBalance).toBe(0);
    expect(s.lines.map((l) => l.balance)).toEqual([1000, 600, 500, 550.5]);
    expect(s.totalDebit).toBe(1050.5);
    expect(s.totalCredit).toBe(500);
    expect(s.closingBalance).toBe(550.5);
  });

  it('moves earlier movements into the opening balance when a from date is given', async () => {
    const s = await svc.getStatement(COMP, CUST, '2026-02-01', undefined, exec(rows));
    expect(s.openingBalance).toBe(600);
    expect(s.lines).toHaveLength(2);
    expect(s.closingBalance).toBe(550.5);
  });

  it('excludes movements after the to date', async () => {
    const s = await svc.getStatement(COMP, CUST, undefined, '2026-01-31', exec(rows));
    expect(s.lines).toHaveLength(2);
    expect(s.closingBalance).toBe(600);
  });

  it('rejects bad input and unknown customers with Arabic messages', async () => {
    await expect(svc.getStatement(COMP, 'x', undefined, undefined, exec(rows))).rejects.toThrow(ValidationError);
    await expect(svc.getStatement(COMP, CUST, '2026-03-01', '2026-01-01', exec(rows))).rejects.toThrow(ValidationError);
    await expect(svc.getStatement(COMP, CUST, undefined, undefined, exec(rows, false))).rejects.toThrow(NotFoundError);
  });
});
