import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';

console.log('============================================================================');
console.log('=== VERIFYING 9: FUNCTION search_path HARDENING (131)                     ===');
console.log('============================================================================');

const MIGRATION = 'database/migrations/131_function_search_path_hardening.sql';

/** The 21 guard functions migration 131 hardens, by name. Migration 115 already covered its own 11. */
const EXPECTED = [
  'accounting_append_only_guard',
  'company_policy_elections_guard',
  'custody_vouchers_guard',
  'custody_voucher_lines_guard',
  'custody_cash_counts_guard',
  'fixed_asset_reviews_guard',
  'fixed_asset_disposals_guard',
  'fixed_asset_components_guard',
  'fixed_asset_impairments_guard',
  'fixed_asset_part_replacements_guard',
  'fixed_asset_impairment_reversals_guard',
  'fleet_trip_stops_no_update',
  'fleet_expenses_freeze',
  'fleet_trip_positions_immutable',
  'fleet_vehicle_maintenance_guard',
  'fleet_expense_lines_immutable',
  'inventory_nrv_guard',
  'inv_stock_doc_reversal_guard',
  'purch_credit_application_guard',
  'purch_credit_refund_guard',
  'purch_credit_note_guard',
];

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

  await check(
    'S0: verifyFunctionSearchPath1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifyFunctionSearchPath1.ts') &&
      pkgJson?.scripts?.['test:function-search-path-1'] === 'tsx scripts/verifyFunctionSearchPath1.ts'
  );

  const migrationPath = path.join(rootDir, MIGRATION);
  const exists = fs.existsSync(migrationPath);
  await check('S1: migration 131 exists', exists);
  if (!exists) {
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  const sql = fs.readFileSync(migrationPath, 'utf8');

  const hardened = Array.from(sql.matchAll(/ALTER FUNCTION public\.([a-z0-9_]+)\(\) SET search_path = public, pg_temp;/g)).map((m) => m[1]);
  const unique = new Set(hardened);
  await check(
    'S2: the migration hardens exactly the 21 expected functions, once each',
    hardened.length === EXPECTED.length &&
      unique.size === EXPECTED.length &&
      EXPECTED.every((name) => unique.has(name)) &&
      hardened.every((name) => EXPECTED.includes(name)),
    `found ${hardened.length} statements, ${unique.size} distinct`
  );

  const missingReset = EXPECTED.filter(
    (name) => !sql.includes(`-- RESET: ALTER FUNCTION public.${name}() RESET search_path;`)
  );
  await check('S3: every function carries its own reverse command as a comment', missingReset.length === 0, missingReset.join(', ') || undefined);

  const forbidden = ['CREATE TABLE', 'ALTER TABLE', 'DROP ', 'INSERT INTO', 'UPDATE ', 'DELETE FROM', 'CREATE INDEX', 'CREATE TRIGGER'];
  const foundForbidden = forbidden.filter((token) => new RegExp(`^\\s*${token}`, 'im').test(sql));
  await check('S4: the migration changes no table, index, trigger or row', foundForbidden.length === 0, foundForbidden.join(', ') || undefined);

  // Live proof: pg_proc is the source of truth for a function's configured search path.
  const dbUrl = (process.env.DATABASE_URL || '').trim();
  if (!dbUrl) {
    blocked('DATABASE_URL is not set. pg_proc.proconfig verification for the 21 functions is BLOCKED.');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  assertLoopbackUrl(dbUrl, 'DATABASE_URL');

  const client = new pg.Client(buildPgConfig(dbUrl, process.env));
  try {
    await client.connect();
    const res = await client.query<{ proname: string; proconfig: string[] | null }>(
      `SELECT p.proname, p.proconfig
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = ANY($1::text[]) AND p.pronargs = 0`,
      [EXPECTED]
    );
    const found = new Map(res.rows.map((r) => [r.proname, r.proconfig]));
    const absent = EXPECTED.filter((name) => !found.has(name));
    const unhardened = EXPECTED.filter((name) => {
      const config = found.get(name);
      return config ? !config.some((entry) => /^search_path=.*\bpublic\b/.test(entry)) : false;
    });
    await check('S5: all 21 functions exist in the database', absent.length === 0, absent.join(', ') || undefined);
    await check(
      'S6: pg_proc.proconfig pins search_path to public for all 21',
      unhardened.length === 0,
      unhardened.join(', ') || undefined
    );

    const recorded = await client.query<{ version: string }>(
      `SELECT version FROM schema_migrations WHERE version LIKE '131%' LIMIT 1`
    ).catch(() => ({ rows: [] as Array<{ version: string }> }));
    await check(
      'S7: migration 131 is recorded in schema_migrations',
      recorded.rows.length > 0,
      recorded.rows[0]?.version ?? 'not recorded'
    );
  } finally {
    await client.end().catch(() => {});
  }

  const { exitCode } = summary();
  process.exit(exitCode);
}

run().catch((err) => {
  console.error('[verifyFunctionSearchPath1] Fatal error:', err);
  process.exit(1);
});
