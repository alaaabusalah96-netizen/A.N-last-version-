import fs from 'fs';
import { describe, expect, it } from 'vitest';
import { computeOutstandingRemaining } from '../salesInvoiceRepository.js';

/**
 * 5c: customer adjustment notes (migration 121) post their own journal entry, but the invoice-level
 * outstanding list only subtracted collections and returns, so a posted decrease note left the invoice
 * looking fully open and a posted increase note left it looking under-billed. These checks pin the
 * arithmetic and the SQL that feeds it. The arithmetic is behavioural; the SQL checks are contract
 * checks, and the live proof runs against PostgreSQL in scripts/verifyArAdjustmentNotes1.ts.
 */
describe('computeOutstandingRemaining', () => {
  it('subtracts collections and returns', () => {
    expect(computeOutstandingRemaining('1000.00', '400.00', '100.00', '0.00')).toBe(500);
  });

  it('subtracts a posted decrease note', () => {
    expect(computeOutstandingRemaining('1000.00', '0.00', '0.00', '-100.00')).toBe(900);
  });

  it('adds a posted increase note', () => {
    expect(computeOutstandingRemaining('1000.00', '0.00', '0.00', '50.00')).toBe(1050);
  });

  it('combines notes with collections and returns exactly', () => {
    // 1000 - 300 collected - 100 returned - 100 decrease + 50 increase = 550
    expect(computeOutstandingRemaining('1000.00', '300.00', '100.00', '-50.00')).toBe(550);
  });

  it('clamps an over-credited invoice to zero instead of going negative', () => {
    expect(computeOutstandingRemaining('100.00', '0.00', '0.00', '-150.00')).toBe(0);
  });

  it('treats missing components as zero', () => {
    expect(computeOutstandingRemaining('250.50', null, undefined, null)).toBe(250.5);
  });
});

describe('listOutstandingInvoices SQL', () => {
  const src = fs.readFileSync(new URL('../salesInvoiceRepository.ts', import.meta.url), 'utf8');
  const sql = src.slice(src.indexOf('async listOutstandingInvoices'), src.indexOf('export const defaultSalesInvoiceRepository'));

  it('reads customer adjustment notes', () => {
    expect(sql).toContain('FROM adjustment_notes');
    expect(sql).toContain("party_type = 'customer'");
    expect(sql).toContain("status = 'posted'");
  });

  it('signs the note by direction: increase adds, decrease subtracts', () => {
    expect(sql).toMatch(/CASE WHEN direction = 'increase' THEN total_amount ELSE -total_amount END/);
  });

  it('feeds the note total into the remaining balance', () => {
    expect(sql).toContain('computeOutstandingRemaining');
    expect(sql).toContain('adjustmentNet');
  });
});

describe('the other AR consumers of an invoice balance', () => {
  it('the credit-limit exposure nets customer adjustment notes', () => {
    const src = fs.readFileSync(new URL('../salesInvoiceService.ts', import.meta.url), 'utf8');
    const block = src.slice(src.indexOf('Customer credit limit'), src.indexOf('تجاوز حد الائتمان'));
    expect(block).toContain('FROM adjustment_notes');
    expect(block).toContain("party_type = 'customer'");
    expect(block).toContain('COALESCE(adj.total, 0)');
  });

  it('the collection allocation guard reads notes through the one shared balance rule', () => {
    const src = fs.readFileSync(new URL('../salesCollectionService.ts', import.meta.url), 'utf8');
    const block = src.slice(src.indexOf('private async loadInvoiceBalances'), src.indexOf('private async resolveArAccount'));
    expect(block).toContain('FROM adjustment_notes');
    expect(block).toContain("party_type = 'customer'");
    expect(block).toContain('computeOutstandingRemaining');
  });
});
