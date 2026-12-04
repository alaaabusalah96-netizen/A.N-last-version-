/**
 * Normalisation for numeric form input in an Arabic-first UI.
 * A browser `input type="number"` rejects Arabic-Indic digits outright: the field's value becomes ""
 * and the app's `parseFloat(value) || 0` then saves a silent zero. Prices and costs accept zero on the
 * server, so that zero reaches the ledger. These helpers are the single place that turns what the user
 * actually types into a number, so every money and quantity field can share one rule.
 *
 * Rules:
 *  - Arabic-Indic (٠-٩) and Eastern Arabic (۰-۹) digits map to ASCII digits.
 *  - ٫ (Arabic decimal separator) becomes a point; ٬ (Arabic thousands separator) is dropped.
 *  - Spaces (including NBSP and thin space) are dropped: "١ ٢٥٠" is a thousands grouping here.
 *  - A comma is a decimal separator when it is followed by 1-2 digits ("12,5" -> 12.5) and a thousands
 *    separator otherwise ("1,250" -> 1250, "1,250.75" -> 1250.75).
 *  - Empty or unparseable input returns null. It never returns 0: a zero the user did not type is a
 *    wrong amount, while a zero the user did type is legitimate.
 */
const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const EASTERN_ARABIC = '۰۱۲۳۴۵۶۷۸۹';

export function normalizeNumericInput(raw: string): string {
  let s = String(raw ?? '');
  s = s.replace(/[٠-٩]/g, (d) => String(ARABIC_INDIC.indexOf(d)));
  s = s.replace(/[۰-۹]/g, (d) => String(EASTERN_ARABIC.indexOf(d)));
  s = s.replace(/\u066B/g, '.');
  s = s.replace(/\u066C/g, '');
  s = s.replace(/[\s\u00A0\u2009\u202F]/g, '');
  return s;
}

export function parseNumericInput(raw: string): number | null {
  let s = normalizeNumericInput(raw);
  if (s === '') return null;
  if (s.includes(',')) {
    if (s.includes('.')) {
      s = s.replace(/,/g, '');
    } else {
      const parts = s.split(',');
      if (parts.length === 2 && parts[1].length > 0 && parts[1].length !== 3) {
        s = `${parts[0]}.${parts[1]}`;
      } else {
        s = s.replace(/,/g, '');
      }
    }
  }
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Money and quantity fields shared by every document line in sales and purchasing. */
export const MONEY_QTY_FIELDS = ['qty', 'unitPrice', 'unitCost', 'taxRate', 'discountRate'] as const;

/**
 * Reads a value that may arrive as a number (a typed form) or as a string (an API client that posted
 * "١٢٥"). Returns null when nothing usable was supplied, so the caller's own validation decides the
 * message. A supplied zero comes back as 0 and is never confused with a missing value.
 */
export function coerceNumericField(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return parseNumericInput(value);
  return null;
}

/**
 * Rewrites the money and quantity fields of every document line in place, so a price or quantity that
 * arrived as an Arabic-digit string reaches the existing per-line validation and the totals as a number.
 * Values that cannot be read are left exactly as they came in: validation then rejects them with its own
 * Arabic message instead of the document silently carrying a zero nobody typed.
 */
export function normalizeNumericFields(rows: unknown, fields: readonly string[] = MONEY_QTY_FIELDS): void {
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const record = row as Record<string, unknown>;
    for (const field of fields) {
      if (!Object.prototype.hasOwnProperty.call(record, field)) continue;
      const parsed = coerceNumericField(record[field]);
      if (parsed !== null) record[field] = parsed;
    }
  }
}
