/**
 * AN-GT-UPDATE-GUARD-PG-1: real PostgreSQL proof of migration 138. Every UPDATE runs as the
 * non-superuser app role (DATABASE_URL, no BYPASSRLS) inside a tenant transaction, once per company
 * context. Fixture rows are inserted with the migration role (MIGRATION_DATABASE_URL).
 */
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';

const uuid = () => globalThis.crypto.randomUUID();

async function main() {
  const adminUrl = process.env.MIGRATION_DATABASE_URL || '';
  const appUrl = process.env.DATABASE_URL || '';
  if (!adminUrl || !appUrl) { blocked('AN-GT-UPDATE-GUARD-PG-1 needs MIGRATION_DATABASE_URL and DATABASE_URL'); process.exit(summary().exitCode); }
  const admin = new pg.Client(buildPgConfig(adminUrl, process.env));
  await admin.connect();
  const app = new pg.Client(buildPgConfig(appUrl, process.env));
  await app.connect();
  const role = (await app.query(`SELECT current_user AS u, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`)).rows[0];
  await check('UG-0 updates run as a non-superuser without BYPASSRLS', role.rolsuper === false && role.rolbypassrls === false, JSON.stringify(role));

  const tag = Date.now().toString(36);
  const [A, B, C, group] = [uuid(), uuid(), uuid(), uuid()];
  for (const [id, code] of [[A, 'A'], [B, 'B'], [C, 'C']]) {
    await admin.query(`INSERT INTO companies (id, code, name_ar, name_en) VALUES ($1, $2, $2, $2)`, [id, `TEST-UG${code}-${tag}`]);
  }
  await admin.query(`INSERT INTO company_groups (id, code, name_ar) VALUES ($1, $2, $2)`, [group, `TEST-UGG-${tag}`]);
  for (const c of [A, B]) await admin.query(`INSERT INTO company_group_members (group_id, company_id) VALUES ($1, $2)`, [group, c]);

  let n = 0;
  const mk = async () => {
    const id = uuid(); const line = uuid(); n++;
    await admin.query(
      `INSERT INTO group_transfers (id, group_id, from_company_id, to_company_id, from_warehouse_id, status, from_currency, to_currency, reference)
       VALUES ($1, $2, $3, $4, $5, 'shipped', 'EGP', 'EGP', $6)`, [id, group, A, B, uuid(), `UG-${tag}-${n}`]);
    await admin.query(
      `INSERT INTO group_transfer_lines (id, transfer_id, from_item_id, to_item_id, item_code, qty_shipped, unit_cost, total_cost, ship_journal_id)
       VALUES ($1, $2, $3, $4, 'IT', 10, 25, 250, $5)`, [line, id, uuid(), uuid(), uuid()]);
    return { id, line };
  };
  // Run one statement as the app role in a tenant transaction; returns rowCount or the error message.
  const run = async (tenant: string, sql: string, params: any[]): Promise<{ ok: boolean; rows: number; err?: string }> => {
    await app.query('BEGIN');
    try {
      await app.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenant]);
      const r = await app.query(sql, params);
      await app.query('COMMIT');
      return { ok: true, rows: r.rowCount ?? 0 };
    } catch (e: any) {
      await app.query('ROLLBACK');
      return { ok: false, rows: 0, err: e.message };
    }
  };
  const rejected = (r: { ok: boolean; rows: number }) => !r.ok;
  const H = (cols: string, id: string) => [`UPDATE group_transfers SET ${cols} WHERE id = $1`, [id]] as [string, any[]];
  const L = (cols: string, id: string) => [`UPDATE group_transfer_lines SET ${cols} WHERE id = $1`, [id]] as [string, any[]];

  // Identity and financial columns, from both company contexts.
  const t1 = await mk();
  for (const [who, tenant] of [['sender', A], ['receiver', B]] as const) {
    for (const col of ['from_company_id = $2', 'to_company_id = $2', 'reference = $2', 'fx_rate = 2', 'memo = $2', 'from_currency = $2']) {
      const [sql, p] = H(col, t1.id);
      const r = await run(tenant, sql, col.includes('$2') ? [...p, col.startsWith('from_company') || col.startsWith('to_company') ? C : 'X'] : p);
      await check(`UG-1 ${who} cannot change header column (${col.split(' ')[0]})`, rejected(r), r.err || `rows=${r.rows}`);
    }
    for (const col of ['qty_shipped = 99', 'unit_cost = 1', 'total_cost = 1', `ship_journal_id = '${uuid()}'`, `to_item_id = '${uuid()}'`, `item_code = 'ZZ'`]) {
      const [sql, p] = L(col, t1.line);
      const r = await run(tenant, sql, [...p]);
      await check(`UG-2 ${who} cannot change line column (${col.split(' ')[0]})`, rejected(r), r.err || `rows=${r.rows}`);
    }
  }
  // Wrong party for the transition.
  const t2 = await mk();
  let r = await run(A, ...H(`status = 'received', to_warehouse_id = '${uuid()}', received_by = '${uuid()}', received_at = now()`, t2.id));
  await check('UG-3 the sender cannot book a receipt', rejected(r), r.err || `rows=${r.rows}`);
  r = await run(B, ...H(`status = 'canceled', canceled_by = '${uuid()}', canceled_at = now()`, t2.id));
  await check('UG-4 the receiver cannot cancel', rejected(r), r.err || `rows=${r.rows}`);
  r = await run(A, ...L(`qty_received = 10, received_unit_cost = 25`, t2.line));
  await check('UG-5 the sender cannot book a line receipt', rejected(r), r.err || `rows=${r.rows}`);
  r = await run(C, ...H(`status = 'canceled'`, t2.id));
  await check('UG-6 a third company updates no row (RLS)', r.ok && r.rows === 0, r.err || `rows=${r.rows}`);
  // Legitimate receipt: line first, then header, by the receiver.
  r = await run(B, ...L(`qty_received = 10, received_unit_cost = 25, receive_journal_id = '${uuid()}'`, t2.line));
  const rl = r;
  r = await run(B, ...H(`status = 'received', to_warehouse_id = '${uuid()}', received_by = '${uuid()}', received_at = now()`, t2.id));
  await check('UG-7 the receiver can still book a receipt (line, then header)', rl.ok && rl.rows === 1 && r.ok && r.rows === 1, JSON.stringify({ rl, r }));
  // A received transfer is final.
  r = await run(B, ...H(`memo = 'late edit'`, t2.id));
  await check('UG-8 a received transfer cannot be edited', rejected(r), r.err || `rows=${r.rows}`);
  r = await run(A, ...H(`status = 'canceled', canceled_by = '${uuid()}', canceled_at = now()`, t2.id));
  await check('UG-9 a received transfer cannot be canceled', rejected(r), r.err || `rows=${r.rows}`);
  r = await run(B, ...L(`qty_received = 1`, t2.line));
  await check('UG-10 a received line cannot be changed again', rejected(r), r.err || `rows=${r.rows}`);
  // Legitimate cancel.
  const t3 = await mk();
  r = await run(A, ...H(`status = 'canceled', canceled_by = '${uuid()}', canceled_at = now()`, t3.id));
  await check('UG-11 the sender can still cancel a shipped transfer', r.ok && r.rows === 1, r.err || `rows=${r.rows}`);
  r = await run(A, ...H(`status = 'shipped'`, t3.id));
  await check('UG-12 a canceled transfer cannot be re-opened', rejected(r), r.err || `rows=${r.rows}`);
  // A cancel must not smuggle receipt columns, a receipt must not smuggle cancel columns.
  const t4 = await mk();
  r = await run(A, ...H(`status = 'canceled', canceled_by = '${uuid()}', canceled_at = now(), received_by = '${uuid()}'`, t4.id));
  await check('UG-13 a cancel cannot set receipt columns', rejected(r), r.err || `rows=${r.rows}`);

  await app.end(); await admin.end();
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
