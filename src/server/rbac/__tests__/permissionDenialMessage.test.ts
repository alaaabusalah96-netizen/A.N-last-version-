import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { requirePermission } from '../requirePermission.js';
import { PERMISSIONS } from '../permissions.js';

vi.mock('../../audit/securityAudit.js', () => ({
  recordSecurityDenial: vi.fn(async () => {}),
  SECURITY_EVENT: { permissionDenied: 'permission_denied', sessionInvalid: 'session_invalid' },
}));

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '__tests__') walk(p, out); }
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

describe('403 permission denial does not name the internal permission code', () => {
  it('requirePermission answers 403 without the permission code in the message', async () => {
    const rbac: any = { hasPermission: vi.fn(async () => false) };
    const mw = requirePermission(PERMISSIONS.USER_WRITE, rbac);
    const req: any = { user: { id: 'u1', role: 'user' }, params: {}, headers: {}, method: 'POST', path: '/x', baseUrl: '' };
    const res: any = { statusCode: 0, body: null, status(c: number) { this.statusCode = c; return this; }, json(b: any) { this.body = b; return this; } };
    (mw as any)(req, res, () => {});
    for (let i = 0; i < 20 && !res.statusCode; i++) await new Promise((r) => setTimeout(r, 5));
    expect(res.statusCode).toBe(403);
    expect(JSON.stringify(res.body)).not.toContain(String(PERMISSIONS.USER_WRITE));
    expect(res.body.message).not.toMatch(/permission/i);
  });

  it('no server source interpolates a permission code into a forbidden message', () => {
    const root = path.resolve('src/server');
    const offenders: string[] = [];
    for (const f of walk(root)) {
      const lines = fs.readFileSync(f, 'utf8').split('\n');
      lines.forEach((l, i) => {
        if (/Missing required permission/.test(l) || (/ForbiddenError\(`/.test(l) && /\$\{[^}]*permission[^}]*\}/i.test(l))) {
          offenders.push(`${path.relative(process.cwd(), f)}:${i + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
