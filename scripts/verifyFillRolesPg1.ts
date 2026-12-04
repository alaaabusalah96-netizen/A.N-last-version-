/**
 * AN-FILL-ROLES-PG-1: real PostgreSQL proof of migration 140: a settings row for companies with a chart, NULL roles filled only by
 * conventional code + right type, a non-NULL role never changed on a non-test company, a wrong-type role reset only on test companies,
 * companies without accounts untouched, re-runnable. Runs the file as the migration role. Removes the fixture rows it created.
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
  if (!adminUrl || !process.env.DATABASE_URL) { blocked('AN-FILL-ROLES-PG-1 needs MIGRATION_DATABASE_URL and DATABASE_URL'); process.exit(summary().exitCode); }
  const admin = new pg.Client(buildPgConfig(adminUrl, process.env));
  await admin.connect();
  const sql = fs.readFileSync(path.resolve('database/migrations/140_fill_missing_company_settings_roles.sql'), 'utf8');
  const tag = Date.now().toString(36);
  const NOROW = uuid(); const REAL = uuid(); const TESTC = uuid(); const EMPTY = uuid();
  const codes: Record<string, string> = { [NOROW]: `FRL-NOROW-${tag}`, [REAL]: `FRL-REAL-${tag}`, [TESTC]: `TEST-FRL-${tag}`, [EMPTY]: `FRL-EMPTY-${tag}` };
  for (const id of Object.keys(codes)) await admin.query(`INSERT INTO companies (id, code, name_ar, name_en) VALUES ($1, $2, $2, $2)`, [id, codes[id]]);
  const ids: Record<string, Record<string, string>> = {};
  for (const c of [NOROW, REAL, TESTC]) {
    ids[c] = {};
    await withTenantTransaction(c, async (tx) => {
      for (const [code, type] of [['1200', 'asset'], ['4100', 'revenue'], ['4200', 'revenue'], ['5100', 'expense']]) {
        const r = await tx.query(`INSERT INTO accounts (company_id, code, name_ar, account_type, is_postable) VALUES ($1, $2, $2, $3, true) RETURNING id`, [c, code, type]);
        ids[c][code] = (r.rows[0] as any).id;
      }
    });
  }
  // REAL: sales revenue already set to a (wrong type) asset account on purpose, receivable NULL; TESTC: same wrong-type role.
  const wrongReal = ids[REAL]['1200']; const wrongTest = ids[TESTC]['1200'];
  await withTenantTransaction(REAL, async (tx) => { await tx.query(`INSERT INTO company_settings (company_id, sales_revenue_account_id) VALUES ($1, $2)`, [REAL, wrongReal]); });
  await withTenantTransaction(TESTC, async (tx) => { await tx.query(`INSERT INTO company_settings (company_id, sales_revenue_account_id) VALUES ($1, $2)`, [TESTC, wrongTest]); });
  const row = async (c: string) => (await withTenantTransaction(c, async (tx) => (await tx.query(`SELECT * FROM company_settings WHERE company_id = $1`, [c])).rows[0] as any));

  await admin.query(sql);
  const n = await row(NOROW);
  await check('FRL-1 a company with accounts and no settings row gets a row with receivable, sales revenue, returns and expense roles filled by code and type',
    !!n && n.accounts_receivable_account_id === ids[NOROW]['1200'] && n.sales_revenue_account_id === ids[NOROW]['4100'] && n.sales_returns_account_id === ids[NOROW]['4200'] && n.operating_expense_account_id === ids[NOROW]['5100'], JSON.stringify(n));
  const e = (await admin.query(`SELECT count(*)::int n FROM company_settings WHERE company_id = $1`, [EMPTY])).rows[0].n;
  await check('FRL-2 a company without accounts gets no settings row', e === 0);
  const r = await row(REAL);
  await check('FRL-3 a NULL role on a non-test company is filled (receivable)', r.accounts_receivable_account_id === ids[REAL]['1200']);
  await check('FRL-4 a non-NULL role on a non-test company is never changed, even when it has the wrong type', r.sales_revenue_account_id === wrongReal, JSON.stringify(r.sales_revenue_account_id));
  const t = await row(TESTC);
  await check('FRL-5 on a test company a wrong-type role is reset and refilled with the right account', t.sales_revenue_account_id === ids[TESTC]['4100'], JSON.stringify(t.sales_revenue_account_id));
  await check('FRL-6 a role with no matching account stays NULL (no guessing)', n.cogs_account_id === null && n.vat_payable_account_id === null);
  const before = JSON.stringify([await row(NOROW), await row(REAL), await row(TESTC)]);
  await admin.query(sql);
  await check('FRL-7 a second run changes nothing', before === JSON.stringify([await row(NOROW), await row(REAL), await row(TESTC)]));

  for (const c of Object.keys(codes)) {
    await admin.query(`DELETE FROM company_settings WHERE company_id = $1`, [c]);
    await withTenantTransaction(c, async (tx) => { await tx.query(`DELETE FROM accounts WHERE company_id = $1`, [c]); });
    await admin.query(`DELETE FROM companies WHERE id = $1`, [c]);
  }
  const left = (await admin.query(`SELECT count(*)::int n FROM companies WHERE code LIKE $1`, [`%FRL-%${tag}`])).rows[0].n;
  await check('FRL-8 the test removed every fixture company it created', left === 0, String(left));

  await admin.end();
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
