import { describe, it, expect } from 'vitest';
import { normalizeBankReference } from '../bankReference.js';

describe('normalizeBankReference', () => {
  it('trims, collapses spaces, uppercases and maps Arabic digits', () => {
    expect(normalizeBankReference('  tr-001 ')).toBe('TR-001');
    expect(normalizeBankReference('TR\u00A0\u00A0001')).toBe('TR 001');
    expect(normalizeBankReference('REF-\u0661\u0662\u0663')).toBe('REF-123');
  });
  it('removes zero-width and direction characters', () => {
    expect(normalizeBankReference('A\u200BB\u200EC\uFEFF')).toBe('ABC');
  });
  it('turns empty or blank references into null', () => {
    expect(normalizeBankReference('')).toBeNull();
    expect(normalizeBankReference('   ')).toBeNull();
    expect(normalizeBankReference(null)).toBeNull();
    expect(normalizeBankReference(undefined)).toBeNull();
  });
});
