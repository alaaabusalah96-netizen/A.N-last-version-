import { describe, it, expect } from 'vitest';
import { normalizeNumericInput, parseNumericInput } from '../numberInput.js';

describe('normalizeNumericInput — Arabic-Indic digits and separators', () => {
  it('maps Arabic-Indic digits to ASCII digits', () => {
    expect(normalizeNumericInput('١٢٥')).toBe('125');
    expect(normalizeNumericInput('٠')).toBe('0');
    expect(normalizeNumericInput('١٢٣٤٥٦٧٨٩٠')).toBe('1234567890');
  });

  it('maps the Arabic decimal separator ٫ to a point', () => {
    expect(normalizeNumericInput('١٢٫٥')).toBe('12.5');
  });

  it('drops the Arabic thousands separator ٬', () => {
    expect(normalizeNumericInput('١٬٢٥٠')).toBe('1250');
  });

  it('trims spaces and Arabic thousands spaces', () => {
    expect(normalizeNumericInput('  ١٢٥  ')).toBe('125');
  });

  it('leaves plain ASCII numbers untouched', () => {
    expect(normalizeNumericInput('125.75')).toBe('125.75');
    expect(normalizeNumericInput('-3')).toBe('-3');
  });
});

describe('parseNumericInput — number or null, never a silent zero', () => {
  it('parses Arabic-Indic digits to the right number', () => {
    expect(parseNumericInput('١٢٥')).toBe(125);
    expect(parseNumericInput('١٢٫٥')).toBe(12.5);
    expect(parseNumericInput('١٬٢٥٠٫٧٥')).toBe(1250.75);
  });

  it('reads a comma as the decimal separator when the group is not three digits (12,5)', () => {
    expect(parseNumericInput('12,5')).toBe(12.5);
    expect(parseNumericInput('١٢,٥')).toBe(12.5);
  });

  it('reads a comma as a thousands separator when it groups three digits (1,250)', () => {
    expect(parseNumericInput('1,250')).toBe(1250);
    expect(parseNumericInput('1,250.75')).toBe(1250.75);
  });

  it('returns null for empty or unparseable input instead of zero', () => {
    expect(parseNumericInput('')).toBeNull();
    expect(parseNumericInput('   ')).toBeNull();
    expect(parseNumericInput('abc')).toBeNull();
    expect(parseNumericInput('١٢abc')).toBeNull();
  });

  it('keeps a deliberate zero as zero, not null', () => {
    expect(parseNumericInput('0')).toBe(0);
    expect(parseNumericInput('٠')).toBe(0);
    expect(parseNumericInput('0.00')).toBe(0);
  });
});
