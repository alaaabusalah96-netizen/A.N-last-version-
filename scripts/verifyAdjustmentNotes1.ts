import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';

console.log('=== VERIFYING MIGRATION 121: INVOICE ADJUSTMENT NOTES (PG) ===\n');

async function run() {
  const rootDir = process.cwd();
  const batterySrc = fs.readFileSync(path.join(rootDir, 'scripts/runFoundationBattery.ts'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  await check(
    'S0: verifyAdjustmentNotes1.ts registered in runFoundationBattery.ts and package.json',
    batterySrc.includes('scripts/verifyAdjustmentNotes1.ts') &&
      pkgJson?.scripts?.['test:adjustment-notes-1'] === 'tsx scripts/verifyAdjustmentNotes1.ts'
  );
  const ownership = JSON.parse(fs.readFileSync(path.join(rootDir, 'database/table_ownership.json'), 'utf8'));
  const list = Array.isArray(ownership) ? ownership : ownership.tables ?? [];
  await check('S0b: adjustment_notes is declared tenant-scoped in table_ownership.json', list.some((t: any) => t.table === 'adjustment_notes' && t.scope === 'tenant'));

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
    const co = (await client.query(`INSERT INTO companies (code, name_ar) VALUES ($1, 'اختبار إشعارات') RETURNING id`, [`ADJ-${sfx}`])).rows[0].id;
    const co2 = (await client.query(`INSERT INTO companies (code, name_ar) VALUES ($1, 'اختبار إشعارات 2') RETURNING id`, [`ADJ2-${sfx}`])).rows[0].id;
    const cus = (await client.query(`INSERT INTO sales_customers (company_id, code, name_ar) VALUES ($1,'C1','عميل') RETURNING id`, [co])).rows[0].id;
    const sup = (await client.query(`INSERT INTO purch_suppliers (company_id, code, name_ar) VALUES ($1,'S1','مورد') RETURNING id`, [co])).rows[0].id;
    const sinv = (await client.query(`INSERT INTO sales_invoices (company_id, customer_id) VALUES ($1,$2) RETURNING id`, [co, cus])).rows[0].id;
    const pinv = (await client.query(`INSERT INTO purch_supplier_invoices (company_id, supplier_id, supplier_invoice_no) VALUES ($1,$2,'P-1') RETURNING id`, [co, sup])).rows[0].id;

    const tryIns = async (cols: Record<string, any>) => {
      const keys = Object.keys(cols);
      await client.query('SAVEPOINT sp');
      try {
        const r = await client.query(
          `INSERT INTO adjustment_notes (${keys.join(',')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING id`,
          keys.map((k) => cols[k])
        );
        await client.query('RELEASE SAVEPOINT sp');
        return { id: r.rows[0].id as string };
      } catch (err: any) {
        await client.query('ROLLBACK TO SAVEPOINT sp');
        return { code: err?.code as string, msg: String(err?.message ?? '') };
      }
    };
    const okCustomer = { company_id: co, direction: 'decrease', party_type: 'customer', customer_id: cus, sales_invoice_id: sinv, reason: 'تصحيح سعر', net_amount: 100, tax_amount: 14, total_amount: 114 };

    const good = await tryIns(okCustomer);
    await check('S1: a valid decrease note on a sales invoice is accepted', !!good.id);
    const goodSup = await tryIns({ company_id: co, direction: 'increase', party_type: 'supplier', supplier_id: sup, supplier_invoice_id: pinv, reason: 'فرق سعر', net_amount: 50, tax_amount: 7, total_amount: 57 });
    await check('S2: a valid increase note on a supplier invoice is accepted', !!goodSup.id);

    await check('S3: a note without an original invoice is rejected (23514)', (await tryIns({ ...okCustomer, sales_invoice_id: null })).code === '23514');
    await check('S4: a customer note pointing at a supplier invoice is rejected (23514)', (await tryIns({ ...okCustomer, sales_invoice_id: null, supplier_invoice_id: pinv })).code === '23514');
    await check('S5: a blank reason is rejected (23514)', (await tryIns({ ...okCustomer, reason: '   ' })).code === '23514');
    await check('S6: total must equal net + tax (23514)', (await tryIns({ ...okCustomer, total_amount: 200 })).code === '23514');
    await check('S7: an unknown direction is rejected (23514)', (await tryIns({ ...okCustomer, direction: 'debit' })).code === '23514');
    await check('S8: an invoice from another company is rejected by the composite FK (23503)', (await tryIns({ ...okCustomer, company_id: co2 })).code === '23503');

    // Posted notes are immutable.
    await client.query(`UPDATE adjustment_notes SET status='posted', posted_at=now() WHERE id=$1`, [good.id]);
    await client.query('SAVEPOINT sp');
    let upd = '';
    try { await client.query(`UPDATE adjustment_notes SET reason='تعديل' WHERE id=$1`, [good.id]); } catch (e: any) { upd = String(e.message); }
    await client.query('ROLLBACK TO SAVEPOINT sp');
    await check('S9: a posted note cannot be updated', upd.includes('CANNOT_MODIFY_POSTED_ADJUSTMENT_NOTE'));
    await client.query('SAVEPOINT sp');
    let del = '';
    try { await client.query(`DELETE FROM adjustment_notes WHERE id=$1`, [good.id]); } catch (e: any) { del = String(e.message); }
    await client.query('ROLLBACK TO SAVEPOINT sp');
    await check('S10: a posted note cannot be deleted', del.includes('CANNOT_DELETE_POSTED_ADJUSTMENT_NOTE'));
    await client.query(`DELETE FROM adjustment_notes WHERE id=$1`, [goodSup.id]);
    await check('S11: a draft note can still be deleted', (await client.query(`SELECT 1 FROM adjustment_notes WHERE id=$1`, [goodSup.id])).rowCount === 0);

    const rls = (await client.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname='adjustment_notes'`)).rows[0];
    const pol = (await client.query(`SELECT count(*)::int AS n FROM pg_policies WHERE tablename='adjustment_notes'`)).rows[0].n;
    await check('S12: RLS enabled and forced with a tenant policy', rls.relrowsecurity === true && rls.relforcerowsecurity === true && pol >= 1);
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
  const { exitCode } = summary();
  process.exit(exitCode);
}

run().catch((err) => { console.error('[FAIL] verifyAdjustmentNotes1 failed:', err); process.exit(1); });
