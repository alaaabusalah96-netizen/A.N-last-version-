import pg from 'pg';
import { allocateDraftNo } from '../src/server/lib/draftNo.js';

async function main() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  let passed = 0; let failed = 0;
  const check = (name: string, ok: boolean) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); ok ? passed++ : failed++; };
  try {
    await client.query('BEGIN');
    const c = await client.query(`SELECT id FROM companies LIMIT 1`);
    if (!c.rows[0]) { console.log('BLOCKED no company'); process.exit(2); }
    const cid = c.rows[0].id;
    await client.query("SELECT set_config('app.current_tenant_id', $1, true)", [cid]);
    const a = await allocateDraftNo(client as any, cid, 'sales_invoice_draft', 'DRF-SINV');
    const b = await allocateDraftNo(client as any, cid, 'sales_invoice_draft', 'DRF-SINV');
    const r = await allocateDraftNo(client as any, cid, 'sales_return_draft', 'DRF-SRTN');
    check('D1 first draft ref has prefix and 6 digits', /^DRF-SINV-\d{6}$/.test(a));
    check('D2 second draft ref is sequential', parseInt(b.slice(-6), 10) === parseInt(a.slice(-6), 10) + 1);
    check('D3 returns use their own sequence', /^DRF-SRTN-\d{6}$/.test(r));
    await client.query('ROLLBACK');
  } finally { await client.end(); }
  console.log(`Summary -> Passed: ${passed} | Failed: ${failed} | Blocked: 0`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e.message); process.exit(1); });
