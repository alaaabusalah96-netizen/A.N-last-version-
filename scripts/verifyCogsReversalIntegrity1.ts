import { check, blocked, summary } from './lib/testkit.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';

/**
 * A COGS reversal row is a promise that cost was moved back. Cancelling a sales invoice reverses
 * revenue and AR only - the goods left the warehouse, so the delivery note keeps its cost, and COGS
 * reverses when the goods come back (a sales return), not when the paper is cancelled.
 *
 * The defect this pins: cancelPostedInvoice used to write an inv_sales_cogs_reversals row for every
 * link, pointing at the invoice's reversal entry, which carries no COGS lines at all. A row that
 * claims a reversal that never happened is worse than no row: every downstream report that trusts
 * it over-states the reversal. Every row must therefore point at an entry that really reverses cost.
 */
async function main() {
  if (process.env.NODE_ENV !== 'test') {
    console.error('REFUSED: NODE_ENV=test only');
    process.exit(1);
  }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) {
    blocked('DATABASE_URL missing or not loopback. COGS reversal integrity is BLOCKED.');
    process.exit(summary().exitCode);
  }

  const exec = await getDefaultExecutor();
  if (!exec) {
    blocked('No platform executor available. COGS reversal integrity is BLOCKED.');
    process.exit(summary().exitCode);
  }

  const rows = (
    await exec.query<any>(`
      SELECT r.id,
             r.reversal_journal_entry_id,
             si.journal_entry_id AS invoice_entry_id,
             (e.id IS NULL) AS entry_missing,
             COALESCE(SUM(CASE WHEN a.account_type = 'expense' THEN 1 ELSE 0 END), 0)::int AS expense_lines,
             COALESCE(SUM(l.debit), 0)::text AS debit,
             COALESCE(SUM(l.credit), 0)::text AS credit
        FROM inv_sales_cogs_reversals r
        LEFT JOIN sales_invoices si ON si.id = r.invoice_id AND si.company_id = r.company_id
        LEFT JOIN journal_entries e ON e.id = r.reversal_journal_entry_id AND e.company_id = r.company_id
        LEFT JOIN journal_lines l ON l.entry_id = r.reversal_journal_entry_id AND l.company_id = r.company_id
        LEFT JOIN accounts a ON a.id = l.account_id AND a.company_id = l.company_id
       GROUP BY r.id, r.reversal_journal_entry_id, si.journal_entry_id, e.id
    `)
  ).rows;

  const missingEntry = rows.filter((r: any) => !r.reversal_journal_entry_id || r.entry_missing);
  const phantom = rows.filter(
    (r: any) => r.reversal_journal_entry_id && r.invoice_entry_id && r.reversal_journal_entry_id === r.invoice_entry_id
  );
  const noCogsLine = rows.filter((r: any) => Number(r.expense_lines) === 0);
  const unbalanced = rows.filter((r: any) => Number(r.debit) !== Number(r.credit));

  await check(
    'R1: every COGS reversal row points at a journal entry that exists',
    missingEntry.length === 0,
    `rows=${rows.length} missing=${missingEntry.length}`
  );
  await check(
    'R2: no COGS reversal row claims the invoice reversal entry as its COGS reversal',
    phantom.length === 0,
    `phantom=${phantom.length} (cost that never moved)`
  );
  await check(
    'R3: every COGS reversal entry carries a cost (expense) line',
    noCogsLine.length === 0,
    `withoutCogsLine=${noCogsLine.length}`
  );
  await check(
    'R4: every COGS reversal entry is balanced',
    unbalanced.length === 0,
    `unbalanced=${unbalanced.length}`
  );

  console.log(`[verify:cogs-reversal-integrity] scanned ${rows.length} reversal rows`);
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
