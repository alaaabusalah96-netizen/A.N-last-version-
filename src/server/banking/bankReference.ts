// One normal form for a bank statement reference, used for the duplicate check AND for what is stored,
// so " tr-001 ", "TR-001", "TR  001" with a non-breaking space and Arabic-digit copies are the same reference.
const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g;

export function normalizeBankReference(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw)
    .replace(/[٠-٩]/g, (d) => String(ARABIC_INDIC.indexOf(d)))
    .replace(INVISIBLE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
  return s === '' ? null : s;
}

/** The same normal form computed in SQL, so rows stored before normalisation existed still match a new import. */
export const SQL_NORMALIZED_REFERENCE = (col: string) =>
  `NULLIF(upper(btrim(regexp_replace(regexp_replace(translate(${col}, '٠١٢٣٤٥٦٧٨٩', '0123456789'), '[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]', '', 'g'), '\\s+', ' ', 'g'))), '')`;
