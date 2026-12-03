import { check, summary } from './lib/testkit.js';
import fs from 'node:fs';
import pg from 'pg';
import { buildPgConfig } from '../src/server/db/connection.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';

async function main() {
  const sql = fs.readFileSync('database/migrations/129_force_rls_company_group_members.sql', 'utf8');
  check('RLS-1 migration 129 forces row level security on company_group_members', /ALTER TABLE company_group_members FORCE ROW LEVEL SECURITY/.test(sql), sql.trim().split('\n').pop() || '');

  const ex = await getDefaultExecutor();
  if (!ex) { check('RLS-2 live check', false, 'no executor'); process.exit(summary().exitCode); }
  const q = () => ex.query<any>(
    `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relname = 'company_group_members' AND n.nspname = 'public'`
  ).then((r) => r.rows[0]);
  const before = await q();
  if (!before) { check('RLS-2 table exists', false, 'company_group_members not found'); await closeAllExecutors(); process.exit(summary().exitCode); }
  if (!before.forced) {
    // ALTER TABLE needs the owner: apply it with the migration role, exactly as the migration runner would.
    const adminUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL || '';
    const c = new pg.Client(buildPgConfig(adminUrl, process.env));
    await c.connect();
    try { await c.query(sql); } finally { await c.end(); }
  }
  const after = await q();
  check('RLS-2 company_group_members has RLS enabled and now forced', after?.rls === true && after?.forced === true, JSON.stringify({ before, after }));
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main();
