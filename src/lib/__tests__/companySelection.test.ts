import { describe, it, expect } from 'vitest';
import {
  resolveCompanySelection, isCompanyConfirmed, readStoredCompanyId, writeStoredCompanyId,
  SALES_COMPANY_STORAGE_KEY,
} from '../companySelection.js';

const companies = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];

function memStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

describe('company selection', () => {
  it('restores a stored company that still exists in the list', () => {
    expect(resolveCompanySelection(companies, 'c3')).toBe('c3');
  });

  it('never falls back to the first company when nothing is stored or the stored one is gone', () => {
    expect(resolveCompanySelection(companies, '')).toBe('');
    expect(resolveCompanySelection(companies, null)).toBe('');
    expect(resolveCompanySelection(companies, 'deleted-id')).toBe('');
  });

  it('treats a selection as confirmed only when it is present in the loaded list', () => {
    expect(isCompanyConfirmed(companies, 'c2')).toBe(true);
    expect(isCompanyConfirmed(companies, '')).toBe(false);
    expect(isCompanyConfirmed(companies, 'other-tenant')).toBe(false);
    expect(isCompanyConfirmed([], 'c2')).toBe(false);
  });

  it('persists and reads the selection, and tolerates storage errors', () => {
    const s = memStorage();
    writeStoredCompanyId('c2', s);
    expect(readStoredCompanyId(s)).toBe('c2');
    expect(readStoredCompanyId(memStorage({ [SALES_COMPANY_STORAGE_KEY]: 'c1' }))).toBe('c1');
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    expect(readStoredCompanyId(broken)).toBe('');
    expect(() => writeStoredCompanyId('c1', broken)).not.toThrow();
  });
});
