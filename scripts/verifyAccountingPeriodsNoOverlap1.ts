import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';

console.log('=== VERIFYING MIGRATION 120: ACCOUNTING PERIODS CANNOT OVERLAP (PG) ===\n');

async function run() {
  const rootDir = process.cwd();
  const batterySrc = fs.readFileSync(path.join(rootDir, 'scripts/runFoundationBattery.ts'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  await check(
    'S0: verifyAccountingPeriodsNoOverlap1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifyAccountingPeriodsNoOverlap1.ts') &&
      pkgJson?.scripts?.['test:accounting-periods-no-overlap-1'] === 'tsx scripts/verifyAccountingPeriodsNoOverlap1.ts'
  );

  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) {
    blocked('MIGRATION_DATABASE_URL not set - live PG branch skipped');
    const { exitCode } = summary();
    process.exit(exitCode);
    return;
  }
  const host = new URL(url).hostname;
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
    throw new Error(`MIGRATION_DATABASE_URL host '${host}' is not loopback. Refusing test run.`);
  }

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');
    const sfx = Date.now().toString(36);
    const c1 = (await client.query(
      `INSERT INTO companies (code, name_ar) VALUES ($1, 'اختبار تداخل 1') RETURNING id`, [`NOV1-${sfx}`]
    )).rows[0].id;
    const c2 = (await client.query(
      `INSERT INTO companies (code, name_ar) VALUES ($1, 'اختبار تداخل 2') RETURNING id`, [`NOV2-${sfx}`]
    )).rows[0].id;
    const ins = (c: string, code: string, s: string, e: string) =>
      client.query(`INSERT INTO accounting_periods (company_id, code, start_date, end_date) VALUES ($1,$2,$3,$4)`, [c, code, s, e]);

    await ins(c1, '2026-11-EXC', '2026-11-01', '2026-11-30');

    const tryOverlap = async (code: string, s: string, e: string) => {
      await client.query('SAVEPOINT sp');
      try {
        await ins(c1, code, s, e);
        await client.query('RELEASE SAVEPOINT sp');
        return null;
      } catch (err: any) {
        await client.query('ROLLBACK TO SAVEPOINT sp');
        return err?.code as string;
      }
    };

    // The exact production case: same range, different code (ON CONFLICT on code does not catch it).
    await check('S1: same range with a different code is rejected (exclusion_violation 23P01)', (await tryOverlap('2026-11', '2026-11-01', '2026-11-30')) === '23P01');
    await check('S2: partially overlapping range is rejected', (await tryOverlap('X-PART', '2026-11-15', '2026-12-15')) === '23P01');
    await check('S3: a range that contains the existing one is rejected', (await tryOverlap('X-WIDE', '2026-01-01', '2026-12-31')) === '23P01');
    await check('S4: adjacent non-overlapping months are accepted', (await tryOverlap('2026-12', '2026-12-01', '2026-12-31')) === null && (await tryOverlap('2026-10', '2026-10-01', '2026-10-31')) === null);
    await ins(c2, '2026-11', '2026-11-01', '2026-11-30');
    await check('S5: the same range for another company is accepted', true);

    // Migration 119 shape: a company whose only period has another code must not get a second overlapping November.
    const r = await client.query(
      `SELECT count(*)::int AS n FROM accounting_periods WHERE company_id = $1 AND start_date <= '2026-11-30' AND end_date >= '2026-11-01'`, [c1]);
    await check('S6: company still has exactly one period covering the contested month', r.rows[0].n === 1);

    const mig = fs.readFileSync(path.join(rootDir, 'database/migrations/120_accounting_periods_no_overlap.sql'), 'utf8');
    await check('S7: migration 120 is additive (no DROP/DELETE/UPDATE) and idempotent', !/\b(DROP\s+TABLE|DELETE\s+FROM|UPDATE\s+accounting_periods)\b/i.test(mig) && /IF NOT EXISTS/i.test(mig));
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
  const { exitCode } = summary();
  process.exit(exitCode);
}

run().catch((e) => { console.error(e); process.exit(1); });
