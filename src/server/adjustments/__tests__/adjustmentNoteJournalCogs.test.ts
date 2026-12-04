import { describe, it, expect } from 'vitest';
import { buildAdjustmentJournalLines } from '../adjustmentNoteJournal.js';

const acc = { receivable: 'AR', payable: 'AP', revenue: 'REV', salesReturns: 'SRET', outputVat: 'OVAT', inputVat: 'IVAT', purchaseCost: 'INV' };
const sum = (ls: any[], k: 'debit' | 'credit') => Math.round(ls.reduce((s, l) => s + l[k], 0) * 100) / 100;

describe('supplier note: consumed part goes to cost of sales (QA-N-04)', () => {
  it('decrease 100 with 40 consumed: Dr AP 100 / Cr inventory 60 + Cr COGS 40', () => {
    const l = buildAdjustmentJournalLines({ direction: 'decrease', partyType: 'supplier', net: 100, tax: 0, accounts: acc, label: 'N', cogs: { accountId: 'COGS', amount: 40 } });
    expect(l.find((x) => x.accountId === 'AP')).toMatchObject({ debit: 100, credit: 0 });
    expect(l.find((x) => x.accountId === 'INV')).toMatchObject({ debit: 0, credit: 60 });
    expect(l.find((x) => x.accountId === 'COGS')).toMatchObject({ debit: 0, credit: 40 });
    expect(sum(l, 'debit')).toBe(sum(l, 'credit'));
  });
  it('increase 50 with 20 consumed: Dr inventory 30 + Dr COGS 20 / Cr AP 50', () => {
    const l = buildAdjustmentJournalLines({ direction: 'increase', partyType: 'supplier', net: 50, tax: 0, accounts: acc, label: 'N', cogs: { accountId: 'COGS', amount: 20 } });
    expect(l.find((x) => x.accountId === 'INV')).toMatchObject({ debit: 30, credit: 0 });
    expect(l.find((x) => x.accountId === 'COGS')).toMatchObject({ debit: 20, credit: 0 });
    expect(sum(l, 'debit')).toBe(sum(l, 'credit'));
  });
  it('whole amount consumed leaves no inventory line', () => {
    const l = buildAdjustmentJournalLines({ direction: 'decrease', partyType: 'supplier', net: 100, tax: 0, accounts: acc, label: 'N', cogs: { accountId: 'COGS', amount: 100 } });
    expect(l.find((x) => x.accountId === 'INV')).toBeUndefined();
    expect(l.find((x) => x.accountId === 'COGS')).toMatchObject({ credit: 100 });
  });
  it('without a cogs part the lines are unchanged and customer notes ignore it', () => {
    const l = buildAdjustmentJournalLines({ direction: 'decrease', partyType: 'supplier', net: 100, tax: 0, accounts: acc, label: 'N' });
    expect(l.find((x) => x.accountId === 'INV')).toMatchObject({ credit: 100 });
    const c = buildAdjustmentJournalLines({ direction: 'decrease', partyType: 'customer', net: 100, tax: 0, accounts: acc, label: 'N', cogs: { accountId: 'COGS', amount: 40 } });
    expect(c.find((x) => x.accountId === 'COGS')).toBeUndefined();
  });
});
