import { describe, it, expect } from 'vitest';
import { parseCustomersCsv } from '../customersCsv.js';

describe('parseCustomersCsv', () => {
  it('parses Arabic and English headers, uppercases codes, converts Arabic digits', () => {
    const r = parseCustomersCsv('الكود,الاسم,الهاتف,الحد الائتماني\nc-1,شركة أ,٠١٠٠,"١٬٥٠٠"\nc-2,شركة ب,,');
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      { code: 'C-1', nameAr: 'شركة أ', phone: '0100', creditLimit: 1500 },
      { code: 'C-2', nameAr: 'شركة ب' },
    ]);
  });
  it('reports duplicates inside the file, missing values and bad limits with line numbers', () => {
    const r = parseCustomersCsv('code,name,creditLimit\nA,x,5\na,y,\n,z,\nB,,\nC,w,abc');
    expect(r.rows.map((x) => x.code)).toEqual(['A']);
    expect(r.errors).toEqual([
      'السطر 3: الكود A مكرر داخل الملف',
      'السطر 4: الكود مطلوب',
      'السطر 5: الاسم مطلوب',
      'السطر 6: الحد الائتماني غير صالح',
    ]);
  });
  it('requires code and name columns and enforces the 100 row cap', () => {
    expect(parseCustomersCsv('a,b\n1,2').errors[0]).toMatch(/الأعمدة المطلوبة/);
    const big = 'code,name\n' + Array.from({ length: 101 }, (_, i) => `C${i},n`).join('\n');
    expect(parseCustomersCsv(big).errors[0]).toMatch(/الحد الأقصى 100/);
  });
});
