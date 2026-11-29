import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { docNo, sourceLabelAr } from '../docNo.js';

describe('docNo', () => {
  it('shows the number when there is one', () => {
    expect(docNo('PINV-000012')).toBe('PINV-000012');
  });
  it('shows a draft label, never an id, when there is no number', () => {
    expect(docNo(null)).toBe('مسودة');
    expect(docNo(undefined)).toBe('مسودة');
    expect(docNo('   ')).toBe('مسودة');
    expect(docNo('', '—')).toBe('—');
  });
});

describe('sourceLabelAr', () => {
  it('names the kind in Arabic and adds the number when there is one, never an id', () => {
    expect(sourceLabelAr('GRN', 'GRN-000005')).toBe('استلام GRN-000005');
    expect(sourceLabelAr('WAREHOUSE_TRANSFER', null)).toBe('تحويل مخزني');
    expect(sourceLabelAr('SOMETHING_NEW', '')).toBe('مستند آخر');
  });
});

describe('screens never show an id fragment as a document number', () => {
  const walk = (d: string, acc: string[] = []): string[] => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== '__tests__') walk(p, acc); } else if (p.endsWith('.tsx')) acc.push(p);
    }
    return acc;
  };
  it('no id fragment (slice(0, 8)) of any kind and no draft label built from an id', () => {
    const bad: string[] = [];
    for (const f of walk('src/components')) {
      const src = fs.readFileSync(f, 'utf8');
      src.split('\n').forEach((line, i) => {
        if (/\.slice\(0, ?8\)/.test(line) || /مسودة \(\$\{/.test(line)) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
