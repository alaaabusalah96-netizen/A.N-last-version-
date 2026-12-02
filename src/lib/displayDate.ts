const pad = (n: number) => String(n).padStart(2, '0');

function toDate(v: Date | string | number | null | undefined): Date | null {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Local calendar date as YYYY-MM-DD (same format the document tables already use). Latin digits. */
export function formatDate(v: Date | string | number | null | undefined): string {
  const d = toDate(v);
  return d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : '-';
}

/** Local date and time as YYYY-MM-DD HH:mm (24h). Latin digits. */
export function formatDateTime(v: Date | string | number | null | undefined): string {
  const d = toDate(v);
  return d ? `${formatDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}` : '-';
}
