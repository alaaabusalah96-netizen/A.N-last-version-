import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';

console.log('============================================================================');
console.log('=== VERIFYING 10: GROUP / MEMBERSHIP / CATALOG RLS SCOPE (135)            ===');
console.log('============================================================================');

const MIGRATION = 'database/migrations/135_group_scope_rls.sql';

const GROUP_TABLES = ['company_groups', 'company_group_members', 'company_group_users'];
const TENANT_TABLES = ['company_memberships'];
const CATALOG_TABLES = ['accounting_frameworks', 'accounting_policies'];
const ALL_TABLES = [...GROUP_TABLES, ...TENANT_TABLES, ...CATALOG_TABLES];

function assertLoopbackUrl(raw: string, varName: string): void {
  const parsed = new URL(raw);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error(`${varName} host '${parsed.hostname}' is not loopback. Refusing destructive test run.`);
  }
}

async function run() {
  const rootDir = process.cwd();
  const batterySrc = fs.readFileSync(path.join(rootDir, 'scripts/runFoundationBattery.ts'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const migrationPath = path.join(rootDir, MIGRATION);
  const sql = fs.existsSync(migrationPath) ? fs.readFileSync(migrationPath, 'utf8') : '';

  await check(
    'S0: verifyRlsPolicyScope1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifyRlsPolicyScope1.ts') &&
      pkgJson?.scripts?.['test:rls-policy-scope-1'] === 'tsx scripts/verifyRlsPolicyScope1.ts'
  );

  await check('S1: migration 135 exists', sql.length > 0, MIGRATION);

  // Only executable SQL counts: the rollback block in the header legitimately quotes the old open
  // policies, so comment lines are stripped before every static check.
  const executableSql = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');

  const openPolicies = (executableSql.match(/USING \(true\)/g) || []).length;
  const openChecks = (executableSql.match(/WITH CHECK \(true\)/g) || []).length;
  await check('S2: no open WITH CHECK (true) anywhere in 135', openChecks === 0, `${openChecks} found`);
  await check(
    'S3: USING (true) appears only on the SELECT policies (one per table, six tables)',
    openPolicies === ALL_TABLES.length,
    `${openPolicies} found, expected ${ALL_TABLES.length}`
  );

  const expectedPolicies: string[] = [];
  for (const t of ALL_TABLES) {
    for (const cmd of ['select', 'insert', 'update', 'delete']) expectedPolicies.push(`${t}:${t}_app_${cmd}`);
  }
  const missing = expectedPolicies.filter((n) => {
    const [t, p] = n.split(':');
    return !new RegExp(`CREATE POLICY ${p} ON ${t} FOR`).test(executableSql);
  });
  await check(
    'S4: every table has one policy per command (SELECT/INSERT/UPDATE/DELETE)',
    missing.length === 0,
    missing.join(', ') || 'all present'
  );
  await check(
    'S5: the old open policies from 010/085/087 are dropped',
    ['company_groups_app_policy', 'company_group_members_app_policy', 'company_group_users_app_policy',
      'company_memberships_app_policy', 'accounting_frameworks_app_policy', 'accounting_policies_app_policy']
      .every((p) => executableSql.includes(`DROP POLICY IF EXISTS ${p} `))
  );
  await check(
    'S6: the migration carries its rollback (every policy, both functions) in the header',
    /ROLLBACK/.test(sql) &&
      expectedPolicies.every((n) => sql.includes(`DROP POLICY IF EXISTS ${n.split(':')[1]} `)) &&
      /DROP FUNCTION IF EXISTS app_is_platform_admin\(\)/.test(sql) &&
      /DROP FUNCTION IF EXISTS app_current_group\(\)/.test(sql)
  );
  await check(
    'S7: the admin flag is re-verified against platform_users, not trusted as a boolean',
    /app\.current_admin_user_id/.test(executableSql) &&
      /FROM platform_users pu/.test(executableSql) &&
      /pu\.role = 'platform_admin'/.test(executableSql)
  );
  await check(
    'S8: no DELETE policy widens its USING beyond the row scope (group id or tenant id)',
    !/FOR DELETE TO an_app\s+USING \(\s*(true|app_is_platform_admin\(\)\s+OR)/.test(executableSql) &&
      GROUP_TABLES.every((t) => new RegExp(`CREATE POLICY ${t}_app_delete ON ${t} FOR DELETE TO an_app\\s+USING \\([^)]*app_current_group\\(\\)`).test(executableSql)) &&
      new RegExp(`CREATE POLICY company_memberships_app_delete ON company_memberships FOR DELETE TO an_app\\s+USING \\(company_id = NULLIF\\(current_setting\\('app\\.current_tenant_id'`).test(executableSql)
  );

  const raw = process.env.MIGRATION_DATABASE_URL || '';
  if (!raw) {
    blocked('S9-S11: MIGRATION_DATABASE_URL not set - pg_policies cannot be read');
  } else {
    assertLoopbackUrl(raw, 'MIGRATION_DATABASE_URL');
    const admin = new pg.Client(buildPgConfig(raw));
    await admin.connect();
    try {
      const policies = await admin.query<{ tablename: string; policyname: string; cmd: string; qual: string | null; with_check: string | null }>(
        `SELECT tablename, policyname, cmd, qual, with_check FROM pg_policies
          WHERE schemaname = 'public' AND tablename = ANY($1) ORDER BY tablename, cmd, policyname`,
        [ALL_TABLES]
      );
      const names = policies.rows.map((r) => `${r.tablename}:${r.policyname}`);
      await check(
        'S9: pg_policies shows exactly the 24 per-command policies',
        policies.rows.length === expectedPolicies.length && expectedPolicies.every((n) => names.includes(n)),
        `${policies.rows.length} policies: ${names.join(', ') || 'none'}`
      );
      const openWrites = policies.rows.filter((r) => r.cmd !== 'SELECT' && ((r.qual || '') === 'true' || (r.with_check || '') === 'true'));
      await check(
        'S10: no write policy on these six tables is an open true-expression',
        openWrites.length === 0,
        openWrites.map((r) => `${r.tablename}:${r.policyname}(${r.cmd})`).join(' | ') || 'none'
      );
      const recorded = await admin.query<{ version: string }>(
        `SELECT version FROM schema_migrations WHERE version LIKE '135%'`
      ).catch(() => ({ rows: [] as Array<{ version: string }> }));
      await check('S11: migration 135 is recorded in schema_migrations', recorded.rows.length >= 1,
        recorded.rows.map((r) => r.version).join(', ') || 'not recorded');
    } finally {
      await admin.end().catch(() => {});
    }
  }

  // Positive and negative write tests as the application role, so RLS is really applied. Every probe
  // row is created inside this transaction and the transaction is rolled back at the end: nothing is
  // left behind and no existing row changes value.
  const appUrl = process.env.DATABASE_URL || '';
  if (!appUrl) {
    blocked('S12-S14: DATABASE_URL not set - the write tests need the application role');
  } else {
    assertLoopbackUrl(appUrl, 'DATABASE_URL');
    const app = new pg.Client(buildPgConfig(appUrl));
    await app.connect();
    let inTx = false;
    try {
      const who = await app.query<{ current_user: string; is_super: boolean; is_owner: boolean }>(
        `SELECT current_user,
                (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_super,
                EXISTS (SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
                         WHERE c.relname = 'company_groups' AND r.rolname = current_user) AS is_owner`
      );
      const row = who.rows[0];
      if (row?.is_super || row?.is_owner) {
        blocked(`S12-S14: connected as '${row?.current_user}' (superuser/owner) - RLS does not apply, write tests skipped`);
      } else {
        await app.query('BEGIN');
        inTx = true;
        const setFlag = (name: string, value: string | null) => app.query(`SELECT set_config($1, $2, true)`, [name, value ?? '']);
        const attempt = async (text: string, params: any[] = []): Promise<{ ok: boolean; rowCount: number; code: string; msg: string }> => {
          await app.query('SAVEPOINT sp');
          try {
            const r = await app.query(text, params);
            await app.query('RELEASE SAVEPOINT sp');
            return { ok: true, rowCount: r.rowCount ?? 0, code: '', msg: '' };
          } catch (e: any) {
            await app.query('ROLLBACK TO SAVEPOINT sp');
            return { ok: false, rowCount: 0, code: String(e?.code || ''), msg: String(e?.message || e) };
          }
        };

        const sfx = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.slice(-10);
        const insUser = (role: string) => app.query<{ id: string }>(
          `INSERT INTO platform_users (username, password_hash, role) VALUES ($1, 'x', $2) RETURNING id`,
          [`rls_probe_${role}_${sfx}`, role]
        ).then((r) => r.rows[0].id);
        const adminId = await insUser('platform_admin');
        const plainId = await insUser('user');
        const c1 = await app.query<{ id: string }>(`INSERT INTO companies (code, name_ar) VALUES ($1, 'شركة اختبار أ') RETURNING id`, [`RLS-A-${sfx}`]).then((r) => r.rows[0].id);
        const c2 = await app.query<{ id: string }>(`INSERT INTO companies (code, name_ar) VALUES ($1, 'شركة اختبار ب') RETURNING id`, [`RLS-B-${sfx}`]).then((r) => r.rows[0].id);

        await setFlag('app.current_admin_user_id', adminId);
        const mkGroup = (code: string) => app.query<{ id: string }>(
          `INSERT INTO company_groups (code, name_ar, created_by) VALUES ($1, 'مجموعة اختبار', $2) RETURNING id`,
          [code, adminId]
        ).then((r) => r.rows[0].id);
        const g1 = await mkGroup(`RLSG1${sfx}`);
        const g2 = await mkGroup(`RLSG2${sfx}`);

        // company_group_members
        await setFlag('app.current_group_id', g1);
        const memberOwn = await attempt(`INSERT INTO company_group_members (group_id, company_id, added_by) VALUES ($1,$2,$3)`, [g1, c2, plainId]);
        const memberOther = await attempt(`INSERT INTO company_group_members (group_id, company_id, added_by) VALUES ($1,$2,$3)`, [g2, c1, plainId]);
        const memberDeleteOther = await attempt(`DELETE FROM company_group_members WHERE group_id = $1`, [g2]);
        const memberDeleteOwn = await attempt(`DELETE FROM company_group_members WHERE group_id = $1 AND company_id = $2`, [g1, c2]);

        // company_group_users
        const groupUserOwn = await attempt(`INSERT INTO company_group_users (group_id, user_id, role, is_active, added_by) VALUES ($1,$2,'group_viewer',true,$3)`, [g1, plainId, plainId]);
        const groupUserOther = await attempt(`INSERT INTO company_group_users (group_id, user_id, role, is_active, added_by) VALUES ($1,$2,'group_viewer',true,$3)`, [g2, plainId, plainId]);
        const groupUserDeleteOther = await attempt(`DELETE FROM company_group_users WHERE group_id = $1`, [g2]);

        // company_memberships
        await setFlag('app.current_tenant_id', c1);
        const memOwn = await attempt(`INSERT INTO company_memberships (user_id, company_id, role, is_active) VALUES ($1,$2,'company_user',true)`, [plainId, c1]);
        const memOther = await attempt(`INSERT INTO company_memberships (user_id, company_id, role, is_active) VALUES ($1,$2,'company_user',true)`, [plainId, c2]);
        const memDeleteOther = await attempt(`DELETE FROM company_memberships WHERE company_id = $1`, [c2]);

        // company_groups
        await setFlag('app.current_group_id', g1);
        const groupUpdateOwn = await attempt(`UPDATE company_groups SET name_en = name_en WHERE id = $1`, [g1]);
        const groupUpdateOther = await attempt(`UPDATE company_groups SET name_en = name_en WHERE id = $1`, [g2]);
        const groupInsertNoFlag = await (async () => { await setFlag('app.current_admin_user_id', null); return attempt(`INSERT INTO company_groups (code, name_ar, created_by) VALUES ($1, 'x', $2)`, [`RLSN${sfx}`, plainId]); })();

        // accounting catalog: the probe key is new, so nothing existing is touched even before the rollback
        const fw = await app.query<{ code: string }>(`SELECT code FROM accounting_frameworks WHERE is_active ORDER BY code LIMIT 1`);
        const fwCode = fw.rows[0]?.code;
        const policyInsert = (key: string) => attempt(
          `INSERT INTO accounting_policies (policy_key, framework_code, standard_ref, version, value, status, created_by)
           VALUES ($1,$2,'PROBE',1,'{}'::jsonb,'DRAFT',$3)`,
          [key, fwCode, plainId]
        );
        await setFlag('app.current_admin_user_id', null);
        const policyNoFlag = fwCode ? await policyInsert(`probe.noflag.${sfx}`) : null;
        await setFlag('app.current_admin_user_id', adminId);
        const policyAdmin = fwCode ? await policyInsert(`probe.admin.${sfx}`) : null;
        await setFlag('app.current_admin_user_id', plainId);
        const policyForged = fwCode ? await policyInsert(`probe.forged.${sfx}`) : null;

        await check('S12: company_group_members accepts a row of the verified group', memberOwn.ok, memberOwn.msg.slice(0, 160));
        await check('S12b: company_group_members refuses a row of another group', !memberOther.ok && memberOther.code === '42501', `${memberOther.code} ${memberOther.msg.slice(0, 120)}`);
        await check('S12c: a delete cannot reach another group\'s member rows', memberDeleteOther.ok && memberDeleteOther.rowCount === 0, `deleted=${memberDeleteOther.rowCount}`);
        await check('S12d: a delete of the verified group\'s own row still works', memberDeleteOwn.ok && memberDeleteOwn.rowCount === 1, `deleted=${memberDeleteOwn.rowCount}`);
        await check('S13: company_group_users accepts a row of the verified group', groupUserOwn.ok, groupUserOwn.msg.slice(0, 160));
        await check('S13b: company_group_users refuses a row of another group', !groupUserOther.ok && groupUserOther.code === '42501', `${groupUserOther.code} ${groupUserOther.msg.slice(0, 120)}`);
        await check('S13c: a group-user delete cannot reach another group', groupUserDeleteOther.ok && groupUserDeleteOther.rowCount === 0, `deleted=${groupUserDeleteOther.rowCount}`);
        await check('S13d: company_memberships accepts the tenant\'s own company', memOwn.ok, memOwn.msg.slice(0, 160));
        await check('S13e: company_memberships refuses another company', !memOther.ok && memOther.code === '42501', `${memOther.code} ${memOther.msg.slice(0, 120)}`);
        await check('S13f: a membership delete cannot reach another company\'s rows', memDeleteOther.ok && memDeleteOther.rowCount === 0, `deleted=${memDeleteOther.rowCount}`);
        await check('S14: company_groups accepts an update of the verified group', groupUpdateOwn.ok && groupUpdateOwn.rowCount === 1, `updated=${groupUpdateOwn.rowCount} ${groupUpdateOwn.msg.slice(0, 120)}`);
        await check('S14b: company_groups cannot update another group\'s row', groupUpdateOther.ok && groupUpdateOther.rowCount === 0, `updated=${groupUpdateOther.rowCount}`);
        await check('S14c: company_groups refuses a create without the admin flag', !groupInsertNoFlag.ok && groupInsertNoFlag.code === '42501', `${groupInsertNoFlag.code} ${groupInsertNoFlag.msg.slice(0, 120)}`);
        if (!fwCode) {
          blocked('S14d-S14f: accounting_frameworks is empty - the catalog probes need one framework code');
        } else {
          await check('S14d: the accounting catalog refuses a write without the admin flag', !!policyNoFlag && !policyNoFlag.ok && policyNoFlag.code === '42501', `${policyNoFlag?.code} ${policyNoFlag?.msg.slice(0, 120)}`);
          await check('S14e: the accounting catalog accepts a write from a real platform admin', !!policyAdmin && policyAdmin.ok, `${policyAdmin?.code} ${policyAdmin?.msg.slice(0, 120)}`);
          await check('S14f: the accounting catalog refuses the flag of a non-admin user', !!policyForged && !policyForged.ok && policyForged.code === '42501', `${policyForged?.code} ${policyForged?.msg.slice(0, 120)}`);
        }
      }
    } finally {
      if (inTx) await app.query('ROLLBACK').catch(() => {});
      await app.end().catch(() => {});
    }
  }

  const { exitCode } = summary();
  process.exit(exitCode);
}

run().catch((err) => {
  console.error('[verifyRlsPolicyScope1] Fatal error:', err);
  process.exit(1);
});
