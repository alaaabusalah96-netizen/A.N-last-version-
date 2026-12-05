import { User } from '../auth/userStore.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { DbExecutor } from '../db/types.js';
import { CompanyMembership, defaultMembershipStore, MembershipStore } from '../org/membershipStore.js';
import { PermissionCode } from './permissions.js';
import { defaultRoleRepository, RoleRepository } from './roleRepository.js';
import { ROLE_PERMISSIONS, RoleName } from './roles.js';
import { RbacUnavailableError } from '../http/errors.js';
import { tenantContextStorage } from '../db/tenantContext.js';

export type TenantRunner = <T>(companyId: string, fn: (ex: DbExecutor) => Promise<T>) => Promise<T>;

interface CachedPermissionSet {
  permissions: PermissionCode[];
  expiresAt: number;
}

export class RbacService {
  private cache = new Map<string, CachedPermissionSet>();
  private readonly ttlMs = 30_000;

  constructor(
    private membershipStore: MembershipStore = defaultMembershipStore,
    private roleRepo: RoleRepository = defaultRoleRepository,
    private runWithTenant: TenantRunner = withTenantTransaction
  ) {}

  invalidate(companyId?: string, userId?: string): void {
    if (!companyId) {
      this.cache.clear();
      return;
    }
    if (userId) {
      // a user may hold several cached entries (one per role id they were given): drop them all
      const userPrefix = `${companyId}:${userId}:`;
      for (const key of this.cache.keys()) {
        if (key.startsWith(userPrefix)) this.cache.delete(key);
      }
      return;
    }
    const prefix = `${companyId}:`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
      }
    }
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
      if (!rolePerms) {
        return false;
      }
      return rolePerms.includes(permission);
    }

    // No companyId provided: check if any of the user's active memberships grants the permission
    const memberships = await this.membershipStore.listByUser(user.id);
    for (const membership of memberships) {
      if (membership.isActive === false) continue;
      const rolePerms = await this.resolveMembershipPermissions(user.id, membership);
      if (rolePerms.includes(permission)) {
        return true;
      }
    }

    return false;
  }
}

export const defaultRbacService = new RbacService();
