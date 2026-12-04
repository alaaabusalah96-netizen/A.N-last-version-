/**
 * AN-GROUP-READ-SCOPE-PG-1 (finding F-01): real PostgreSQL proof, as the non-superuser app role, that the company group tables
 * are readable only for the verified actor / the company's own group, that the group service and group transfer partner lookup
 * still work, and that FORCE RLS is on. Fixture rows are removed at the end.
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { closeAllExecutors, getDefaultExecutor } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { defaultCompanyGroupService as svc } from '../src/server/org/companyGroupService.js';
import { defaultGroupTransferService } from '../src/server/inventory/groupTransferService.js';

const uuid = (): string => globalThis.crypto.randomUUID();

async function main() {
  const adminUrl = process.env.MIGRATION_DATABASE_URL || '';
  if (!adminUrl || !process.env.DATABASE_URL) { blocked('AN-GROUP-READ-SCOPE-PG-1 needs MIGRATION_DATABASE_URL and DATABASE_URL'); process.exit(summary().exitCode); }
  const admin = new pg.Client(buildPgConfig(adminUrl, process.env));
  await admin.connect();
  const tag = Date.now().toString(36);
  const C1 = uuid(); const C2 = uuid(); const C3 = uuid(); const G1 = uuid(); const G2 = uuid();
  const PA = uuid(); const U1 = uuid(); const U2 = uuid();
  for (const [id, n] of [[C1, 'C1'], [C2, 'C2'], [C3, 'C3']]) await admin.query(`INSERT INTO companies (id, code, name_ar, name_en) VALUES ($1, $2, $2, $2)`, [id, `TEST-GRS-${n}-${tag}`]);
  await admin.query(`INSERT INTO platform_users (id, username, password_hash, role) VALUES ($1, $4, 'x', 'platform_admin'), ($2, $5, 'x', 'user'), ($3, $6, 'x', 'user')`,
    [PA, U1, U2, `grs-pa-${tag}`, `grs-u1-${tag}`, `grs-u2-${tag}`]);
  for (const [id, n] of [[G1, 'G1'], [G2, 'G2']]) await admin.query(`INSERT INTO company_groups (id, code, name_ar, created_by) VALUES ($1, $2, $2, $3)`, [id, `TESTGRS${n}${tag}`, PA]);
  await admin.query(`INSERT INTO company_group_members (group_id, company_id) VALUES ($1,$2),($1,$3),($4,$5)`, [G1, C1, C2, G2, C3]);
  await admin.query(`INSERT INTO company_group_users (group_id, user_id, role) VALUES ($1,$2,'group_viewer'),($3,$4,'group_admin')`, [G1, U1, G2, U2]);

  const ex = await getDefaultExecutor();
  if (!ex) throw new Error('no app executor');
  const read = async (guc: Record<string, string>, table: string, col: string): Promise<string[]> => await ex.withTransaction(async (tx) => {
    for (const [k, v] of Object.entries(guc)) await tx.query(`SELECT set_config($1, $2, true)`, [k, v]);
    const r = await tx.query<any>(`SELECT ${col} AS v FROM ${table} WHERE ${col} IN ('${G1}','${G2}') OR ${table === 'company_groups' ? 'false' : 'group_id IN (\'' + G1 + '\',\'' + G2 + '\')'}`);
    return r.rows.map((x: any) => x.v as string).sort();
  });
  const grp = (t: string) => (t === 'company_groups' ? 'id' : 'group_id');
  const vis = async (guc: Record<string, string>) => ({
    groups: await read(guc, 'company_groups', 'id'),
    members: await read(guc, 'company_group_members', 'group_id'),
    users: await read(guc, 'company_group_users', 'group_id'),
  });
  void grp;
  const only = (a: string[], g: string) => a.length > 0 && a.every((x) => x === g);

  const none = await vis({});
  await check('GRS-1 no tenant, no actor: no group row is readable', none.groups.length === 0 && none.members.length === 0 && none.users.length === 0, JSON.stringify(none));
  const t1 = await vis({ 'app.current_tenant_id': C1 });
  await check('GRS-2 company session sees its own group and partner rows, not other groups, and no group users', only(t1.groups, G1) && t1.members.length === 2 && only(t1.members, G1) && t1.users.length === 0, JSON.stringify(t1));
  const t3 = await vis({ 'app.current_tenant_id': C3 });
  await check('GRS-3 another company session sees only its group', only(t3.groups, G2) && t3.members.length === 1 && only(t3.members, G2), JSON.stringify(t3));
  const a1 = await vis({ 'app.current_actor_user_id': U1 });
  await check('GRS-4 a group user sees only the group they belong to (group, companies, users)', only(a1.groups, G1) && only(a1.members, G1) && only(a1.users, G1), JSON.stringify(a1));
  const fake = await vis({ 'app.current_admin_user_id': U1 });
  await check('GRS-5 an admin flag naming a non-admin user shows nothing', fake.groups.length === 0 && fake.members.length === 0 && fake.users.length === 0, JSON.stringify(fake));
  const adm = await vis({ 'app.current_admin_user_id': PA });
  await check('GRS-6 the verified platform admin sees both groups', adm.groups.length === 2 && new Set(adm.members).size === 2 && new Set(adm.users).size === 2, JSON.stringify(adm));

  const l1 = await svc.listForActor({ id: U1, role: 'user' });
  const l2 = await svc.listForActor({ id: U2, role: 'user' });
  const lp = (await svc.listForActor({ id: PA, role: 'platform_admin' })).filter((g) => [G1, G2].includes(g.id));
  await check('GRS-7 group service list: a group user gets only their group, the admin gets all', l1.length === 1 && l1[0].id === G1 && l2.length === 1 && l2[0].id === G2 && lp.length === 2, JSON.stringify([l1.map((g) => g.id), l2.map((g) => g.id), lp.length]));
  const d = await svc.get({ id: U1, role: 'user' }, G1);
  await check('GRS-8 group service get: a group viewer reads their group with its 2 companies and users', d.companies.length === 2 && d.users.length === 1 && d.myRole === 'group_viewer', JSON.stringify([d.companies.length, d.users.length]));
  let denied = false;
  try { await svc.get({ id: U1, role: 'user' }, G2); } catch (e: any) { denied = e?.statusCode === 404; }
  await check('GRS-9 group service get: another group is not found for a non-member', denied);
  const partners = await defaultGroupTransferService.listPartners(C1);
  await check('GRS-10 group transfer partner lookup under a company session still finds exactly the partner', partners.length === 1 && partners[0].id === C2, JSON.stringify(partners));
  const iso = await withTenantTransaction(C3, async (tx) => (await tx.query<any>(`SELECT company_id FROM company_group_members WHERE company_id = $1`, [C1])).rows.length);
  await check('GRS-11 a company session cannot read another group\'s membership row', iso === 0);
  await svc.addCompany({ id: PA, role: 'platform_admin' }, G1, C3).then(() => check('GRS-12 admin add of a company already in another group is refused with the group message', false), (e: any) => check('GRS-12 admin add of a company already in another group is refused with the group message', /مجموعة أخرى/.test(String(e?.message)), String(e?.message)));

  const f = await admin.query(`SELECT relname, relforcerowsecurity f FROM pg_class WHERE relname IN ('company_groups','company_group_members','company_group_users','accounting_frameworks','accounting_policies')`);
  await check('GRS-13 FORCE RLS is on for all five tables', f.rows.length === 5 && f.rows.every((r: any) => r.f === true), JSON.stringify(f.rows));
  const pol = await admin.query(`SELECT policyname, qual FROM pg_policies WHERE policyname IN ('company_groups_app_select','company_group_members_app_select','company_group_users_app_select')`);
  await check('GRS-14 the three group SELECT policies are no longer USING (true)', pol.rows.length === 3 && pol.rows.every((r: any) => r.qual !== 'true'), JSON.stringify(pol.rows.map((r: any) => r.policyname)));
  void fs; void path;

  await admin.query(`DELETE FROM company_group_users WHERE group_id IN ($1,$2)`, [G1, G2]);
  await admin.query(`DELETE FROM company_group_members WHERE group_id IN ($1,$2)`, [G1, G2]);
  await admin.query(`DELETE FROM company_groups WHERE id IN ($1,$2)`, [G1, G2]);
  await admin.query(`DELETE FROM audit_logs WHERE company_id = ANY($1::uuid[])`, [[C1, C2, C3]]).catch(() => undefined);
  await admin.query(`DELETE FROM companies WHERE id = ANY($1::uuid[])`, [[C1, C2, C3]]);
  await admin.query(`DELETE FROM platform_users WHERE id = ANY($1::uuid[])`, [[PA, U1, U2]]);
  await admin.end();
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
