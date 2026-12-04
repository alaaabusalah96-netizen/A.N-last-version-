/**
 * AN-DEFAULT-CHART-PG-1: real PostgreSQL proof that a newly created company gets the fixed-asset accounts 1600, 1650 and 5400
 * from the default chart, and seeding again creates no duplicates. Runs the real services as the non-superuser app role (DATABASE_URL);
 * only fixture rows that no service creates (companies, group, users) are inserted with the
 * migration role (MIGRATION_DATABASE_URL).
 */
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { closeAllExecutors } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { seedCompanyAccountingDefaults } from '../src/server/org/companyAccountingDefaults.js';
import { seedCompanyAccountingPeriods } from '../src/server/org/companyAccountingPeriods.js';

const uuid = () => globalThis.crypto.randomUUID();

async function main() {
  const adminUrl = process.env.MIGRATION_DATABASE_URL || '';
  const appUrl = process.env.DATABASE_URL || '';
  if (!adminUrl || !appUrl) { blocked('AN-DEFAULT-CHART-PG-1 needs MIGRATION_DATABASE_URL and DATABASE_URL'); process.exit(summary().exitCode); }

  const admin = new pg.Client(buildPgConfig(adminUrl, process.env));
  await admin.connect();
  const who = await admin.query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = (SELECT current_user)`);
  const appRole = new pg.Client(buildPgConfig(appUrl, process.env));
  await appRole.connect();
  const app = await appRole.query(`SELECT current_user AS u, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = (SELECT current_user)`);
  await appRole.end();
  await check('DCH-0 the code under test runs as a non-superuser without BYPASSRLS',
    app.rows[0].rolsuper === false && app.rows[0].rolbypassrls === false && app.rows[0].u !== who.rows[0]?.u, JSON.stringify(app.rows[0]));

  const tag = Date.now().toString(36);
  const A = uuid(); const actor = uuid();
  await admin.query(`INSERT INTO platform_users (id, username, password_hash, role) VALUES ($1, $2, 'x', 'user')`, [actor, `dch-${tag}`]);
  await admin.query(`INSERT INTO companies (id, code, name_ar, name_en) VALUES ($1, $2, $2, $2)`, [A, `TEST-DCH-${tag}`]);
  let first: any;
  await withTenantTransaction(A, async (tx) => {
    first = await seedCompanyAccountingDefaults(tx, A, actor);
  });
  const rows = async () => (await admin.query(`SELECT code, account_type, is_postable, is_active FROM accounts WHERE company_id = $1 AND code IN ('1600','1650','5400') ORDER BY code`, [A])).rows;
  const r1 = await rows();
  const byCode = Object.fromEntries(r1.map((r: any) => [r.code, r]));
  await check('DCH-1 a new company gets 1600 fixed assets (asset, postable, active)', byCode['1600']?.account_type === 'asset' && byCode['1600']?.is_postable === true && byCode['1600']?.is_active === true, JSON.stringify(byCode['1600']));
  await check('DCH-2 a new company gets 1650 accumulated depreciation (asset, postable, active)', byCode['1650']?.account_type === 'asset' && byCode['1650']?.is_postable === true && byCode['1650']?.is_active === true, JSON.stringify(byCode['1650']));
  await check('DCH-3 a new company gets 5400 depreciation expense (expense, postable, active)', byCode['5400']?.account_type === 'expense' && byCode['5400']?.is_postable === true && byCode['5400']?.is_active === true, JSON.stringify(byCode['5400']));
  const total1 = Number((await admin.query(`SELECT count(*)::int AS n FROM accounts WHERE company_id = $1`, [A])).rows[0].n);
  await check('DCH-4 the seed created the whole chart', first.createdCount === total1 && total1 > 0, JSON.stringify({ created: first.createdCount, total1 }));

  let second: any;
  await withTenantTransaction(A, async (tx) => { second = await seedCompanyAccountingDefaults(tx, A, actor); });
  const total2 = Number((await admin.query(`SELECT count(*)::int AS n FROM accounts WHERE company_id = $1`, [A])).rows[0].n);
  const dup = await admin.query(`SELECT code, count(*)::int AS n FROM accounts WHERE company_id = $1 GROUP BY code HAVING count(*) > 1`, [A]);
  await check('DCH-5 seeding again creates nothing and no code is duplicated', second.createdCount === 0 && total2 === total1 && dup.rows.length === 0, JSON.stringify({ second: second.createdCount, total1, total2, dup: dup.rows }));

  await admin.end();
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
