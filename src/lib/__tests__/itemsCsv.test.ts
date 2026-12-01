import { describe, it, expect } from 'vitest';
import { parseItemsCsv, MAX_ITEM_IMPORT_ROWS, MAX_ITEM_CSV_BYTES } from '../itemsCsv.js';
import { detectCsvDelimiter, splitCsvRowsDelimited } from '../csvDelimiter.js';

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
  it('reads an Excel semicolon file and keeps a decimal comma inside its cell', () => {
    const r = parseItemsCsv('\uFEFFcode;nameAr;nameEn;uom\nA-1;صنف 1,5 كجم;Item 1,5;كجم\nA-2;صنف ثان;;قطعة\r\n');
    expect(r.errors).toEqual([]);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0].nameAr).toBe('صنف 1,5 كجم');
    expect(r.rows[0].nameEn).toBe('Item 1,5');
  });

  it('reads a tab separated file (Excel "Unicode text") with Arabic digits and UTF-8 names', () => {
    const r = parseItemsCsv('الكود\tالاسم\tالوحدة\n١٢٣\tمنتج عربى\tعلبة\n');
    expect(r.errors).toEqual([]);
    expect(r.rows[0].code).toBe('123');
    expect(r.rows[0].nameAr).toBe('منتج عربى');
  });

  it('keeps commas, semicolons and doubled quotes inside quoted cells', () => {
    const r = parseItemsCsv('code,nameAr,nameEn\nQ-1,"صنف, به فاصلة; وفاصلة منقوطة","He said ""hi"""\n');
    expect(r.errors).toEqual([]);
    expect(r.rows[0].nameAr).toBe('صنف, به فاصلة; وفاصلة منقوطة');
    expect(r.rows[0].nameEn).toBe('He said "hi"');
  });

  it('uses exactly one delimiter for the whole file', () => {
    expect(detectCsvDelimiter('a;b;c\n1,5;2;3')).toBe(';');
    expect(detectCsvDelimiter('a,b,c\n1;2;3')).toBe(',');
    expect(detectCsvDelimiter('a\tb\tc')).toBe('\t');
    expect(detectCsvDelimiter('"a;b";c;d')).toBe(';');
    expect(splitCsvRowsDelimited('a;b\n1,5;2')[1]).toEqual(['1,5', '2']);
  });

  it('exposes a file size limit well above a 100 row file and below the request body limit scale', () => {
    expect(MAX_ITEM_CSV_BYTES).toBeGreaterThan(20 * 1024);
    expect(MAX_ITEM_CSV_BYTES).toBeLessThanOrEqual(1024 * 1024);
  });
});
