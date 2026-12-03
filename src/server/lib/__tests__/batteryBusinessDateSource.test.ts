import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { getBusinessDateToday } from '../calendarDate.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..', '..', '..');

/**
 * The product decides "today" from the company's calendar day (Africa/Cairo by default), not from
 * the runner's UTC date. Between 00:00 and 02:00 Cairo those are different days, so a battery script
 * that builds its business date with `new Date().toISOString().slice(0, 10)` opens a period for the
 * wrong month and posts vouchers dated outside it. These scripts must resolve the business date the
 * same way the product does.
 *
 * This is a source-contract check, not a behavioural one: it proves the scripts use the shared
 * resolver. The behavioural proof of the resolver itself is in calendarDate.test.ts.
 */
const SCRIPTS = [
  'scripts/verifyCashHttp1.ts',
  'scripts/verifyAdjustmentNotesHttp1.ts',
  'scripts/verifyCashPeriodReport1.ts',
  'scripts/verifyCashVoucherLines1.ts',
  'scripts/verifyCashVouchersReports1.ts',
  'scripts/verifySalesCollectionLines1.ts',
  'scripts/verifySupplierPaymentLines1.ts',
  'scripts/verifyOrderReservation1.ts',
];

describe('battery scripts derive their business date from the company calendar', () => {
  for (const rel of SCRIPTS) {
    it(`${rel} resolves the business date instead of the UTC date`, () => {
      const src = readFileSync(join(repoRoot, rel), 'utf8');
      expect(src).toContain('resolveCompanyToday(');
      expect(src).not.toContain('new Date().toISOString().slice(0, 10)');
      expect(src).not.toContain('now.toISOString().slice(0, 10)');
    });
  }

  it('the resolver returns the Cairo calendar day for a UTC instant that is already the next day there', () => {
    // 2026-03-01T22:30:00Z is 2026-03-02 00:30 in Africa/Cairo (UTC+2).
    expect(getBusinessDateToday('Africa/Cairo', new Date('2026-03-01T22:30:00Z'))).toBe('2026-03-02');
  });
});
