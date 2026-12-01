// Parses an items master CSV for POST /api/inventory/items/import (all-or-nothing, up to 100 rows).
import { splitCsvRowsDelimited } from './csvDelimiter.js';

export interface ItemCsvRow {
  code: string;
  nameAr: string;
  nameEn?: string;
  uom?: string;
}
export interface ItemCsvResult { rows: ItemCsvRow[]; errors: string[] }
export const MAX_ITEM_IMPORT_ROWS = 100;
// A 100-row items file is a few KB; anything this large is not an items file, so it is refused before it is read.
export const MAX_ITEM_CSV_BYTES = 256 * 1024;

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const normDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).replace(/٫/g, '.').replace(/٬/g, ',');
const key = (h: string) => normDigits(h).toLowerCase().replace(/[\s_\-.]/g, '');

const HEADERS: Record<keyof ItemCsvRow, string[]> = {
  code: ['code', 'itemcode', 'sku', 'كود', 'الكود', 'كودالصنف', 'رمزالصنف'],
  nameAr: ['namear', 'name', 'الاسم', 'اسمالصنف', 'اسمالصنفعربي', 'الاسمعربي'],
  nameEn: ['nameen', 'englishname', 'الاسمبالانجليزية', 'الاسمبالإنجليزية'],
  uom: ['uom', 'unit', 'الوحدة', 'وحدةالقياس'],
};

export function parseItemsCsv(text: string): ItemCsvResult {
  const all = splitCsvRowsDelimited(text);
  const errors: string[] = [];
  if (all.length < 2) return { rows: [], errors: ['الملف فارغ أو لا يحتوى على صفوف بيانات'] };
  const header = all[0].map(key);
  const col: Partial<Record<keyof ItemCsvRow, number>> = {};
  (Object.keys(HEADERS) as Array<keyof ItemCsvRow>).forEach((f) => {
    const i = header.findIndex((h) => HEADERS[f].includes(h));
    if (i >= 0) col[f] = i;
  });
  if (col.code === undefined || col.nameAr === undefined) {
    return { rows: [], errors: ['الأعمدة المطلوبة: الكود، الاسم'] };
  }
  const data = all.slice(1);
  if (data.length > MAX_ITEM_IMPORT_ROWS) {
    return { rows: [], errors: [`الحد الأقصى ${MAX_ITEM_IMPORT_ROWS} صنف فى الملف الواحد (الملف به ${data.length})`] };
  }
  const rows: ItemCsvRow[] = [];
  const seen = new Set<string>();
  data.forEach((r, idx) => {
    const n = idx + 2;
    const get = (f: keyof ItemCsvRow) => (col[f] === undefined ? '' : (r[col[f] as number] ?? '').trim());
    const code = normDigits(get('code')).toUpperCase();
    const nameAr = get('nameAr');
    if (!code) { errors.push(`السطر ${n}: الكود مطلوب`); return; }
    if (!nameAr) { errors.push(`السطر ${n}: الاسم مطلوب`); return; }
    if (seen.has(code)) { errors.push(`السطر ${n}: الكود ${code} مكرر داخل الملف`); return; }
    seen.add(code);
    const row: ItemCsvRow = { code, nameAr };
    const nameEn = get('nameEn'); if (nameEn) row.nameEn = nameEn;
    const uom = get('uom'); if (uom) row.uom = uom;
    rows.push(row);
  });
  return { rows, errors };
}
