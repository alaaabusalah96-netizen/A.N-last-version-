import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { closeAllExecutors } from '../src/server/db/index.js';

console.log('============================================================================');
console.log('=== VERIFYING AUDIT LOGS RLS SELECT SCOPE (migration 102)                ===');
console.log('============================================================================');

const MIGRATION = 'database/migrations/102_audit_logs_select_scope.sql';

async function run() {
  const root = process.cwd();

  // A1 (static): migration exists and scopes SELECT by company, with a rollback line.
  const migPath = path.join(root, MIGRATION);
  const migExists = fs.existsSync(migPath);
  await check('A1: migration 102 exists', migExists, MIGRATION);
  const migSrc = migExists ? fs.readFileSync(migPath, 'utf8') : '';
  await check(
    'A2: migration replaces the SELECT policy with a company-scoped USING clause',
    /DROP POLICY IF EXISTS audit_logs_app_select_policy/i.test(migSrc) &&
      /FOR SELECT/i.test(migSrc) &&
      /app\.current_tenant_id/i.test(migSrc) &&
      /company_id IS NOT NULL/i.test(migSrc)
  );
  await check('A3: migration carries a rollback (USING (true)) note', /Rollback/i.test(migSrc) && /USING \(true\)/i.test(migSrc));
  await check('A4: migration does not touch the INSERT policy', !/FOR INSERT/i.test(migSrc));

  // A5 (static): registered in package.json and in the foundation battery.
  const pkgJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const batterySrc = fs.readFileSync(path.join(root, 'scripts/runFoundationBattery.ts'), 'utf8');
  await check(
    'A5: registered as test:audit-logs-rls-1 and in runFoundationBattery',
    typeof pkgJson?.scripts?.['test:audit-logs-rls-1'] === 'string' &&
      pkgJson.scripts['test:audit-logs-rls-1'].includes('verifyAuditLogsRls1.ts') &&
      batterySrc.includes('scripts/verifyAuditLogsRls1.ts')
  );

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl.trim() === '') {
    blocked('DATABASE_URL is not set. Skipping live RLS checks for audit_logs.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }

  const client = new pg.Client(buildPgConfig(dbUrl, process.env));
  await client.connect();

  try {
    const who = await client.query<{ current_user: string }>('SELECT current_user;');
    const role = who.rows[0].current_user;

    // L1: catalog shows the SELECT policy is no longer USING (true).
    const pol = await client.query<{ cmd: string; qual: string | null; withcheck: string | null }>(
      `SELECT cmd, qual, with_check AS withcheck
         FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'audit_logs';`
    );
    const sel = pol.rows.find((r) => String(r.cmd).toUpperCase() === 'SELECT');
    const ins = pol.rows.find((r) => String(r.cmd).toUpperCase() === 'INSERT');
    await check(
      'L1: audit_logs SELECT policy is scoped by company (qual is not true)',
      Boolean(sel) && String(sel?.qual ?? '').trim() !== 'true' && /current_tenant_id|current_setting/i.test(String(sel?.qual ?? '')),
      `qual=${sel?.qual ?? 'missing'}`
    );
    await check(
      'L2: audit_logs INSERT policy is unchanged (WITH CHECK true) so platform-level writes keep working',
      Boolean(ins) && String(ins?.withcheck ?? '').trim() === 'true',
      `with_check=${ins?.withcheck ?? 'missing'}`
    );

    // L3-L7 (live): two companies, three audit rows, one with a NULL company_id.
    // Everything runs inside one transaction and is rolled back, so no row survives.
    await client.query('BEGIN');
    try {
      const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
      const aRes = await client.query<{ id: string }>(
        `INSERT INTO companies (code, name_ar) VALUES ($1, 'شركة تدقيق أ') RETURNING id;`,
        [`ARLSA_${suffix}`.slice(0, 20)]
      );
      const bRes = await client.query<{ id: string }>(
        `INSERT INTO companies (code, name_ar) VALUES ($1, 'شركة تدقيق ب') RETURNING id;`,
        [`ARLSB_${suffix}`.slice(0, 20)]
      );
      const compA = aRes.rows[0].id;
      const compB = bRes.rows[0].id;

      await client.query(`INSERT INTO audit_logs (company_id, action) VALUES ($1, 'PROBE_RLS_A');`, [compA]);
      await client.query(`INSERT INTO audit_logs (company_id, action) VALUES ($1, 'PROBE_RLS_B');`, [compB]);
      await client.query(`INSERT INTO audit_logs (company_id, action) VALUES (NULL, 'PROBE_RLS_NULL');`);

      const visible = async (tenant: string | null): Promise<string[]> => {
        if (tenant) {
          await client.query(`SELECT set_config('app.current_tenant_id', $1, true);`, [tenant]);
        } else {
          await client.query(`SELECT set_config('app.current_tenant_id', '', true);`);
        }
        const res = await client.query<{ action: string }>(
          `SELECT action FROM audit_logs WHERE action LIKE 'PROBE_RLS_%' ORDER BY action;`
        );
        return res.rows.map((r) => r.action);
      };

      const asA = await visible(compA);
      await check('L3: as company A the app sees only company A audit rows', asA.length === 1 && asA[0] === 'PROBE_RLS_A', `rows=${asA.join(',')}`);

      const asB = await visible(compB);
      await check('L4: as company B the app sees only company B audit rows', asB.length === 1 && asB[0] === 'PROBE_RLS_B', `rows=${asB.join(',')}`);

      const asNull = await visible(null);
      await check('L5: with no tenant context the app sees no audit rows', asNull.length === 0, `rows=${asNull.join(',')}`);

      // L6: platform-level writes (NULL company_id) still succeed for the app role.
      let nullWriteOk = false;
      try {
        await client.query(`INSERT INTO audit_logs (company_id, action) VALUES (NULL, 'PROBE_RLS_NULL2');`);
        nullWriteOk = true;
      } catch (err) {
        nullWriteOk = false;
      }
      await check('L6: app role can still INSERT an audit row with NULL company_id (platform-level event)', nullWriteOk);

      // L7: a company row stays invisible while another tenant is set.
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true);`, [compA]);
      const cross = await client.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM audit_logs WHERE action = 'PROBE_RLS_B';`
      );
      await check('L7: company B rows are invisible while company A is the active tenant', cross.rows[0].n === '0', `n=${cross.rows[0].n}`);

      console.log(`[info] live checks ran as role: ${role}`);
    } finally {
      await client.query('ROLLBACK');
    }
  } finally {
    await client.end();
    await closeAllExecutors();
  }

  const { exitCode } = summary();
  process.exit(exitCode);
}

run().catch(async (err) => {
  console.error(err);
  try {
    await closeAllExecutors();
  } catch {}
  process.exit(1);
});
