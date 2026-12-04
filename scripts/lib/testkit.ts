/**
 * Testkit helper for foundation verification scripts
 */

export interface TestResult {
  name: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED';
  detail?: string;
}

const results: TestResult[] = [];
let isBlocked = false;
let blockReason = '';

const isDbRequired = process.env.REQUIRE_DB === '1' || process.env.REQUIRE_DB === 'true' || process.env.CI === 'true';

export async function check(
  name: string,
  condition: boolean | (() => boolean | Promise<boolean>),
  detail?: string
): Promise<boolean> {
  let passed = false;
  try {
    if (typeof condition === 'function') {
      passed = await condition();
    } else {
      passed = Boolean(condition);
    }
  } catch (err) {
    passed = false;
    detail = detail || (err instanceof Error ? err.message : String(err));
  }

  if (passed) {
    results.push({ name, status: 'PASS', detail });
    console.log(`[PASS] ${name}${detail ? ` - ${detail}` : ''}`);
    return true;
  } else {
    results.push({ name, status: 'FAIL', detail });
    console.error(`[FAIL] ${name}${detail ? ` - ${detail}` : ''}`);
    return false;
  }
}

export function blocked(reason: string): void {
  isBlocked = true;
  blockReason = reason;
  const status = isDbRequired ? 'FAIL' : 'BLOCKED';
  const label = isDbRequired ? '[FAIL - BLOCKED]' : '[BLOCKED]';
  results.push({ name: reason, status: isDbRequired ? 'FAIL' : 'BLOCKED', detail: reason });
  console.log(`${label} ${reason}${isDbRequired ? ' (Failing because REQUIRE_DB=1 or CI=true)' : ''}`);
}

export function summary(): { passed: number; failed: number; blocked: number; exitCode: number } {
  let passedCount = 0;
  let failedCount = 0;
  let blockedCount = 0;

  for (const r of results) {
    if (r.status === 'PASS') passedCount++;
    else if (r.status === 'FAIL') failedCount++;
    else if (r.status === 'BLOCKED') blockedCount++;
  }

  if (isBlocked && results.length === 0) {
    if (isDbRequired) failedCount++;
    else blockedCount++;
  }

  console.log(`\nSummary -> Passed: ${passedCount} | Failed: ${failedCount} | Blocked: ${blockedCount}`);

  let exitCode = 0;
  if (failedCount > 0) {
    exitCode = 1;
  } else if (blockedCount > 0) {
    exitCode = isDbRequired ? 1 : 2;
  }

  return { passed: passedCount, failed: failedCount, blocked: blockedCount, exitCode };
}

/**
 * Cookie Jar fetch client for E2E HTTP integration tests
 */
export class CookieJarFetch {
  private cookies: Map<string, string> = new Map();

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers || {});

    // Attach existing cookies
    if (this.cookies.size > 0) {
      const cookieStr = Array.from(this.cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
      headers.set('Cookie', cookieStr);
    }

    const res = await fetch(url, { ...init, headers });

    // Store new cookies from set-cookie headers
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    if (setCookies.length === 0 && res.headers.get('set-cookie')) {
      const raw = res.headers.get('set-cookie')!;
      setCookies.push(...raw.split(/,(?=\s*[^;=]+=[^;]+)/));
    }

    for (const sc of setCookies) {
      const parts = sc.split(';')[0].trim();
      const eqIdx = parts.indexOf('=');
      if (eqIdx > 0) {
        const name = parts.substring(0, eqIdx).trim();
        const val = parts.substring(eqIdx + 1).trim();
        if (val) {
          this.cookies.set(name, val);
        } else {
          this.cookies.delete(name);
        }
      }
    }

    return res;
  }

  getCookie(name: string): string | undefined {
    return this.cookies.get(name);
  }

  setCookie(name: string, value: string): void {
    this.cookies.set(name, value);
  }

  clear(): void {
    this.cookies.clear();
  }
}

/**
 * Helper to log in a user and rotate/store the new session & CSRF token
 */
export async function loginAs(
  jar: CookieJarFetch,
  baseUrl: string,
  username: string,
  password: string
): Promise<{ csrfToken: string; user: any; jar: CookieJarFetch }> {
  const csrfRes = await jar.fetch(`${baseUrl}/api/auth/csrf`);
  const csrfData = await csrfRes.json();
  const preLoginToken = csrfData.csrfToken;

  if (!preLoginToken) {
    throw new Error(`loginAs failed for '${username}': pre-login CSRF token missing in /api/auth/csrf response`);
  }

  const loginRes = await jar.fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-csrf-token': preLoginToken,
    },
    body: JSON.stringify({ username, password }),
  });

  if (!loginRes.ok) {
    const errData = await loginRes.json().catch(() => ({}));
    throw new Error(`loginAs failed for '${username}': HTTP ${loginRes.status} ${JSON.stringify(errData)}`);
  }

  const loginData = await loginRes.json();
  const postLoginToken = loginData.csrfToken;
  const csrfCookie = jar.getCookie('an_csrf');

  if (!postLoginToken || !csrfCookie) {
    throw new Error(`loginAs failed for '${username}': post-login response missing token or an_csrf cookie (token: ${postLoginToken}, cookie: ${csrfCookie})`);
  }

  if (csrfCookie !== postLoginToken) {
    throw new Error(`loginAs failed for '${username}': an_csrf cookie does not match rotated CSRF token in login response`);
  }

  return { csrfToken: postLoginToken, user: loginData.user, jar };
}

