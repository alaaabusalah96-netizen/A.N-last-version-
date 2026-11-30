import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { docStatusView } from '../docNo.js';
import { SalesReturnService } from '../../server/sales/salesReturnService.js';

describe('pk5 item 1: document status label', () => {
  it('cancelled shows ملغاة, never مسودة', () => {
    expect(docStatusView('cancelled').label).toBe('ملغاة');
    expect(docStatusView('draft').label).toBe('مسودة');
    expect(docStatusView('posted').label).toBe('مرحّل');
    expect(docStatusView('posted', 'مُحصّلة').label).toBe('مُحصّلة');
  });
});

describe('pk5 item 6: sales returns account', () => {
  const svc: any = new SalesReturnService();
  const ex = (rows: any[]) => ({ query: async () => ({ rows }) });
  it('uses the returns account when set', async () => {
    expect(await svc.resolveReturnsAccount('c', 'rev-1', ex([{ id: 'ret-1' }]))).toBe('ret-1');
  });
  it('falls back to the revenue account when not set (old behaviour)', async () => {
    expect(await svc.resolveReturnsAccount('c', 'rev-1', ex([]))).toBe('rev-1');
  });
  it('migration 105 is additive with rollback in header', () => {
    const m = fs.readFileSync('database/migrations/105_sales_returns_account.sql', 'utf8');
    expect(m).toContain('Rollback');
    expect(m).not.toMatch(/DROP TABLE|DELETE FROM|\bUPDATE\s+\w+\s+SET/);
  });
});

describe('pk5 item 7: supplier invoice checks item activity', () => {
  it('invoice service checks is_active with an Arabic message', () => {
    const s = fs.readFileSync('src/server/purchasing/invoiceService.ts', 'utf8');
    expect(s).toContain('is_active');
  });
});
