import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { formatDate, formatDateTime } from '../displayDate.js';

function walk(dir: string, out: string[] = []): string[] {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) { if (f.name !== '__tests__') walk(p, out); } else if (/\.tsx?$/.test(f.name)) out.push(p);
  }
  return out;
}

describe('one display format for dates (YYYY-MM-DD), same as the document tables', () => {
  it('formats local date and date-time as ISO-style text with Latin digits', () => {
    const d = new Date(2026, 11, 2, 16, 36, 1);
    expect(formatDate(d)).toBe('2026-12-02');
    expect(formatDateTime(d)).toBe('2026-12-02 16:36');
    expect(formatDate('2026-12-02T10:00:00')).toBe('2026-12-02');
    expect(formatDate('not a date')).toBe('-');
    expect(formatDateTime(null)).toBe('-');
  });
  it('no component formats a date with a locale-specific toLocale*String call', () => {
    const bad: string[] = [];
    for (const f of walk(path.join(__dirname, '../../components'))) {
      const s = fs.readFileSync(f, 'utf8');
      if (/toLocale(Date|Time)?String\(\s*'(ar-EG|en-GB)'/.test(s)) bad.push(path.basename(f));
    }
    expect(bad).toEqual([]);
  });
});
