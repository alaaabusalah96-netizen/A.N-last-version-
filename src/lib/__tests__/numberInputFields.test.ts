import { describe, expect, it } from 'vitest';
import { MONEY_QTY_FIELDS, coerceNumericField, normalizeNumericFields } from '../numberInput.js';

/**
 * 5د: the server-side half of Arabic numeric input. The form normalises what the user types, but an
 * API client can still post "١٢٥" as a price. One shared helper turns those strings into numbers so
 * the existing per-line validation (which already allows a deliberate 0 and rejects NaN) sees a number.
 * Nothing here may invent a zero: an empty or unparseable value stays untouched so validation rejects it.
 */
describe('coerceNumericField', () => {
  it('reads Arabic-Indic and Eastern Arabic digits', () => {
    expect(coerceNumericField('١٢٥')).toBe(125);
    expect(coerceNumericField('۱۲۵')).toBe(125);
    expect(coerceNumericField('١٢٫٥')).toBe(12.5);
  });

  it('reads grouped and comma-decimal forms', () => {
    expect(coerceNumericField('1,250')).toBe(1250);
    expect(coerceNumericField('12,5')).toBe(12.5);
    expect(coerceNumericField('١٬٢٥٠٫٧٥')).toBe(1250.75);
  });

  it('keeps a deliberate zero as zero', () => {
    expect(coerceNumericField('0')).toBe(0);
    expect(coerceNumericField('٠')).toBe(0);
    expect(coerceNumericField(0)).toBe(0);
  });

  it('returns null for empty, missing or unparseable values, never 0', () => {
    expect(coerceNumericField('')).toBeNull();
    expect(coerceNumericField('   ')).toBeNull();
    expect(coerceNumericField('abc')).toBeNull();
    expect(coerceNumericField(undefined)).toBeNull();
    expect(coerceNumericField(null)).toBeNull();
    expect(coerceNumericField(Number.NaN)).toBeNull();
  });

  it('passes finite numbers through untouched', () => {
    expect(coerceNumericField(125.75)).toBe(125.75);
    expect(coerceNumericField(-3)).toBe(-3);
  });
});

describe('normalizeNumericFields', () => {
  it('rewrites only the money and quantity fields of each line', () => {
    const lines: Array<Record<string, unknown>> = [
      { itemId: 'ITEM-1', qty: '٣', unitPrice: '١٢٥', taxRate: '١٤', discountRate: '0', memo: '١٢٥' },
    ];
    normalizeNumericFields(lines);
    expect(lines[0]).toEqual({ itemId: 'ITEM-1', qty: 3, unitPrice: 125, taxRate: 14, discountRate: 0, memo: '١٢٥' });
  });

  it('leaves empty and unparseable values in place so validation rejects them', () => {
    const lines: Array<Record<string, unknown>> = [{ itemId: 'ITEM-1', qty: 1, unitPrice: '' }];
    normalizeNumericFields(lines);
    expect(lines[0].unitPrice).toBe('');
    expect(typeof lines[0].unitPrice).not.toBe('number');
  });

  it('never turns a missing price into zero', () => {
    const lines: Array<Record<string, unknown>> = [{ itemId: 'ITEM-1', qty: 1 }];
    normalizeNumericFields(lines);
    expect(lines[0]).not.toHaveProperty('unitPrice');
    expect(lines[0].unitPrice).toBeUndefined();
  });

  it('is a no-op for a missing or non-array line list', () => {
    expect(() => normalizeNumericFields(undefined)).not.toThrow();
    expect(() => normalizeNumericFields(null)).not.toThrow();
    expect(() => normalizeNumericFields({} as unknown)).not.toThrow();
  });

  it('covers every money and quantity field the document forms collect', () => {
    expect([...MONEY_QTY_FIELDS]).toEqual(['qty', 'unitPrice', 'unitCost', 'taxRate', 'discountRate']);
  });
});
