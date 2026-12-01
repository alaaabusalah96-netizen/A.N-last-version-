import { describe, it, expect } from 'vitest';
import { parseItemsCsv, MAX_ITEM_IMPORT_ROWS } from '../itemsCsv.js';

describe('parseItemsCsv', () => {
  it('parses English headers and upper-cases codes', () => {
    const r = parseItemsCsv('code,nameAr,nameEn,uom\nitm-1,صنف أول,Item One,قطعة\nITM-2,صنف ثان,,كرتونة\n');
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0].code).toBe('ITM-1');
    expect(r.rows[0].uom).toBe('قطعة');
    expect(r.rows[1].nameEn).toBeUndefined();
  });

  it('accepts Arabic headers and Arabic digits in codes', () => {
    const r = parseItemsCsv('الكود,الاسم,الوحدة\nصنف-٣,صنف ثالث,علبة\n');
    expect(r.errors).toEqual([]);
    expect(r.rows[0].code).toBe('صنف-3');
  });

  it('reports per-line Arabic errors and duplicates inside the file', () => {
    const r = parseItemsCsv('code,nameAr\nA-1,صنف\nA-1,مكرر\n,بلا كود\nA-2,\n');
    expect(r.rows).toHaveLength(1);
    expect(r.errors[0]).toContain('السطر 3');
    expect(r.errors[0]).toContain('مكرر');
    expect(r.errors[1]).toContain('السطر 4');
    expect(r.errors[2]).toContain('السطر 5');
  });

  it('refuses a file with more than the row limit or missing headers', () => {
    const big = 'code,nameAr\n' + Array.from({ length: MAX_ITEM_IMPORT_ROWS + 1 }, (_, i) => `X-${i},صنف`).join('\n');
    expect(parseItemsCsv(big).errors[0]).toContain('الحد الأقصى');
    expect(parseItemsCsv('foo,bar\n1,2').errors[0]).toContain('الأعمدة المطلوبة');
  });
});
