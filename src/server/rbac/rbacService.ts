import { User } from '../auth/userStore.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { DbExecutor } from '../db/types.js';
import { CompanyMembership, defaultMembershipStore, MembershipStore } from '../org/membershipStore.js';
import { PermissionCode } from './permissions.js';
import { defaultRoleRepository, RoleRepository } from './roleRepository.js';
import { ROLE_PERMISSIONS, RoleName } from './roles.js';
import { RbacUnavailableError } from '../http/errors.js';
import { tenantContextStorage } from '../db/tenantContext.js';
import { onRbacInvalidate } from './rbacInvalidation.js';

export type TenantRunner = <T>(companyId: string, fn: (ex: DbExecutor) => Promise<T>) => Promise<T>;

interface CachedPermissionSet {
  permissions: PermissionCode[];
  expiresAt: number;
}

// Membership + permissions for one (company, user) pair, cached as a whole so a repeat request answers without
// opening a transaction at all. `permissions: null` is a cached negative: no active membership in that company.
interface CachedCompanyAccess {
  permissions: PermissionCode[] | null;
  expiresAt: number;
}

export interface EffectiveAccess {
  permissions: PermissionCode[];
  memberships: { companyId: string; role: RoleName; roleId: string | null; isActive: boolean }[];
  degraded: boolean;
}

function cloneAccess(value: EffectiveAccess): EffectiveAccess {
  return {
    permissions: [...value.permissions],
    memberships: value.memberships.map((m) => ({ ...m })),
    degraded: value.degraded,
  };
}

// One tenant transaction per company, but never all of them at once: the instance pool is small on purpose
// (DB_POOL_MAX=10), and a user in five companies would otherwise hold five connections from a single request.
const MAX_PARALLEL_COMPANY_READS = 3;

// A user who has no active membership yet must not stay refused for a full 30s on another instance after an
// admin grants one: negative answers live for a few seconds only.
const NEGATIVE_ACCESS_TTL_MS = 10_000;

