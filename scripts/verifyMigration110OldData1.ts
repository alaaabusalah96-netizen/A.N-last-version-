import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { runMigrations } from '../src/server/db/migrationRunner.js';

// Migration 110 (sales document integrity constraints) tried on a copy of a realistic OLD database:
// the schema as it was after migration 109, with valid rows plus every kind of row that could block a new constraint.
//   - clean old data: 110 applies and every valid row is still there
//   - each blocker (valid_until before doc_date, two orders for one quotation, one invoice on two documents,
//     an invoice reference to nothing, a line for a missing item): 110 refuses with a clear constraint error and changes nothing
//   - after the reported rows are repaired (links cleared or dates fixed, never valid rows deleted) 110 applies
// Works only on throw-away databases it creates itself on the local server.
const SQL_110 = fs.readFileSync(path.resolve('database/migrations/110_sales_documents_integrity.sql'), 'utf8');
const base = process.env.MIGRATION_DATABASE_URL || '';

const withDb = (name: string) => { const u = new URL(base); u.pathname = `/${name}`; return u.toString(); };
const client = (url: string) => new pg.Client(buildPgConfig(url, process.env));

async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('REFUSED: NODE_ENV=test only'); process.exit(1); }
  if (!base || !['localhost', '127.0.0.1', '::1'].includes(new URL(base).hostname)) {
    blocked('MIGRATION_DATABASE_URL missing or not loopback. Migration 110 old-data proof is BLOCKED.');
    process.exit(summary().exitCode);
  }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const tpl = `mig110_tpl_${sfx}`;
  const created: string[] = [];
  const admin = client(base); await admin.connect();
  const mk = async (name: string, template?: string) => { await admin.query(`CREATE DATABASE "${name}"${template ? ` TEMPLATE "${template}"` : ''}`); created.push(name); };

  // 1) the old schema: every migration up to 109
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mig110-'));
  fs.mkdirSync(path.join(work, 'database', 'migrations'), { recursive: true });
  for (const f of fs.readdirSync(path.resolve('database/migrations')).filter((x) => x.endsWith('.sql')).sort()) {
    if (parseInt(f.slice(0, 3), 10) <= 109) fs.copyFileSync(path.resolve('database/migrations', f), path.join(work, 'database', 'migrations', f));
  }
  await mk(tpl);
  const cwd = process.cwd();
  process.env.MIGRATION_DATABASE_URL = withDb(tpl);
  process.chdir(work);
  try { await runMigrations(); } finally { process.chdir(cwd); process.env.MIGRATION_DATABASE_URL = base; }

  // 2) valid old data
  const t = client(withDb(tpl)); await t.connect();
  const one = async (sql: string, p: any[] = []) => (await t.query(sql, p)).rows[0];
  const co = (await one(`INSERT INTO companies (code, name_ar) VALUES ($1, 'شركة قديمة') RETURNING id`, [`OLD${sfx}`])).id;
  const cust = (await one(`INSERT INTO sales_customers (company_id, code, name_ar) VALUES ($1, 'C1', 'عميل') RETURNING id`, [co])).id;
  const item = (await one(`INSERT INTO inv_items (company_id, code, name_ar) VALUES ($1, 'I1', 'صنف') RETURNING id`, [co])).id;
  const inv1 = (await one(`INSERT INTO sales_invoices (company_id, customer_id) VALUES ($1, $2) RETURNING id`, [co, cust])).id;
  const doc = async (type: string, no: string, extra: { source?: string | null; invoice?: string | null; date?: string; until?: string | null } = {}) => (await one(
    `INSERT INTO sales_documents (company_id, customer_id, doc_no, doc_type, status, doc_date, valid_until, source_id, invoice_id) VALUES ($1, $2, $3, $4, 'draft', $5::date, $6::date, $7, $8) RETURNING id`,
    [co, cust, no, type, extra.date || '2026-01-10', extra.until === undefined ? '2026-02-10' : extra.until, extra.source ?? null, extra.invoice ?? null])).id;
  const line = (docId: string, itemId: string, n = 1) => t.query(`INSERT INTO sales_document_lines (company_id, document_id, line_no, item_id, qty, unit_price) VALUES ($1, $2, $3, $4, 1, 10)`, [co, docId, n, itemId]);
  const q1 = await doc('quotation', 'QUO-1'); await line(q1, item);
  const q2 = await doc('quotation', 'QUO-2', { until: null }); await line(q2, item);
  const o1 = await doc('order', 'SO-1', { source: q1, invoice: inv1 }); await line(o1, item);
  await t.end();
  const counts = async (db: string) => { const c = client(withDb(db)); await c.connect(); const r = await c.query(`SELECT (SELECT count(*)::int FROM sales_documents) d, (SELECT count(*)::int FROM sales_document_lines) l`); await c.end(); return `${r.rows[0].d}/${r.rows[0].l}`; };
  const constraintsOn = async (db: string) => { const c = client(withDb(db)); await c.connect(); const r = await c.query(`SELECT (SELECT count(*)::int FROM pg_constraint WHERE conname IN ('fk_sales_document_lines_item','fk_sales_documents_invoice','ck_sales_documents_valid_until')) k, (SELECT count(*)::int FROM pg_indexes WHERE indexname IN ('uq_sales_documents_order_per_quotation','uq_sales_documents_invoice')) i`); await c.end(); return `${r.rows[0].k}/${r.rows[0].i}`; };
  const apply = async (db: string): Promise<string | null> => { const c = client(withDb(db)); await c.connect(); try { await c.query(SQL_110); return null; } catch (e: any) { return `${e.code}: ${e.constraint || ''} ${e.message}`; } finally { await c.end(); } };
  const run = async (db: string, sql: string) => { const c = client(withDb(db)); await c.connect(); await c.query(sql, []); await c.end(); };

  // 3) clean data
  const clean = `mig110_clean_${sfx}`; await mk(clean, tpl);
  const beforeClean = await counts(clean);
  const errClean = await apply(clean);
  await check('M1: on valid old data 110 applies', errClean === null, String(errClean));
  await check('M2: every valid document and line is still there (3 documents, 3 lines)', beforeClean === '3/3' && (await counts(clean)) === '3/3', `${beforeClean} -> ${await counts(clean)}`);
  await check('M3: the 3 constraints and 2 unique indexes exist afterwards', (await constraintsOn(clean)) === '3/2', await constraintsOn(clean));
  await check('M4: applying 110 a second time is harmless (idempotent)', (await apply(clean)) === null);

  // 4) every blocker: refused clearly, nothing half applied, then repaired without deleting valid rows
  const cases: Array<{ id: string; label: string; defect: string; code: string; repair: string }> = [
    { id: 'M5', label: 'a quotation whose valid_until is before its date', code: '23514',
      defect: `INSERT INTO sales_documents (company_id, customer_id, doc_no, doc_type, status, doc_date, valid_until) SELECT company_id, customer_id, 'QUO-BAD', 'quotation', 'draft', '2026-03-10', '2026-03-01' FROM sales_documents LIMIT 1`,
      repair: `UPDATE sales_documents SET valid_until = doc_date WHERE valid_until < doc_date` },
    { id: 'M6', label: 'two orders created from one quotation', code: '23505',
      defect: `INSERT INTO sales_documents (company_id, customer_id, doc_no, doc_type, status, doc_date, source_id) SELECT company_id, customer_id, 'SO-DUP', 'order', 'open', '2026-01-12', source_id FROM sales_documents WHERE doc_type = 'order' LIMIT 1`,
      repair: `UPDATE sales_documents d SET source_id = NULL WHERE doc_type = 'order' AND source_id IS NOT NULL AND id <> (SELECT x.id FROM sales_documents x WHERE x.company_id = d.company_id AND x.doc_type = 'order' AND x.source_id = d.source_id ORDER BY x.created_at, x.id LIMIT 1)` },
    { id: 'M7', label: 'one invoice referenced by two documents', code: '23505',
      defect: `INSERT INTO sales_documents (company_id, customer_id, doc_no, doc_type, status, doc_date, invoice_id) SELECT company_id, customer_id, 'SO-INV2', 'order', 'invoiced', '2026-01-13', invoice_id FROM sales_documents WHERE invoice_id IS NOT NULL LIMIT 1`,
      repair: `UPDATE sales_documents d SET invoice_id = NULL WHERE invoice_id IS NOT NULL AND id <> (SELECT x.id FROM sales_documents x WHERE x.company_id = d.company_id AND x.invoice_id = d.invoice_id ORDER BY x.created_at, x.id LIMIT 1)` },
    { id: 'M8', label: 'a document pointing to an invoice that does not exist', code: '23503',
      defect: `UPDATE sales_documents SET invoice_id = gen_random_uuid() WHERE doc_no = 'QUO-2'`,
      repair: `UPDATE sales_documents d SET invoice_id = NULL WHERE invoice_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sales_invoices i WHERE i.company_id = d.company_id AND i.id = d.invoice_id)` },
    { id: 'M9', label: 'a line for an item that does not exist', code: '23503',
      defect: `INSERT INTO sales_document_lines (company_id, document_id, line_no, item_id, qty, unit_price) SELECT company_id, id, 9, gen_random_uuid(), 1, 1 FROM sales_documents WHERE doc_no = 'QUO-1'`,
      repair: `DELETE FROM sales_document_lines l WHERE NOT EXISTS (SELECT 1 FROM inv_items i WHERE i.company_id = l.company_id AND i.id = l.item_id)` },
  ];
  for (const c of cases) {
    const db = `mig110_${c.id.toLowerCase()}_${sfx}`; await mk(db, tpl);
    await run(db, c.defect);
    const before = await counts(db);
    const err = await apply(db);
    await check(`${c.id}a: ${c.label} -> 110 is refused with error ${c.code} naming the constraint`, !!err && err.startsWith(c.code), String(err));
    await check(`${c.id}b: the refused run changed nothing it should not (no row lost, and no constraint or index of 110 is left half-added)`, (await counts(db)) === before && (await constraintsOn(db)) === '0/0', `${before} / ${await constraintsOn(db)}`);
    await run(db, c.repair);
    const errAfter = await apply(db);
    await check(`${c.id}c: after repairing only the bad rows 110 applies`, errAfter === null, String(errAfter));
    const after = await counts(db);
    const lost = c.id === 'M9' ? after === '3/3' : after === before;
    await check(`${c.id}d: no valid row was deleted by the repair (${before} -> ${after})`, lost, after);
  }
  await admin.query('SELECT 1');
  for (const d of created.reverse()) { try { await admin.query(`DROP DATABASE IF EXISTS "${d}" WITH (FORCE)`); } catch { /* best effort cleanup */ } }
  await admin.end();
  fs.rmSync(work, { recursive: true, force: true });
  console.log('[verify:migration-110-old-data] done');
  process.exit(summary().exitCode);
}
main().catch((e) => { console.error(e); process.exit(1); });
