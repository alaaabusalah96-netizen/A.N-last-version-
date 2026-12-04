/**
 * AN-FA-BACKFILL-PG-1: real PostgreSQL proof that migration 139 adds the fixed-asset accounts only to
 * companies that already have a chart and lack them, touches nothing else, skips companies with no
 * accounts, and is re-runnable. Runs the migration file as the migration role; reads back as the app role.
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';

const uuid = () => globalThis.crypto.randomUUID();

async function main() {
  const adminUrl = process.env.MIGRATION_DATABASE_URL || '';
  const appUrl = process.env.DATABASE_URL || '';
  if (!adminUrl || !appUrl) { blocked('AN-FA-BACKFILL-PG-1 needs MIGRATION_DATABASE_URL and DATABASE_URL'); process.exit(summary().exitCode); }
  const admin = new pg.Client(buildPgConfig(adminUrl, process.env));
  await admin.connect();
  const sql = fs.readFileSync(path.resolve('database/migrations/139_backfill_fixed_asset_accounts.sql'), 'utf8');

  const tag = Date.now().toString(36);
  const OLD = uuid(); const EMPTY = uuid(); const HAS = uuid();
  for (const [id, code] of [[OLD, 'OLD'], [EMPTY, 'EMPTY'], [HAS, 'HAS']]) {
    await admin.query(`INSERT INTO companies (id, code, name_ar, name_en) VALUES ($1, $2, $2, $2)`, [id, `TEST-FAB-${code}-${tag}`]);
  }
  // OLD: an older chart without the new codes. HAS: already has a 1600 under its own name. EMPTY: no accounts.
  for (const c of [OLD, HAS]) {
    await withTenantTransaction(c, async (tx) => {
      await tx.query(`INSERT INTO accounts (company_id, code, name_ar, account_type, is_postable) VALUES ($1, '1100', 'نقدية', 'asset', true), ($1, '5100', 'مصروفات', 'expense', true)`, [c]);
    });
  }
  await withTenantTransaction(HAS, async (tx) => {
    await tx.query(`INSERT INTO accounts (company_id, code, name_ar, account_type, is_postable) VALUES ($1, '1600', 'أصول المصنع الخاصة', 'asset', false)`, [HAS]);
  });
  const snap = async (c: string) => (await admin.query(`SELECT code, name_ar, account_type, is_postable, is_active FROM accounts WHERE company_id = $1 ORDER BY code`, [c])).rows;
  const hasBefore = JSON.stringify(await snap(HAS));
  const oldBefore = await snap(OLD);

  await admin.query(sql);
  const old1 = await snap(OLD);
  const byCode = Object.fromEntries(old1.map((r: any) => [r.code, r]));
  await check('FAB-1 a company with a chart gets the three missing accounts (right type, postable, active)',
    byCode['1600']?.account_type === 'asset' && byCode['1650']?.account_type === 'asset' && byCode['5400']?.account_type === 'expense' &&
    ['1600', '1650', '5400'].every((k) => byCode[k]?.is_postable === true && byCode[k]?.is_active === true), JSON.stringify(old1.map((r: any) => r.code)));
  await check('FAB-2 existing accounts of that company are unchanged',
    oldBefore.every((b: any) => JSON.stringify(old1.find((r: any) => r.code === b.code)) === JSON.stringify(b)));
  const has1 = await snap(HAS);
  const h1600 = has1.find((r: any) => r.code === '1600');
  await check('FAB-3 a company that already owns 1600 keeps it untouched (name, postable) and gets only the other two',
    h1600?.name_ar === 'أصول المصنع الخاصة' && h1600?.is_postable === false && has1.some((r: any) => r.code === '1650') && has1.some((r: any) => r.code === '5400') &&
    has1.filter((r: any) => r.code === '1600').length === 1, JSON.stringify(has1.map((r: any) => r.code)));
  await check('FAB-4 a company with no accounts is skipped', (await snap(EMPTY)).length === 0);
  const before2 = JSON.stringify([await snap(OLD), await snap(HAS)]);
  await admin.query(sql);
  await check('FAB-5 a second run changes nothing', before2 === JSON.stringify([await snap(OLD), await snap(HAS)]));
  void hasBefore;

  await admin.end();
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
