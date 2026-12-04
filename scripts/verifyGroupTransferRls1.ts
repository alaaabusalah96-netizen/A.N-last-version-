import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';

console.log('============================================================================');
console.log('=== VERIFYING 10: GROUP TRANSFER TENANT ISOLATION (132)                   ===');
console.log('============================================================================');

const MIGRATION = 'database/migrations/132_group_transfers_tenant_isolation.sql';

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
    'S0: verifyGroupTransferRls1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifyGroupTransferRls1.ts') &&
      pkgJson?.scripts?.['test:group-transfer-rls-1'] === 'tsx scripts/verifyGroupTransferRls1.ts'
  );

  await check('S1: migration 132 exists', sql.length > 0, MIGRATION);

  // The open policy from 086 must be gone from both tables, and the isolated one must exist.
  // Only executable SQL counts: the rollback block in the header legitimately quotes the old
  // open policy, so comment lines are stripped before the check.
  const executableSql = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  const openPolicies = (executableSql.match(/USING \(true\)/g) || []).length;
  await check('S2: no open USING (true) policy is created by 132', openPolicies === 0, `${openPolicies} found`);
  await check(
    'S3: both tables get a tenant policy bound to app.current_tenant_id',
    /CREATE POLICY group_transfers_tenant_isolation[\s\S]*?app\.current_tenant_id/.test(sql) &&
      /CREATE POLICY group_transfer_lines_tenant_isolation[\s\S]*?app\.current_tenant_id/.test(sql)
  );

  // Write is the sender's alone; read admits either party.
  const transfersPolicy = sql.slice(
    sql.indexOf('CREATE POLICY group_transfers_tenant_isolation'),
    sql.indexOf('ALTER TABLE group_transfers FORCE ROW LEVEL SECURITY')
  );
  await check(
    'S4: read admits both parties, write admits the sender only',
    /USING \([\s\S]*?from_company_id =[\s\S]*?OR to_company_id =/.test(transfersPolicy) &&
      /WITH CHECK \(\s*from_company_id =/.test(transfersPolicy) &&
      !/WITH CHECK \([\s\S]*?OR to_company_id =/.test(transfersPolicy)
  );

  await check(
    'S5: the migration carries its rollback (restoring the 086 policies) in the header',
    /ROLLBACK/.test(sql) && /group_transfers_app_policy ON group_transfers TO an_app USING \(true\)/.test(sql)
  );
  await check('S6: row-level security is forced on both tables', (sql.match(/FORCE ROW LEVEL SECURITY/g) || []).length >= 2);

  const raw = process.env.MIGRATION_DATABASE_URL || '';
  if (!raw) {
    blocked('S7-S9: MIGRATION_DATABASE_URL not set - pg_policies and schema_migrations cannot be checked locally');
  } else {
    assertLoopbackUrl(raw, 'MIGRATION_DATABASE_URL');
    const client = new pg.Client(buildPgConfig(raw));
    await client.connect();
    try {
      const policies = await client.query<{ tablename: string; policyname: string; qual: string | null; withcheck: string | null }>(
        `SELECT tablename, policyname, qual, withcheck FROM pg_policies
          WHERE schemaname = 'public' AND tablename IN ('group_transfers','group_transfer_lines')`
      );
      const names = policies.rows.map((r) => `${r.tablename}:${r.policyname}`);
      await check(
        'S7: pg_policies shows only the tenant policies on both tables',
        policies.rows.length === 2 &&
          names.every((n) => n.endsWith('_tenant_isolation')),
        names.join(', ') || 'none'
      );
      await check(
        'S8: no policy on either table is an open true-expression',
        policies.rows.every((r) => (r.qual || '') !== 'true' && (r.withcheck || '') !== 'true'),
        policies.rows.map((r) => `${r.policyname}:${r.qual ?? ''}`).join(' | ')
      );
      const recorded = await client.query<{ version: string }>(
        `SELECT version FROM schema_migrations WHERE version LIKE '132%' LIMIT 1`
      ).catch(() => ({ rows: [] as Array<{ version: string }> }));
      await check('S9: migration 132 is recorded in schema_migrations', recorded.rows.length > 0, recorded.rows[0]?.version ?? 'not recorded');
    } finally {
      await client.end().catch(() => {});
    }
  }

  const { exitCode } = summary();
  process.exit(exitCode);
}

run().catch((err) => {
  console.error('[verifyGroupTransferRls1] Fatal error:', err);
  process.exit(1);
});
