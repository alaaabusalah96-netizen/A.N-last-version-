/**
 * A failure worth retrying and reporting: a 5xx, a timeout/throttle status, or a non-JSON error page (for
 * example the hosting layer's HTML 403). A JSON 401/403/404 is the app answering (no session, no permission
 * for that list), so it stays quiet exactly as before.
 */
export function isTransientFailure(res: Response): boolean {
  if (res.ok) return false;
  if (res.status >= 500 || res.status === 408 || res.status === 429) return true;
  const type = String(res.headers?.get?.('content-type') ?? '');
  return !type.includes('json');
}

/**
 * Loads one purchasing list with a single retry of a transient failure (see isTransientFailure) or a dropped
 * connection. An abort is rethrown at once so a company switch never waits on the old company's request.
 */
export async function fetchOkWithOneRetry(doFetch: () => Promise<Response>): Promise<Response> {
  const attempt = async (): Promise<Response | Error> => {
    try {
      return await doFetch();
    } catch (err: any) {
      if (err?.name === 'AbortError') throw err;
      return err instanceof Error ? err : new Error(String(err));
    }
  };
  const first = await attempt();
  if (!(first instanceof Error) && !isTransientFailure(first)) return first;
  const second = await attempt();
  if (second instanceof Error) {
    if (!(first instanceof Error)) return first;
    throw second;
  }
  return second;
}

/** How many of the list requests ended in a transient failure after the retry. */
export function countFailedLoads(results: Array<Response | undefined>): number {
  return results.filter((r) => r && isTransientFailure(r)).length;
}

export function failedLoadMessage(failed: number, total: number): string {
  return `تعذّر تحميل جزء من بيانات المشتريات (${failed} من ${total}). القوائم المعروضة قد تكون ناقصة، اضغط تحديث للمحاولة مرة أخرى.`;
}
