import 'dotenv/config';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';

/**
 * Migration 115: every guard function pins search_path with pg_temp last, so a temporary table
 * named like a real table cannot shadow the table a guard reads.
 * Runs on a real PostgreSQL inside one transaction that is always rolled back.
 */
const GUARDS = [
  'audit_logs_block_mutation',
  'fn_guard_purch_price_variance_exceptions',
  'trg_fn_config_registry_immutability',
  'trg_fn_journal_entries_immutability',
  'trg_fn_journal_lines_immutability',
  'trg_fn_purch_return_lines_posted_guard',
  'trg_fn_purch_supplier_invoice_lines_posted_guard',
  'trg_fn_purch_supplier_invoice_qty_guard',
  'trg_fn_sales_delivery_lines_posted_guard',
  'trg_fn_sales_invoice_lines_posted_guard',
  'trg_fn_sales_return_lines_posted_guard',
];
const C = 'bbbbbbbb-0000-4000-8000-000000000001';
const A1 = 'bbbbbbbb-0000-4000-8000-0000000000a1';
const A2 = 'bbbbbbbb-0000-4000-8000-0000000000a2';
const E = 'bbbbbbbb-0000-4000-8000-0000000000e1';

async function updateLineRejected(client: pg.Client, sp: string): Promise<boolean> {
  await client.query(`SAVEPOINT ${sp}`);
  try {
    await client.query(`UPDATE journal_lines SET debit = 99 WHERE entry_id = $1 AND debit = 10`, [E]);
    await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
    return false;
  } catch (err: any) {
    await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
    return String(err?.message || '').includes('CANNOT_MODIFY_POSTED_LINES');
  }
}

async function main() {
  const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) {
    blocked('115 search_path shadowing proof', 'no MIGRATION_DATABASE_URL / DATABASE_URL');
    summary();
    return;
  }
  const client = new pg.Client(buildPgConfig(url, process.env));
  await client.connect();
  try {
    const cfg = await client.query(
      `SELECT proname, proconfig FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = ANY($1::text[])`,
      [GUARDS]
    );
    await check('115-1: all 11 guard functions exist', cfg.rows.length === GUARDS.length, `found ${cfg.rows.length}`);
    for (const r of cfg.rows) {
      const sp = (r.proconfig || []).find((x: string) => x.startsWith('search_path=')) || '';
      const parts = sp.replace('search_path=', '').split(',').map((s: string) => s.trim());
      await check(`115-2: ${r.proname} pins search_path with pg_temp last`, parts.length >= 2 && parts[parts.length - 1] === 'pg_temp', sp);
    }

    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [C]);
    await client.query(`INSERT INTO companies (id, code, name_ar) VALUES ($1, 'SHDW115', 'shadow proof')`, [C]);
    await client.query(
      `INSERT INTO accounts (id, company_id, code, name_ar, account_type) VALUES ($1,$3,'1','a','asset'), ($2,$3,'2','b','liability')`,
      [A1, A2, C]
    );
    await client.query(`INSERT INTO journal_entries (id, company_id, entry_date, status) VALUES ($1,$2,CURRENT_DATE,'draft')`, [E, C]);
    await client.query(
      `INSERT INTO journal_lines (company_id, entry_id, account_id, debit, credit) VALUES ($1,$2,$3,10,0), ($1,$2,$4,0,10)`,
      [C, E, A1, A2]
    );
    await client.query(`UPDATE journal_entries SET status = 'posted', posted_at = now() WHERE id = $1`, [E]);

    await check('115-3 control: editing a line of a posted entry is refused', await updateLineRejected(client, 'ctl'));

    await client.query(`CREATE TEMP TABLE journal_entries (id uuid, status varchar(20))`);
    await client.query(`INSERT INTO pg_temp.journal_entries VALUES ($1, 'draft')`, [E]);
    await check(
      '115-4 exploit: a temp table named journal_entries (status draft) does not unlock the posted line',
      await updateLineRejected(client, 'shadow')
    );

    // Proof the test can fail: with the pre-115 setting (pg_temp implicitly first) the same exploit succeeds.
    await client.query(`ALTER FUNCTION public.trg_fn_journal_lines_immutability() RESET search_path`);
    const oldBehaviourRejected = await updateLineRejected(client, 'old');
    await check('115-5 sensitivity: without the pin the shadow table DOES bypass the guard (so 115-4 is meaningful)', oldBehaviourRejected === false);
  } finally {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    await client.end();
  }
  summary();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
