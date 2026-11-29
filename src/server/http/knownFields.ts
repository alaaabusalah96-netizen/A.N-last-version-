import { ValidationError } from './errors.js';

/** A field the API does not use is refused with a clear Arabic message, never ignored silently (amounts, tax and totals are calculated by the system). */
export function assertOnlyKnownFields(body: Record<string, unknown>, allowed: string[], what: string): void {
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length > 0) {
    throw new ValidationError(`${what}: الحقول التالية غير مقبولة (المبالغ والضريبة والإجماليات تُحسب تلقائياً من الكمية والسعر ونسبة الضريبة): ${extra.join('، ')}`);
  }
}
