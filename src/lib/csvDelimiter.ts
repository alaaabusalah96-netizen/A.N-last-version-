// CSV splitting with ONE delimiter for the whole file. Excel exports use ";" in Arabic/European locales,
// "," elsewhere and a tab for "Unicode text". The delimiter is detected from the header line (outside quotes),
// and only that character separates cells, so a comma inside a ";" file (e.g. a decimal "1,5") stays in its cell.
export type CsvDelimiter = ',' | ';' | '\t';

export function detectCsvDelimiter(text: string): CsvDelimiter {
  const src = text.replace(/^\uFEFF/, '');
  const counts: Record<CsvDelimiter, number> = { ',': 0, ';': 0, '\t': 0 };
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"') { if (q && src[i + 1] === '"') i++; else q = !q; continue; }
    if (q) continue;
    if (c === '\n' || c === '\r') break;
    if (c === ',' || c === ';' || c === '\t') counts[c]++;
  }
  // ties and "no delimiter at all" fall back to comma
  return (['\t', ';', ','] as CsvDelimiter[]).reduce((best, d) => (counts[d] > counts[best] ? d : best), ',' as CsvDelimiter);
}

export function splitCsvRowsDelimited(text: string, delimiter: CsvDelimiter = detectCsvDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let q = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') {
        if (src[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === delimiter) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cur); cur = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}
