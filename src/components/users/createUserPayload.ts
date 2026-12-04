// Item 7 (UI side): pure resolver for the create-user modal submit.
// Rules pinned by src/components/users/__tests__/createUserPayload.test.ts:
// - A company role (legacy company roles or a dynamic role) requires a selected company (F-06).
// - A dynamic role that is not in the selected company's role list (stale after a company
//   switch) is rejected instead of being sent to the server to fail there.
// - A platform_admin account carries no companyId/roleId.

export interface CreateUserDynamicRole {
  id: string;
  code?: string;
}

export type CreateUserPayloadResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; error: string };

export function resolveCreateUserPayload(input: {
  username: string;
  password: string;
  roleSelection: string;
  selectedCompanyId: string;
  dynamicRoles: CreateUserDynamicRole[];
}): CreateUserPayloadResult {
  let resolvedRole: 'platform_admin' | 'company_admin' | 'company_user' = 'company_user';
  let resolvedRoleId: string | null = null;

  if (input.roleSelection === 'legacy:platform_admin') {
    resolvedRole = 'platform_admin';
  } else if (input.roleSelection === 'legacy:company_admin') {
    resolvedRole = 'company_admin';
  } else if (input.roleSelection.startsWith('dyn:')) {
    const id = input.roleSelection.slice(4);
    const found = input.dynamicRoles.find((r) => r.id === id);
    if (!found) {
      return { ok: false, error: 'الدور المحدد لا يتبع الشركة المختارة - أعد اختيار الدور' };
    }
    resolvedRole = found.code === 'company_admin' ? 'company_admin' : 'company_user';
    resolvedRoleId = id;
  }

  if (resolvedRole !== 'platform_admin' && !input.selectedCompanyId) {
    return { ok: false, error: 'اختر الشركة أولًا قبل إنشاء المستخدم' };
  }

  const body: Record<string, unknown> = {
    username: input.username,
    password: input.password,
    role: resolvedRole,
  };
  if (resolvedRole !== 'platform_admin') {
    body.companyId = input.selectedCompanyId;
    body.roleId = resolvedRoleId;
  }
  return { ok: true, body };
}