// Hard ceilings: expired entries are swept, and past the ceiling the oldest entry goes, so a long-lived instance
// cannot grow with the number of (company, user) pairs it has seen.
const COMPANY_ACCESS_MAX_ENTRIES = 500;
const EFFECTIVE_ACCESS_MAX_ENTRIES = 500;

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, async () => {
    for (let index = next++; index < items.length; index = next++) {
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export class RbacService {
  private cache = new Map<string, CachedPermissionSet>();
  private companyAccessCache = new Map<string, CachedCompanyAccess>();
  private effectiveAccessCache = new Map<string, { value: EffectiveAccess; expiresAt: number }>();
  private readonly ttlMs = 30_000;

  constructor(
    private membershipStore: MembershipStore = defaultMembershipStore,
    private roleRepo: RoleRepository = defaultRoleRepository,
    private runWithTenant: TenantRunner = withTenantTransaction
  ) {}

  // Map keeps insertion order, so re-setting a key on read marks it recently used and the entry that falls off the
  // ceiling is the least recently used one. Expired entries are swept first, so the ceiling only bites when the
  // working set is genuinely large.
  private rememberCompanyAccess(key: string, permissions: PermissionCode[] | null): void {
    const now = Date.now();
    this.companyAccessCache.delete(key);
    this.companyAccessCache.set(key, {
      permissions: permissions ? [...permissions] : null,
      expiresAt: now + (permissions ? this.ttlMs : NEGATIVE_ACCESS_TTL_MS),
    });
    if (this.companyAccessCache.size <= COMPANY_ACCESS_MAX_ENTRIES) return;
    for (const [k, entry] of this.companyAccessCache) {
      if (entry.expiresAt <= now) this.companyAccessCache.delete(k);
    }
    while (this.companyAccessCache.size > COMPANY_ACCESS_MAX_ENTRIES) {
      const oldest = this.companyAccessCache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.companyAccessCache.delete(oldest);
    }
  }

  private rememberEffectiveAccess(userId: string, value: EffectiveAccess): void {
    const now = Date.now();
    // An empty answer means the user holds no active membership at all: that is a negative answer, so it gets the
    // short TTL too. Otherwise a user whose first membership was just granted keeps seeing an empty /me for 30s.
    const ttlMs = value.memberships.length === 0 ? NEGATIVE_ACCESS_TTL_MS : this.ttlMs;
    this.effectiveAccessCache.delete(userId);
    this.effectiveAccessCache.set(userId, { value: cloneAccess(value), expiresAt: now + ttlMs });
    if (this.effectiveAccessCache.size <= EFFECTIVE_ACCESS_MAX_ENTRIES) return;
    for (const [k, entry] of this.effectiveAccessCache) {
      if (entry.expiresAt <= now) this.effectiveAccessCache.delete(k);
    }
    while (this.effectiveAccessCache.size > EFFECTIVE_ACCESS_MAX_ENTRIES) {
      const oldest = this.effectiveAccessCache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.effectiveAccessCache.delete(oldest);
    }
  }

  invalidate(companyId?: string, userId?: string): void {
    if (!companyId) {
      this.cache.clear();
      this.companyAccessCache.clear();
      this.effectiveAccessCache.clear();
      return;
    }
    if (userId) {
      // a user may hold several cached entries (one per role id they were given): drop them all
      const userPrefix = `${companyId}:${userId}:`;
      for (const key of this.cache.keys()) {
        if (key.startsWith(userPrefix)) this.cache.delete(key);
      }
      // the membership itself may have changed (role, deactivation), so the whole-company answer goes too
      this.companyAccessCache.delete(`${companyId}:${userId}`);
      this.effectiveAccessCache.delete(userId);
      return;
    }
    const prefix = `${companyId}:`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
      }
    }
    for (const key of this.companyAccessCache.keys()) {
      if (key.startsWith(prefix)) {
        this.companyAccessCache.delete(key);
      }
    }
    // a company-wide change (role permissions edited) can affect any user's aggregated answer
    this.effectiveAccessCache.clear();
  }

  /**
   * Resolves effective permissions for a single company membership:
   * - If `membership.roleId` is NULL: documented legacy compatibility path -> static ROLE_PERMISSIONS[membership.role].
   * - If `membership.roleId` is present: STRICT FAIL-CLOSED dynamic contract:
   *   - Returns permissions of active DB role in the same company.
   *   - Returns [] if role is missing or inactive (never falls back to ROLE_PERMISSIONS).
   *   - THROWS RbacUnavailableError (503) if the lookup itself fails. A pool timeout or connection reset is an
   *     infrastructure fault, not a verdict about the user: turning it into [] makes the route answer 403
   *     "not allowed in this company" to a user who is allowed, and records a false permission-denied
   *     security event, while no 5xx ever reaches monitoring.
   */
  async resolveMembershipPermissions(
    userId: string,
    membership: CompanyMembership,
    // When the caller already holds a tenant-scoped executor, the permission read must reuse it: opening a
    // second transaction would take a second pool connection for the same request.
    ex?: DbExecutor,
    // Cache only what came from a transaction we opened ourselves. When the executor belongs to a transaction
    // the caller already had open, the rows it reads are NOT committed yet: caching them for 30s would keep
    // permissions that a later rollback removes. (See the ambient-context branch in hasPermission.)
    cacheable: boolean = true
  ): Promise<PermissionCode[]> {
    // Documented backward-compatible path ONLY when membership.role_id is NULL
    if (!membership.roleId) {
      return ROLE_PERMISSIONS[membership.role as RoleName] || [];
    }

    // the role id is part of the key: a user moved to another role (here or on another instance) never reads the old role's permissions
    const cacheKey = `${membership.companyId}:${userId}:${membership.roleId}`;
    const cached = cacheable ? this.cache.get(cacheKey) : undefined;
    if (cached && cached.expiresAt > Date.now()) {
      // a copy: a caller that sorts or splices the returned array must never reorder the cached set
      return [...cached.permissions];
    }

    const readPermissions = async (tx: DbExecutor): Promise<PermissionCode[]> => {
      const role = await this.roleRepo.findById(membership.companyId, membership.roleId!, tx);
      if (!role || role.isActive === false) {
        return [];
      }
      // findById already returns the permission set (array_agg in the same statement). A second round trip for
      // listPermissions costs ~140ms per cache miss for rows we are already holding; the fallback keeps any
      // repository implementation that omits the column working exactly as before.
      if (Array.isArray(role.permissions)) {
        return [...(role.permissions as PermissionCode[])];
      }
      return await this.roleRepo.listPermissions(membership.roleId!, tx);
    };

    try {
      const perms = ex
        ? await readPermissions(ex)
        : await this.runWithTenant(membership.companyId, readPermissions);

      if (cacheable) {
        this.cache.set(cacheKey, {
          permissions: [...perms],
          expiresAt: Date.now() + this.ttlMs,
        });
      }
      return [...perms];
    } catch (err) {
      // STRICT FAIL-CLOSED still holds: never fall back to the static map and never cache the failure.
      // But the caller is told the truth: the permission store is unavailable (503), not that the user lacks the right.
      console.error('[rbacService] Permission lookup failed (infrastructure); answering 503 instead of a false 403:', err);
      throw new RbacUnavailableError(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Evaluates if a user has a specific permission.
   *
   * Note on Platform Admin:
   * - A platform_admin possesses all platform permissions across all companies by design.
   *
   * Non-Platform Users:
   * - If companyId IS provided: user must hold an active (isActive !== false) membership
   *   in that company, and their role (dynamic role_id -> role_permissions if assigned,
   *   otherwise static ROLE_PERMISSIONS fallback) must grant the permission.
   * - If companyId is NOT provided: user is granted access if ANY active membership
   *   grants the permission.
   */
  async hasPermission(
    user: Omit<User, 'passwordHash'>,
    permission: PermissionCode,
    companyId?: string
  ): Promise<boolean> {
    if (!user) return false;

    // Platform admins always retain full static permissions regardless of DB state
    if (user.role === 'platform_admin') {
      const allowed = ROLE_PERMISSIONS.platform_admin;
      return allowed.includes(permission);
    }

    // Explicit companyId provided
    if (companyId) {
      // ONE tenant transaction per check: the membership read and the permission read share one connection.
      // Two transactions took two pool connections for a single request, which is what put the pool under
      // pressure in the first place; and reading membership on a different executor than the permissions
      // cannot observe rows created inside the caller's transaction (the R3/R4/R8 class of false denials).
      // A failure of either read is an infrastructure fault, not a denial: it surfaces as 503, never as false.
      // Inside a transaction the caller already has open for this company, runWithTenant reuses it instead of
      // opening a new one, so the rows read here may be uncommitted. Answer from them (the caller must see its
      // own uncommitted membership change) but never cache them: a rollback afterwards would leave the cache
      // holding permissions that no longer exist.
      const ambient = tenantContextStorage.getCurrent();
      const insideCallerTransaction = Boolean(ambient && ambient.executor && ambient.companyId === companyId);
      // The cache is keyed by the company the platform resolved for this request. When a tenant context is already
      // established it must name the same company; a disagreement means the value did not come from the trusted
      // context, so this request is answered from the database and never reads or writes the cache.
      const contextCompanyId = ambient?.companyId;
      const cacheEligible = !insideCallerTransaction && (!contextCompanyId || contextCompanyId === companyId);
      const accessKey = `${companyId}:${user.id}`;
      // Repeat request for the same company: membership and permissions both come from the entry, so the check
      // costs zero database round trips. Never used inside a caller's own open transaction, whose rows may still
      // be uncommitted (or rolled back afterwards).
      if (cacheEligible) {
        const cachedAccess = this.companyAccessCache.get(accessKey);
        if (cachedAccess && cachedAccess.expiresAt > Date.now()) {
          // touch: keep the entry that is actually in use away from the eviction ceiling
          this.companyAccessCache.delete(accessKey);
          this.companyAccessCache.set(accessKey, cachedAccess);
          return cachedAccess.permissions ? cachedAccess.permissions.includes(permission) : false;
        }
      }
      let rolePerms: PermissionCode[] | null;
      try {
        rolePerms = await this.runWithTenant(companyId, async (tx) => {
          const membership = await this.membershipStore.getMembership(user.id, companyId, tx);
          if (!membership || membership.isActive === false) {
            return null;
          }
          return await this.resolveMembershipPermissions(user.id, membership, tx, !insideCallerTransaction);
        });
      } catch (err) {
        if (err instanceof RbacUnavailableError) throw err;
        console.error('[rbacService] Membership/permission read failed (infrastructure); answering 503:', err);
        throw new RbacUnavailableError(err instanceof Error ? err.message : String(err));
      }
      // A failed read threw above and is never cached: an infrastructure fault must not be remembered as a denial.
      if (cacheEligible) {
        this.rememberCompanyAccess(accessKey, rolePerms ? [...rolePerms] : null);
      }
      if (!rolePerms) {
        return false;
      }
      return rolePerms.includes(permission);
    }

    // No companyId provided: check if any of the user's active memberships grants the permission.
    // This path never reads the (company, user) cache: without a resolved company there is no key that could be
    // trusted, so every company's permissions come from the database.
    const memberships = await this.membershipStore.listByUser(user.id);
    const active = memberships.filter((m) => m.isActive !== false);
    const permissionSets = await mapWithConcurrency(active, MAX_PARALLEL_COMPANY_READS, (membership) =>
      this.resolveMembershipPermissions(user.id, membership)
    );
    return permissionSets.some((perms) => perms.includes(permission));
  }

  /**
   * Everything a signed-in user may do, for GET /api/auth/me.
   * One membership read, then one tenant transaction per active company in flight at the same time (the previous
   * shape awaited every company in turn, which is what made /me scale with the number of companies), then the
   * assembled answer is cached for 30s per user so a repeated /me costs no database round trips.
   */
  async resolveEffectiveAccessForUser(user: Omit<User, 'passwordHash'>): Promise<EffectiveAccess> {
    if (!user) {
      return { permissions: [], memberships: [], degraded: false };
    }
    if (user.role === 'platform_admin') {
      return { permissions: [...ROLE_PERMISSIONS.platform_admin], memberships: [], degraded: false };
    }

    const cached = this.effectiveAccessCache.get(user.id);
    if (cached && cached.expiresAt > Date.now()) {
      this.effectiveAccessCache.delete(user.id);
      this.effectiveAccessCache.set(user.id, cached);
      return cloneAccess(cached.value);
    }

    const raw = await this.membershipStore.listByUser(user.id);
    const active = raw.filter((m) => m.isActive !== false);
    // at most MAX_PARALLEL_COMPANY_READS tenant transactions in flight, so one /me can never take more than three
    // connections out of the instance pool no matter how many companies the user belongs to
    const perCompany = await mapWithConcurrency(active, MAX_PARALLEL_COMPANY_READS, (membership) =>
      this.resolveMembershipPermissions(user.id, membership)
    );

    const permissions = new Set<PermissionCode>();
    for (const perms of perCompany) {
      for (const p of perms) permissions.add(p);
    }

    const value: EffectiveAccess = {
      permissions: [...permissions],
      memberships: active.map((m) => ({
        companyId: m.companyId,
        role: m.role as RoleName,
        roleId: m.roleId ?? null,
        isActive: true,
      })),
      degraded: false,
    };

    this.rememberEffectiveAccess(user.id, value);
    return value;
  }
}

export const defaultRbacService = new RbacService();

// Every membership write in this process drops the cached access for that (company, user), so a permission check
// made immediately after the write sees it instead of a cached answer.
onRbacInvalidate((companyId, userId) => defaultRbacService.invalidate(companyId, userId));
