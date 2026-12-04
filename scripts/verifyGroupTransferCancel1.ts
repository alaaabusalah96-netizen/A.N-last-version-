import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';

console.log('============================================================================');
console.log('=== VERIFYING 10b: GROUP TRANSFER CANCELLATION (134)                      ===');
console.log('============================================================================');

const MIGRATION = 'database/migrations/134_group_transfer_cancellation.sql';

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
  const serviceSrc = fs.readFileSync(path.join(rootDir, 'src/server/inventory/groupTransferService.ts'), 'utf8');
  const migrationPath = path.join(rootDir, MIGRATION);
  const sql = fs.existsSync(migrationPath) ? fs.readFileSync(migrationPath, 'utf8') : '';
  const executableSql = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');

  await check(
    'S0: verifyGroupTransferCancel1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifyGroupTransferCancel1.ts') &&
      pkgJson?.scripts?.['test:group-transfer-cancel-1'] === 'tsx scripts/verifyGroupTransferCancel1.ts'
  );
  await check('S1: migration 134 exists', sql.length > 0, MIGRATION);

  await check(
    'S2: the status constraint admits canceled alongside the three original states',
    /status IN \('shipped', 'received', 'received_short', 'canceled'\)/.test(executableSql)
  );
  await check(
    'S3: canceled_by, canceled_at and reverses_transfer_id are added',
    /ADD COLUMN IF NOT EXISTS canceled_by/.test(executableSql) &&
      /ADD COLUMN IF NOT EXISTS canceled_at/.test(executableSql) &&
      /ADD COLUMN IF NOT EXISTS reverses_transfer_id/.test(executableSql)
  );
  await check(
    'S4: reverses_transfer_id is a self-referencing restricted FK with its own index',
    /FOREIGN KEY \(reverses_transfer_id\) REFERENCES group_transfers\(id\) ON DELETE RESTRICT/.test(executableSql) &&
      /CREATE INDEX IF NOT EXISTS idx_group_transfers_reverses/.test(executableSql)
  );
  await check(
    'S5: the rollback restores the three-state constraint and drops the new columns',
    /ROLLBACK/.test(sql) &&
      /CHECK \(status IN \('shipped', 'received', 'received_short'\)\)/.test(sql) &&
      /DROP COLUMN IF EXISTS reverses_transfer_id/.test(sql)
  );
  await check(
    'S6: the service cancels only a shipped transfer, from the sender, and reverses stock + journal',
    /async cancel\(/.test(serviceSrc) &&
      /from_company_id = \$2 FOR UPDATE/.test(serviceSrc) &&
      /t\.status !== 'shipped'/.test(serviceSrc) &&
      /costSource: 'REVERSAL'/.test(serviceSrc) &&
      !/reverseEntry\(/.test(serviceSrc)
  );

  const raw = process.env.MIGRATION_DATABASE_URL || '';
  if (!raw) {
    blocked('S7-S9: MIGRATION_DATABASE_URL not set - pg_constraint and schema_migrations cannot be checked locally');
  } else {
    assertLoopbackUrl(raw, 'MIGRATION_DATABASE_URL');
    const client = new pg.Client(buildPgConfig(raw));
    await client.connect();
    try {
      const cons = await client.query<{ conname: string; def: string }>(
        `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid = 'public.group_transfers'::regclass AND conname = 'group_transfers_status_check'`
      );
      await check(
        'S7: the live status check admits canceled',
        cons.rows.length === 1 && /canceled/.test(cons.rows[0].def),
        cons.rows[0]?.def ?? 'not found'
      );
      const cols = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'group_transfers'
            AND column_name IN ('canceled_by','canceled_at','reverses_transfer_id')`
      );
      await check('S8: the three new columns exist on the live table', cols.rows.length === 3, cols.rows.map((r) => r.column_name).join(', '));
      const recorded = await client.query<{ version: string }>(
        `SELECT version FROM schema_migrations WHERE version LIKE '134%' LIMIT 1`
      ).catch(() => ({ rows: [] as Array<{ version: string }> }));
      await check('S9: migration 134 is recorded in schema_migrations', recorded.rows.length > 0, recorded.rows[0]?.version ?? 'not recorded');
    } finally {
      await client.end().catch(() => {});
    }
  }

  const { exitCode } = summary();
  process.exit(exitCode);
}

run().catch((err) => {
  console.error('[verifyGroupTransferCancel1] Fatal error:', err);
  process.exit(1);
});
