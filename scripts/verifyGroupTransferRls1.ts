import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';

console.log('============================================================================');
console.log('=== VERIFYING 10: GROUP TRANSFER TENANT ISOLATION (132 + 133)             ===');
console.log('============================================================================');

const MIGRATION = 'database/migrations/132_group_transfers_tenant_isolation.sql';
const MIGRATION2 = 'database/migrations/133_group_transfer_command_policies.sql';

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
  const migrationPath2 = path.join(rootDir, MIGRATION2);
  const sql2 = fs.existsSync(migrationPath2) ? fs.readFileSync(migrationPath2, 'utf8') : '';

  await check(
    'S0: verifyGroupTransferRls1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifyGroupTransferRls1.ts') &&
      pkgJson?.scripts?.['test:group-transfer-rls-1'] === 'tsx scripts/verifyGroupTransferRls1.ts'
  );

  await check('S1: migration 132 exists', sql.length > 0, MIGRATION);
  await check('S1b: migration 133 (per-command policies) exists', sql2.length > 0, MIGRATION2);

  // The open policy from 086 must be gone from both tables, and the isolated one must exist.
  // Only executable SQL counts: the rollback block in the header legitimately quotes the old
  // open policy, so comment lines are stripped before the check.
  const executableSql = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  const executableSql2 = sql2
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
  const openPolicies = (executableSql.match(/USING \(true\)/g) || []).length + (executableSql2.match(/USING \(true\)/g) || []).length;
  await check('S2: neither 132 nor 133 creates an open USING (true) policy', openPolicies === 0, `${openPolicies} found`);
  await check(
    'S3: both tables get a tenant policy bound to app.current_tenant_id',
    /CREATE POLICY group_transfers_tenant_isolation[\s\S]*?app\.current_tenant_id/.test(sql) &&
      /CREATE POLICY group_transfer_lines_tenant_isolation[\s\S]*?app\.current_tenant_id/.test(sql)
  );

  // One policy per command: read and update admit either party, insert and delete are the sender's.
  // A single FOR ALL policy cannot express this - its WITH CHECK also governs UPDATE, which the
  // receiving company is the one that performs.
  const block = (name: string) => {
    const start = sql2.indexOf(`CREATE POLICY ${name} `);
    if (start < 0) return '';
    const end = sql2.indexOf('CREATE POLICY', start + 10);
    return sql2.slice(start, end < 0 ? undefined : end);
  };
  const gtSelect = block('gt_select_tenant');
  const gtUpdate = block('gt_update_tenant');
  const gtInsert = block('gt_insert_sender');
  const gtlUpdate = block('gtl_update_tenant');
  const gtlInsert = block('gtl_insert_sender');
  await check(
    'S4: SELECT and UPDATE admit either party, INSERT admits the sender only (both tables)',
    /FOR SELECT/.test(gtSelect) &&
      /OR to_company_id =/.test(gtSelect) &&
      /FOR UPDATE/.test(gtUpdate) &&
      /WITH CHECK \([\s\S]*?OR to_company_id =/.test(gtUpdate) &&
      /FOR INSERT/.test(gtInsert) &&
      !/OR to_company_id =/.test(gtInsert) &&
      /FOR UPDATE/.test(gtlUpdate) &&
      /WITH CHECK \([\s\S]*?OR t\.to_company_id =/.test(gtlUpdate) &&
      /FOR INSERT/.test(gtlInsert) &&
      !/OR t\.to_company_id =/.test(gtlInsert)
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
      const policies = await client.query<{ tablename: string; policyname: string; qual: string | null; with_check: string | null }>(
        `SELECT tablename, policyname, qual, with_check FROM pg_policies
          WHERE schemaname = 'public' AND tablename IN ('group_transfers','group_transfer_lines')`
      );
      const names = policies.rows.map((r) => `${r.tablename}:${r.policyname}`);
      const expectedPolicies = [
        'group_transfers:gt_select_tenant',
        'group_transfers:gt_update_tenant',
        'group_transfers:gt_insert_sender',
        'group_transfers:gt_delete_sender',
        'group_transfer_lines:gtl_select_tenant',
        'group_transfer_lines:gtl_update_tenant',
        'group_transfer_lines:gtl_insert_sender',
        'group_transfer_lines:gtl_delete_sender',
      ];
      await check(
        'S7: pg_policies shows exactly the eight per-command tenant policies',
        policies.rows.length === expectedPolicies.length &&
          expectedPolicies.every((n) => names.includes(n)),
        names.join(', ') || 'none'
      );
      await check(
        'S8: no policy on either table is an open true-expression',
        policies.rows.every((r) => (r.qual || '') !== 'true' && (r.with_check || '') !== 'true'),
        policies.rows.map((r) => `${r.policyname}:${r.qual ?? ''}`).join(' | ')
      );
      const recorded = await client.query<{ version: string }>(
        `SELECT version FROM schema_migrations WHERE version LIKE '132%' OR version LIKE '133%' ORDER BY version`
      ).catch(() => ({ rows: [] as Array<{ version: string }> }));
      await check(
        'S9: migrations 132 and 133 are both recorded in schema_migrations',
        recorded.rows.length >= 2,
        recorded.rows.map((r) => r.version).join(', ') || 'not recorded'
      );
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
