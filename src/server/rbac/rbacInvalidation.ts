// A leaf module (no imports of its own) so a membership write can drop the RBAC cache without importing the RBAC
// service, which itself imports the membership store. The service registers its invalidator here at load time; any
// write path that changes a membership notifies. Without this, a permission check made right after a membership
// change could answer from a cached entry for up to the cache TTL: a deactivated member kept a permission, or a
// freshly granted member was refused.
export type RbacInvalidator = (companyId?: string, userId?: string) => void;

const listeners = new Set<RbacInvalidator>();

export function onRbacInvalidate(listener: RbacInvalidator): void {
  listeners.add(listener);
}

export function notifyRbacInvalidate(companyId?: string, userId?: string): void {
  for (const listener of listeners) {
    try {
      listener(companyId, userId);
    } catch (err) {
      // an invalidator must never break the write that triggered it
      console.error('[rbacInvalidation] listener failed:', err);
    }
  }
}
