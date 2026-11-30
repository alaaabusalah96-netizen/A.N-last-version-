// Parses a customers CSV for POST /api/sales/customers/import (all-or-nothing, up to 100 rows).
import { splitCsvRows } from './bankCsv.js';

export interface CustomerCsvRow {
  code: string;
  nameAr: string;
  nameEn?: string;
  phone?: string;
  email?: string;
  taxNumber?: string;
  address?: string;
  creditLimit?: number;
}
export interface CustomerCsvResult { rows: CustomerCsvRow[]; errors: string[] }
export const MAX_CUSTOMER_IMPORT_ROWS = 100;

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const normDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).replace(/٫/g, '.').replace(/٬/g, ',');
const key = (h: string) => normDigits(h).toLowerCase().replace(/[\s_\-.]/g, '');

const HEADERS: Record<keyof CustomerCsvRow, string[]> = {
  code: ['code', 'customercode', 'كود', 'الكود', 'كودالعميل'],
  nameAr: ['namear', 'name', 'الاسم', 'اسمالعميل', 'اسمالعميلعربي', 'الاسمعربي'],
  nameEn: ['nameen', 'englishname', 'الاسمبالانجليزية', 'الاسمبالإنجليزية'],
  phone: ['phone', 'mobile', 'tel', 'الهاتف', 'الموبايل', 'رقمالهاتف'],
  email: ['email', 'mail', 'البريد', 'البريدالالكتروني', 'البريدالإلكتروني'],
  taxNumber: ['taxnumber', 'taxid', 'vat', 'الرقمالضريبي', 'رقمضريبي'],
  address: ['address', 'العنوان'],
  creditLimit: ['creditlimit', 'limit', 'الحدالائتماني', 'حدالائتمان'],
};

export function parseCustomersCsv(text: string): CustomerCsvResult {
  const all = splitCsvRows(text);
  const errors: string[] = [];
  if (all.length < 2) return { rows: [], errors: ['الملف فارغ أو لا يحتوى على صفوف بيانات'] };
  const header = all[0].map(key);
  const col: Partial<Record<keyof CustomerCsvRow, number>> = {};
  (Object.keys(HEADERS) as Array<keyof CustomerCsvRow>).forEach((f) => {
    const i = header.findIndex((h) => HEADERS[f].includes(h));
    if (i >= 0) col[f] = i;
  });
  if (col.code === undefined || col.nameAr === undefined) {
    return { rows: [], errors: ['الأعمدة المطلوبة: الكود، الاسم'] };
  }
  const data = all.slice(1);
  if (data.length > MAX_CUSTOMER_IMPORT_ROWS) {
    return { rows: [], errors: [`الحد الأقصى ${MAX_CUSTOMER_IMPORT_ROWS} عميل فى الملف الواحد (الملف به ${data.length})`] };
  }
  const rows: CustomerCsvRow[] = [];
  const seen = new Set<string>();
  data.forEach((r, idx) => {
    const n = idx + 2;
    const get = (f: keyof CustomerCsvRow) => (col[f] === undefined ? '' : (r[col[f] as number] ?? '').trim());
    const code = get('code').toUpperCase();
    const nameAr = get('nameAr');
    if (!code) { errors.push(`السطر ${n}: الكود مطلوب`); return; }
    if (!nameAr) { errors.push(`السطر ${n}: الاسم مطلوب`); return; }
    if (seen.has(code)) { errors.push(`السطر ${n}: الكود ${code} مكرر داخل الملف`); return; }
    seen.add(code);
    const row: CustomerCsvRow = { code, nameAr };
    for (const f of ['nameEn', 'phone', 'email', 'taxNumber', 'address'] as const) { const v = get(f); if (v) row[f] = f === 'phone' || f === 'taxNumber' ? normDigits(v) : v; }
    const lim = get('creditLimit');
    if (lim) {
      const num = Number(normDigits(lim).replace(/,/g, ''));
      if (!Number.isFinite(num) || num < 0) { errors.push(`السطر ${n}: الحد الائتماني غير صالح`); return; }
      row.creditLimit = num;
    }
    rows.push(row);
  });
  return { rows, errors };
}
