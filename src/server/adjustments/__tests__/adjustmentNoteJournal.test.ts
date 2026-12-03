import { describe, it, expect } from 'vitest';
import { buildAdjustmentJournalLines } from '../adjustmentNoteJournal.js';

const acc = { receivable: 'AR', payable: 'AP', revenue: 'REV', salesReturns: 'SRET', outputVat: 'OVAT', inputVat: 'IVAT', purchaseCost: 'INV' };
const sum = (ls: any[], k: 'debit' | 'credit') => ls.reduce((s, l) => s + l[k], 0);

describe('adjustment note journal lines (10000 net + 1400 VAT)', () => {
  it('sales increase: Dr AR 11400 / Cr revenue 10000 + Cr output VAT 1400', () => {
    const l = buildAdjustmentJournalLines({ direction: 'increase', partyType: 'customer', net: 10000, tax: 1400, accounts: acc, label: 'N1' });
    expect(l.find((x) => x.accountId === 'AR')).toMatchObject({ debit: 11400, credit: 0 });
    expect(l.find((x) => x.accountId === 'REV')).toMatchObject({ debit: 0, credit: 10000 });
    expect(l.find((x) => x.accountId === 'OVAT')).toMatchObject({ debit: 0, credit: 1400 });
  });
  it('sales decrease: Dr sales returns 10000 + Dr output VAT 1400 / Cr AR 11400', () => {
    const l = buildAdjustmentJournalLines({ direction: 'decrease', partyType: 'customer', net: 10000, tax: 1400, accounts: acc, label: 'N2' });
    expect(l.find((x) => x.accountId === 'SRET')).toMatchObject({ debit: 10000, credit: 0 });
    expect(l.find((x) => x.accountId === 'OVAT')).toMatchObject({ debit: 1400, credit: 0 });
    expect(l.find((x) => x.accountId === 'AR')).toMatchObject({ debit: 0, credit: 11400 });
  });
  it('purchase increase: Dr purchase cost + Dr input VAT / Cr AP', () => {
    const l = buildAdjustmentJournalLines({ direction: 'increase', partyType: 'supplier', net: 10000, tax: 1400, accounts: acc, label: 'N3' });
    expect(l.find((x) => x.accountId === 'INV')).toMatchObject({ debit: 10000, credit: 0 });
    expect(l.find((x) => x.accountId === 'IVAT')).toMatchObject({ debit: 1400, credit: 0 });
    expect(l.find((x) => x.accountId === 'AP')).toMatchObject({ debit: 0, credit: 11400 });
  });
  it('purchase decrease reduces purchase cost (EAS 2 / IAS 2 par 11), never other income', () => {
    const l = buildAdjustmentJournalLines({ direction: 'decrease', partyType: 'supplier', net: 10000, tax: 1400, accounts: acc, label: 'N4' });
    expect(l.find((x) => x.accountId === 'AP')).toMatchObject({ debit: 11400, credit: 0 });
    expect(l.find((x) => x.accountId === 'INV')).toMatchObject({ debit: 0, credit: 10000 });
    expect(l.find((x) => x.accountId === 'IVAT')).toMatchObject({ debit: 0, credit: 1400 });
  });
  it('every entry balances and a zero-tax note has no VAT line', () => {
    for (const direction of ['increase', 'decrease'] as const) for (const partyType of ['customer', 'supplier'] as const) {
      const l = buildAdjustmentJournalLines({ direction, partyType, net: 10000, tax: 0, accounts: acc, label: 'N' });
      expect(sum(l, 'debit')).toBe(sum(l, 'credit'));
      expect(l.length).toBe(2);
    }
  });
});
