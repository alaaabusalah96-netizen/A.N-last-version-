import { describe, it, expect } from 'vitest';
import { parseBankStatementCsv, parseBankDate, parseBankAmount } from '../bankCsv.js';

describe('bank statement CSV', () => {
  it('parses debit and credit columns with quotes and thousands separators', () => {
    const csv = 'Date,Description,Reference,Debit,Credit\n2026-01-05,"Transfer, supplier",R1,"1,250.50",\n05/01/2026,Deposit,,,300\n';
    const r = parseBankStatementCsv(csv);
    expect(r.errors).toEqual([]);
    expect(r.lines).toHaveLength(2);
    expect(r.lines[0]).toEqual({ statementDate: '2026-01-05', reference: 'R1', description: 'Transfer, supplier', debitAmount: '1250.50', creditAmount: '0.00' });
    expect(r.lines[1]).toMatchObject({ statementDate: '2026-01-05', reference: null, debitAmount: '0.00', creditAmount: '300.00' });
  });

  it('parses a single signed amount column and Arabic headers and digits', () => {
    const csv = '\uFEFFالتاريخ;البيان;المبلغ\n٢٠٢٦-٠٢-٠١;رسوم;-٥٠٫٢٥\n2026-02-02;إيداع;(10)\n2026-02-03;تحويل;100\n';
    const r = parseBankStatementCsv(csv);
    expect(r.errors).toEqual([]);
    expect(r.lines.map((l) => [l.debitAmount, l.creditAmount])).toEqual([['50.25', '0.00'], ['10.00', '0.00'], ['0.00', '100.00']]);
    expect(r.lines[0].statementDate).toBe('2026-02-01');
  });

  it('reports bad rows by line number in Arabic and keeps the good rows', () => {
    const csv = 'date,description,debit,credit\n2026-13-40,x,5,\n2026-01-01,,5,\n2026-01-01,both,5,5\n2026-01-01,ok,5,\n';
    const r = parseBankStatementCsv(csv);
    expect(r.lines).toHaveLength(1);
    expect(r.errors).toHaveLength(3);
    expect(r.errors[0]).toContain('السطر 2');
  });

  it('rejects a file without the needed columns', () => {
    expect(parseBankStatementCsv('a,b\n1,2\n').errors.length).toBeGreaterThan(0);
    expect(parseBankStatementCsv('').errors.length).toBe(1);
  });

  it('validates dates and amounts', () => {
    expect(parseBankDate('31/02/2026')).toBeNull();
    expect(parseBankDate('2026-02-28')).toBe('2026-02-28');
    expect(parseBankAmount('12.345')).toBeNull();
    expect(parseBankAmount('abc')).toBeNull();
  });
});
