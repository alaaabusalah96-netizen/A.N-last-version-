/**
 * AN-OUTBOX-RETENTION-PG-1: real PostgreSQL proof that the outbox retention sweep deletes only the finished events
 * of the company whose tenant transaction it is running in.
 *
 * The defect this guards against: the same DELETE used to run on a connection with no tenant context, matched zero
 * rows on a FORCE RLS table, and still reported success - the table never shrank and nothing said so.
 *
 * It runs the exact statement the poller ships (OUTBOX_RETENTION_DELETE_SQL), as the app role, so a change to that
 * SQL or to the RLS policy shows up here. No new role and no BYPASSRLS is involved. Fixture rows are removed at the end.
 */
import pg from 'pg';
import { check, blocked, summary } from './lib/testkit.js';
import { buildPgConfig } from '../src/server/db/connection.js';
import { closeAllExecutors, getDefaultExecutor } from '../src/server/db/index.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { OUTBOX_RETENTION_DELETE_SQL } from '../src/server/outbox/poller.js';

const uuid = (): string => globalThis.crypto.randomUUID();
const RETENTION_DAYS = '14';

async function main() {
  const adminUrl = process.env.MIGRATION_DATABASE_URL || '';
  if (!adminUrl || !process.env.DATABASE_URL) {
    blocked('AN-OUTBOX-RETENTION-PG-1 needs MIGRATION_DATABASE_URL and DATABASE_URL');
    process.exit(summary().exitCode);
  }
  const admin = new pg.Client(buildPgConfig(adminUrl, process.env));
  await admin.connect();
  const tag = Date.now().toString(36);
  const A = uuid();
  const B = uuid();
  for (const [id, n] of [[A, 'A'], [B, 'B']]) {
    await admin.query(`INSERT INTO companies (id, code, name_ar, name_en) VALUES ($1, $2, $2, $2)`, [
      id,
      `TEST-ORP-${n}-${tag}`,
    ]);
  }
  // A: one finished event past the retention window, one pending event that must never be swept.
  await admin.query(
    `INSERT INTO outbox_events (company_id, event_type, status, processed_at, created_at)
     VALUES ($1, 'retention.probe', 'processed', now() - interval '30 days', now() - interval '30 days'),
            ($1, 'retention.probe', 'pending', NULL, now() - interval '30 days')`,
    [A]
  );
  // B: one finished event that is still inside the window, so B's sweep must return 0 and leave it alone.
  await admin.query(
    `INSERT INTO outbox_events (company_id, event_type, status, processed_at, created_at)
     VALUES ($1, 'retention.probe', 'processed', now(), now())`,
    [B]
  );

  const ex = await getDefaultExecutor();
  if (!ex) throw new Error('no app executor');
  const sweep = async (companyId: string): Promise<number> =>
    await withTenantTransaction(companyId, async (tx) => {
      const r = await tx.query<{ deleted: string }>(OUTBOX_RETENTION_DELETE_SQL, [RETENTION_DAYS]);
      return Number(r.rows?.[0]?.deleted || 0);
    });
  const countFor = async (companyId: string, status?: string): Promise<number> => {
    const r = status
      ? await admin.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM outbox_events WHERE company_id = $1 AND status = $2`,
          [companyId, status]
        )
      : await admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM outbox_events WHERE company_id = $1`, [
          companyId,
        ]);
    return Number(r.rows[0].n);
  };

  const sweptA = await sweep(A);
  await check('ORP-1 the sweep deletes the finished event of the company it runs in', sweptA === 1, String(sweptA));

  const sweptB = await sweep(B);
  await check('ORP-2 the same sweep in another company deletes nothing', sweptB === 0, String(sweptB));
  await check("ORP-2b that other company's finished event is still there", (await countFor(B, 'processed')) === 1);

  await check('ORP-3 the pending event was never swept', (await countFor(A, 'pending')) === 1);
  await check('ORP-4 no finished event is left for the swept company', (await countFor(A, 'processed')) === 0);

  const noTenant = await ex.withTransaction(async (tx) => {
    const r = await tx.query<{ deleted: string }>(OUTBOX_RETENTION_DELETE_SQL, [RETENTION_DAYS]);
    return Number(r.rows?.[0]?.deleted || 0);
  });
  await check(
    'ORP-5 with no tenant context the same statement matches nothing (the old silent-zero bug cannot delete anything)',
    noTenant === 0 && (await countFor(B, 'processed')) === 1,
    String(noTenant)
  );

  await admin.query(`DELETE FROM outbox_events WHERE company_id = ANY($1::uuid[])`, [[A, B]]);
  await admin.query(`DELETE FROM companies WHERE id = ANY($1::uuid[])`, [[A, B]]);
  await admin.end();
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
