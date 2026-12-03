/**
 * One Arabic message for every failed API call the screens show.
 *
 * The server now answers a refusal with `{ code, message, error }` (one shape) and puts the request id in
 * the `x-request-id` header. A screen must never print the transport text ("Internal Server Error") or a
 * bare English validation string to an Arabic user, and a 500 must say plainly that the action did NOT
 * happen, so nobody retries blindly thinking it may have gone through.
 */

const ARABIC = /[\u0600-\u06FF]/;

export interface ApiErrorOptions {
  /** Arabic name of what the user was doing, e.g. 'إنشاء الشركة'. */
  action: string;
  /** `x-request-id` from the response, so a support ticket can be traced to the server log. */
  requestId?: string | null;
}

export function apiErrorMessage(status: number, body: unknown, opts: ApiErrorOptions): string {
  const b = (body || {}) as Record<string, unknown>;
  const raw = String(b.message ?? b.error ?? '').trim();
  // The server's own Arabic reason is the most precise thing we have: pass it through untouched.
  if (raw && ARABIC.test(raw)) return raw;

  const code = String(b.code ?? '');
  const rid = opts.requestId ? ` رقم الطلب: ${opts.requestId}.` : '';
  const tail = opts.requestId ? ' لو تكرر، ابعت رقم الطلب ده للدعم.' : '';

  if (status >= 500 || code === 'INTERNAL') {
    return `خطأ غير متوقع على السيرفر، لم يتم ${opts.action}.${rid}${tail}`;
  }
  if (status === 409 || code === 'CONFLICT') return `تعذر ${opts.action}: البيانات متعارضة مع بيانات موجودة.${rid}`;
  if (status === 403 || code === 'FORBIDDEN' || code === 'SEPARATION_OF_DUTIES') return `تعذر ${opts.action}: مفيش صلاحية كافية.${rid}`;
  if (status === 404 || code === 'NOT_FOUND') return `تعذر ${opts.action}: العنصر المطلوب مش موجود.${rid}`;
  if (status === 400 || status === 422 || code === 'VALIDATION') return `تعذر ${opts.action}: البيانات غير مكتملة أو غير صحيحة.${rid}`;
  return `تعذر ${opts.action}.${rid}`;
}
