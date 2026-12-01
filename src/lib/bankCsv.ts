// Parses a bank statement CSV into statement lines for POST /api/banking/accounts/:id/statement-lines.
// Debit = withdrawal (سحب / مدين), credit = deposit (إيداع / دائن). A single signed "amount" column is
// also accepted: negative = debit, positive = credit. Dates are YYYY-MM-DD or day-first DD/MM/YYYY.
import { splitCsvRowsDelimited } from './csvDelimiter.js';

// A 500-line statement is a few tens of KB; anything this large is not a statement, so it is refused before it is read.
export const MAX_BANK_CSV_BYTES = 512 * 1024;

export interface BankCsvLine {
  statementDate: string;
  reference: string | null;
  description: string;
  debitAmount: string;
  creditAmount: string;
}
export interface BankCsvResult {
  lines: BankCsvLine[];
  errors: string[];
}

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const normDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).replace(/٫/g, '.').replace(/٬/g, ',');

const HEADERS: Record<string, string[]> = {
  date: ['date', 'statementdate', 'transactiondate', 'التاريخ', 'تاريخ'],
  description: ['description', 'details', 'narrative', 'memo', 'البيان', 'الوصف', 'التفاصيل'],
  reference: ['reference', 'ref', 'referenceno', 'المرجع', 'رقمالمرجع', 'مرجع'],
  debit: ['debit', 'withdrawal', 'withdrawals', 'مدين', 'سحب', 'المسحوبات'],
  credit: ['credit', 'deposit', 'deposits', 'دائن', 'إيداع', 'ايداع', 'الإيداعات'],
  amount: ['amount', 'المبلغ', 'القيمة'],
};

// One detected delimiter for the whole file (see csvDelimiter.ts); the customers import shares this splitter.
export function splitCsvRows(text: string): string[][] {
  return splitCsvRowsDelimited(text);
}

export function parseBankDate(raw: string): string | null {
  const s = normDigits(raw.trim());
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  let y: number, mo: number, d: number;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Returns a signed amount as a number of cents-safe string like "-12.50", or null when not a number. */
export function parseBankAmount(raw: string): { neg: boolean; abs: string } | null {
  let s = normDigits(raw.trim()).replace(/\s/g, '');
  if (s === '') return { neg: false, abs: '0.00' };
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  // Separators: when both are present the LAST one is the decimal mark.
  // A comma alone is decimal only when a single comma is followed by 1-2 trailing digits;
  // comma groups of three (1,234 / 1,234,567) are thousands separators.
  const hasDot = s.includes('.');
  const hasComma = s.includes(',');
  if (hasDot && hasComma) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (hasComma) {
    if ((s.match(/,/g) || []).length === 1 && /,\d{1,2}$/.test(s) && !/^\d{1,3},\d{3}$/.test(s)) {
      s = s.replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  }
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [i, f = ''] = s.split('.');
  return { neg, abs: `${i.replace(/^0+(?=\d)/, '')}.${f.padEnd(2, '0')}` };
}

const key = (h: string) => normDigits(h).toLowerCase().replace(/[\s_\-.]/g, '');

export const MAX_BANK_IMPORT_LINES = 500;

export function parseBankStatementCsv(text: string): BankCsvResult {
  const rows = splitCsvRows(text);
  const errors: string[] = [];
  if (rows.length < 2) return { lines: [], errors: ['الملف فارغ أو لا يحتوي على صفوف بيانات'] };
  if (rows.length - 1 > MAX_BANK_IMPORT_LINES) {
    return { lines: [], errors: [`الحد الأقصى ${MAX_BANK_IMPORT_LINES} سطر فى الملف الواحد (الملف به ${rows.length - 1}). قسّم الكشف على أكثر من ملف`] };
  }
  const head = rows[0].map(key);
  const idx: Record<string, number> = {};
  for (const [field, names] of Object.entries(HEADERS)) {
    const i = head.findIndex((h) => names.map(key).includes(h));
    if (i >= 0) idx[field] = i;
  }
  if (idx.date === undefined) errors.push('عمود التاريخ غير موجود في رأس الملف');
  if (idx.description === undefined) errors.push('عمود البيان غير موجود في رأس الملف');
  if (idx.amount === undefined && idx.debit === undefined && idx.credit === undefined) {
    errors.push('لا يوجد عمود مبلغ (المبلغ أو مدين/دائن) في رأس الملف');
  }
  if (errors.length) return { lines: [], errors };

  const lines: BankCsvLine[] = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const n = r + 1;
    const date = parseBankDate(row[idx.date] ?? '');
    if (!date) { errors.push(`السطر ${n}: تاريخ غير صالح`); continue; }
    const description = (row[idx.description] ?? '').trim();
    if (!description) { errors.push(`السطر ${n}: البيان فارغ`); continue; }
    let debit = '0.00', credit = '0.00';
    if (idx.debit !== undefined || idx.credit !== undefined) {
      const d = parseBankAmount(row[idx.debit ?? -1] ?? '');
      const c = parseBankAmount(row[idx.credit ?? -1] ?? '');
      if (!d || !c) { errors.push(`السطر ${n}: مبلغ غير صالح`); continue; }
      debit = d.abs; credit = c.abs;
      if (d.neg || c.neg) { errors.push(`السطر ${n}: المبالغ في عمودي المدين والدائن يجب ألا تكون سالبة`); continue; }
    } else {
      const a = parseBankAmount(row[idx.amount] ?? '');
      if (!a) { errors.push(`السطر ${n}: مبلغ غير صالح`); continue; }
      if (a.neg) debit = a.abs; else credit = a.abs;
    }
    const dz = Number(debit) === 0, cz = Number(credit) === 0;
    if (dz === cz) { errors.push(`السطر ${n}: يجب أن يكون المبلغ في المدين أو الدائن وليس الاثنين أو لا شيء`); continue; }
    const ref = idx.reference !== undefined ? (row[idx.reference] ?? '').trim() : '';
    lines.push({ statementDate: date, reference: ref || null, description, debitAmount: debit, creditAmount: credit });
  }
  return { lines, errors };
}
