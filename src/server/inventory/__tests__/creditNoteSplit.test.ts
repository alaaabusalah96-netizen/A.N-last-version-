import { describe, it, expect } from 'vitest';
import { splitCreditNoteAmount } from '../creditNoteSplit.js';

// MONEY_SCALE = 2 (minor units), QTY_SCALE = 4 (minor units) — the same scales the valuation service uses.
const money = (v: string) => BigInt(Math.round(Number(v) * 100));
const qty = (v: string) => BigInt(Math.round(Number(v) * 10000));

describe('supplier credit note price reduction split between inventory and COGS', () => {
  it('splits a mixed line by the quantity still on hand vs the quantity already sold', () => {
    // 10 invoiced units worth 1,000.00; 4 still on hand, 6 consumed; note 200.00
    const r = splitCreditNoteAmount(money('200'), [
      { lineId: 'l1', lineAmountUnits: money('1000'), invoicedQtyUnits: qty('10'), remainingQtyUnits: qty('4') },
    ]);
    expect(r.inventoryUnits).toBe(money('80'));
    expect(r.cogsUnits).toBe(money('120'));
    expect(r.inventoryUnits + r.cogsUnits).toBe(money('200'));
  });

  it('sends the whole note to COGS when every unit is already sold, with inventory exactly zero', () => {
    const r = splitCreditNoteAmount(money('200'), [
      { lineId: 'l1', lineAmountUnits: money('1000'), invoicedQtyUnits: qty('10'), remainingQtyUnits: 0n },
    ]);
    expect(r.inventoryUnits).toBe(0n);
    expect(r.cogsUnits).toBe(money('200'));
  });

  it('keeps the whole note in inventory when nothing has been consumed, with COGS exactly zero', () => {
    const r = splitCreditNoteAmount(money('200'), [
      { lineId: 'l1', lineAmountUnits: money('1000'), invoicedQtyUnits: qty('10'), remainingQtyUnits: qty('10') },
    ]);
    expect(r.inventoryUnits).toBe(money('200'));
    expect(r.cogsUnits).toBe(0n);
  });

  it('never puts more than the invoiced quantity in inventory when the remaining quantity is overstated', () => {
    const r = splitCreditNoteAmount(money('200'), [
      { lineId: 'l1', lineAmountUnits: money('1000'), invoicedQtyUnits: qty('10'), remainingQtyUnits: qty('14') },
    ]);
    expect(r.inventoryUnits).toBe(money('200'));
    expect(r.cogsUnits).toBe(0n);
  });

  it('spreads the note across several lines by line value and keeps the total exact', () => {
    const r = splitCreditNoteAmount(money('100'), [
      { lineId: 'l1', lineAmountUnits: money('600'), invoicedQtyUnits: qty('6'), remainingQtyUnits: 0n },
      { lineId: 'l2', lineAmountUnits: money('400'), invoicedQtyUnits: qty('4'), remainingQtyUnits: qty('4') },
    ]);
    expect(r.perLine[0].amountUnits).toBe(money('60'));
    expect(r.perLine[1].amountUnits).toBe(money('40'));
    expect(r.cogsUnits).toBe(money('60'));
    expect(r.inventoryUnits).toBe(money('40'));
  });

  it('keeps an exact total when the note does not divide evenly across equal lines', () => {
    const r = splitCreditNoteAmount(100n, [
      { lineId: 'l1', lineAmountUnits: money('100'), invoicedQtyUnits: qty('1'), remainingQtyUnits: 0n },
      { lineId: 'l2', lineAmountUnits: money('100'), invoicedQtyUnits: qty('1'), remainingQtyUnits: 0n },
      { lineId: 'l3', lineAmountUnits: money('100'), invoicedQtyUnits: qty('1'), remainingQtyUnits: 0n },
    ]);
    const sum = r.perLine.reduce((s, l) => s + l.amountUnits, 0n);
    expect(sum).toBe(100n);
    expect(r.inventoryUnits + r.cogsUnits).toBe(100n);
  });

  it('refuses a non-positive note amount or an empty line list', () => {
    expect(() => splitCreditNoteAmount(0n, [{ lineId: 'l1', lineAmountUnits: money('10'), invoicedQtyUnits: qty('1'), remainingQtyUnits: qty('1') }])).toThrow();
    expect(() => splitCreditNoteAmount(money('10'), [])).toThrow();
  });
});