/**
 * Test-only helper: clears loopback IP and optional test rate-limit keys in login_rate_events
 * strictly when DATABASE_URL targets a loopback PostgreSQL host.
 * Production rate limiting remains completely untouched.
 */
export async function resetLoopbackRateLimits(
  executor: { query: (sql: string, params?: any[]) => Promise<any> },
  extraKeys: string[] = []
): Promise<void> {
  const dbUrl = process.env.DATABASE_URL || '';
  if (!dbUrl.trim()) return;
  try {
    const parsed = new URL(dbUrl);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
      return;
    }
  } catch {
    return;
  }

  const keys = Array.from(
    new Set([
      'ip:127.0.0.1',
      'ip:::ffff:127.0.0.1',
      'ip:::1',
      'ip:localhost',
      'ip:unknown',
      ...extraKeys.filter(Boolean),
    ])
  );

  await executor.query('DELETE FROM login_rate_events WHERE rate_key = ANY($1::text[])', [keys]);
}



/**
 * 135 limits company_memberships writes to app.current_tenant_id. A test script that calls the
 * membership store directly is outside any tenant transaction, so the policy refuses the insert.
 * This helper opens a tenant transaction for the company the row belongs to - and reuses the
 * transaction already open when the script is already inside one. It never widens a policy: the
 * tenant it sets is the company of the row being written.
 */
export async function addTestMembership(
  store: { addMember: (userId: string, companyId: string, role: any, isActive?: boolean, roleIdOrExecutor?: any, customExecutor?: any) => Promise<any> },
  userId: string,
  companyId: string,
  role: any,
  isActive: boolean = true
): Promise<any> {
  const { tenantContextStorage } = await import('../../src/server/db/tenantContext.js');
  const { withTenantTransaction } = await import('../../src/server/db/transactionManager.js');
  const current = tenantContextStorage.getCurrentExecutor();
  if (current) return store.addMember(userId, companyId, role, isActive, null, current);
  return withTenantTransaction(companyId, (tx) => store.addMember(userId, companyId, role, isActive, null, tx));
}

/**
 * Same as addTestMembership, for an UPDATE of is_active on an existing membership. 135 limits
 * company_memberships updates to app.current_tenant_id; outside a tenant transaction the UPDATE
 * matches 0 rows without an error. This throws when no row changed, so a silent miss cannot pass.
 */
export async function setTestMembershipStatus(
  store: { setStatusById: (membershipId: string, companyId: string, isActive: boolean, userId?: string, customExecutor?: any) => Promise<boolean> },
  membershipId: string,
  companyId: string,
  isActive: boolean,
  userId?: string
): Promise<void> {
  const { tenantContextStorage } = await import('../../src/server/db/tenantContext.js');
  const { withTenantTransaction } = await import('../../src/server/db/transactionManager.js');
  const current = tenantContextStorage.getCurrentExecutor();
  const changed = current
    ? await store.setStatusById(membershipId, companyId, isActive, userId, current)
    : await withTenantTransaction(companyId, (tx) => store.setStatusById(membershipId, companyId, isActive, userId, tx));
  if (!changed) throw new Error(`setTestMembershipStatus: no row updated for membership ${membershipId}`);
}

/**
 * Same as setTestMembershipStatus, for callers that identify the membership by (user, company) -
 * MembershipRepository.setMembershipStatus. Runs inside a tenant transaction for that company, and
 * throws when no row changed, so a silent 0-row UPDATE under 135 cannot pass as a deactivation.
 */
export async function setTestMembershipStatusByUser(
  repo: { setMembershipStatus: (userId: string, companyId: string, isActive: boolean, customExecutor?: any) => Promise<boolean> },
  userId: string,
  companyId: string,
  isActive: boolean
): Promise<void> {
  const { tenantContextStorage } = await import('../../src/server/db/tenantContext.js');
  const { withTenantTransaction } = await import('../../src/server/db/transactionManager.js');
  const current = tenantContextStorage.getCurrentExecutor();
  const changed = current
    ? await repo.setMembershipStatus(userId, companyId, isActive, current)
    : await withTenantTransaction(companyId, (tx) => repo.setMembershipStatus(userId, companyId, isActive, tx));
  if (!changed) throw new Error(`setTestMembershipStatusByUser: no row updated for user ${userId} in company ${companyId}`);
}
