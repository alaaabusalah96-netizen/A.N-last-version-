import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { docNo } from '../docNo.js';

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

describe('screens never show an id fragment as a document number', () => {
  const walk = (d: string, acc: string[] = []): string[] => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== '__tests__') walk(p, acc); } else if (p.endsWith('.tsx')) acc.push(p);
    }
    return acc;
  };
  it('no "<something>No || <id>.slice(0, 8)" fallback and no draft label built from an id', () => {
    const bad: string[] = [];
    for (const f of walk('src/components')) {
      const src = fs.readFileSync(f, 'utf8');
      src.split('\n').forEach((line, i) => {
        if (/(No|no)\)?\s*\|\|\s*[^|]*\.slice\(0, ?8\)/.test(line) || /مسودة \(\$\{/.test(line)) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
