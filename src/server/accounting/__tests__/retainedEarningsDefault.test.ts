import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DEFAULT_ARABIC_COA } from '../accountService';

describe('year close retained earnings account', () => {
  it('default chart has a postable equity retained earnings account separate from share capital', () => {
    const re = DEFAULT_ARABIC_COA.find((a) => /مبقاة/.test(a.nameAr));
    expect(re).toBeTruthy();
    expect(re!.accountType).toBe('equity');
    expect(re!.isPostable).toBe(true);
    expect(re!.code).not.toBe('3100');
    expect(new Set(DEFAULT_ARABIC_COA.map((a) => a.code)).size).toBe(DEFAULT_ARABIC_COA.length);
  });

  it('default chart has a postable employee custody receivable account (1300)', () => {
    const c = DEFAULT_ARABIC_COA.find((a) => a.code === '1300');
    expect(c).toBeTruthy();
    expect(c!.accountType).toBe('asset');
    expect(c!.isPostable).toBe(true);
    expect(/عهد/.test(c!.nameAr)).toBe(true);
  });

  it('year close dialog never defaults to the first equity account and warns on a non retained-earnings choice', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/components/accounting/PeriodsPanel.tsx'), 'utf8');
    expect(src).not.toContain('retainedEarningsAccountId: eq[0].id');
    expect(src).toContain('isRetainedEarningsName');
    expect(src).toContain('yc-re-account-note');
    expect(src).toContain('اختر حساب الأرباح المبقاة');
  });

  it('year close dialog offers to create a retained earnings account when the chart has none', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/components/accounting/PeriodsPanel.tsx'), 'utf8');
    expect(src).toContain('yc-no-re-account');
    expect(src).toContain('yc-create-re-account');
    expect(src).toContain('handleCreateRetainedEarnings');
  });
});
