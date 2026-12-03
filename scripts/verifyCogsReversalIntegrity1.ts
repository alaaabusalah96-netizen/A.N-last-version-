import { check, blocked, summary } from './lib/testkit.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';

/**
 * A COGS reversal row is a promise about cost. Two different promises share this table, and the
 * rule has to keep them apart:
 *
 *  1. The row is the release of the invoice's claim on a delivery line. postInvoice subtracts
 *     released rows when it works out the quantity and cost still open on that line, so the row
 *     MUST be written on cancellation - without it the goods can never be invoiced again
 *     ("remaining 0.0000").
 *  2. The row must not claim a GL reversal that never happened. Cancelling an invoice reverses
 *     revenue and AR only; the goods left the warehouse, so COGS reverses when the goods come back
 *     (a sales return), not when the paper is cancelled. So the row names a reversal journal entry
 *     only when the entry being reversed really carried the cost (invoice-side COGS from before
 *     migration 130). Delivery-side cost keeps its own entry: the row names no entry at all.
 *
 * R4 is deliberately narrow: a row with no entry is allowed only when that delivery line's cost
 * actually sits on the delivery's own COGS entry. That is proven from
 * sales_delivery_notes.cogs_journal_entry_id and the link's own journal_entry_id - never from a
 * flag or from the absence of data. Any other row without an entry would be hiding a reversal that
 * really should have happened.
 *
 * The defect this pins: the row used to be written for every link pointing at the invoice's
 * reversal entry, which carries no COGS lines - a reversal that never happened.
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
             lk.journal_entry_id AS link_entry_id,
             dn.cogs_journal_entry_id AS delivery_cogs_entry_id,
             (e.id IS NULL) AS entry_missing,
             COALESCE(SUM(CASE WHEN a.account_type = 'expense' THEN 1 ELSE 0 END), 0)::int AS expense_lines,
             COALESCE(SUM(l.debit), 0)::text AS debit,
             COALESCE(SUM(l.credit), 0)::text AS credit
        FROM inv_sales_cogs_reversals r
        LEFT JOIN inv_sales_cogs_links lk ON lk.id = r.original_cogs_link_id AND lk.company_id = r.company_id
        LEFT JOIN sales_invoices si ON si.id = r.invoice_id AND si.company_id = r.company_id
        LEFT JOIN sales_delivery_lines sdl ON sdl.id = r.delivery_line_id AND sdl.company_id = r.company_id
        LEFT JOIN sales_delivery_notes dn ON dn.id = sdl.delivery_id AND dn.company_id = sdl.company_id
        LEFT JOIN journal_entries e ON e.id = r.reversal_journal_entry_id AND e.company_id = r.company_id
        LEFT JOIN journal_lines l ON l.entry_id = r.reversal_journal_entry_id AND l.company_id = r.company_id
        LEFT JOIN accounts a ON a.id = l.account_id AND a.company_id = l.company_id
       GROUP BY r.id, r.reversal_journal_entry_id, si.journal_entry_id, lk.journal_entry_id,
                dn.cogs_journal_entry_id, e.id
    `)
  ).rows;

  const withEntry = rows.filter((r: any) => Boolean(r.reversal_journal_entry_id));
  const missingEntry = withEntry.filter((r: any) => r.entry_missing);
  const phantom = withEntry.filter((r: any) => r.invoice_entry_id && r.reversal_journal_entry_id === r.invoice_entry_id);
  const noCogsLine = withEntry.filter((r: any) => Number(r.expense_lines) === 0);
  const unbalanced = withEntry.filter((r: any) => Number(r.debit) !== Number(r.credit));
  // A release with no entry is honest only when the cost it releases really sits on the delivery's
  // own COGS entry: the link's journal_entry_id must equal sales_delivery_notes.cogs_journal_entry_id
  // and must differ from the invoice's entry. Anything else would hide a reversal that was owed.
  const hiddenReversal = rows.filter(
    (r: any) =>
      !r.reversal_journal_entry_id &&
      (!r.delivery_cogs_entry_id ||
        !r.link_entry_id ||
        r.link_entry_id !== r.delivery_cogs_entry_id ||
        (r.invoice_entry_id && r.link_entry_id === r.invoice_entry_id))
  );

  await check(
    'R1: every COGS reversal row that names a journal entry points at an entry that exists',
    missingEntry.length === 0,
    `rows=${rows.length} named=${withEntry.length} missing=${missingEntry.length}`
  );
  await check(
    'R2: no COGS reversal row claims the invoice reversal entry as its COGS reversal',
    phantom.length === 0,
    `phantom=${phantom.length} (cost that never moved)`
  );
  await check(
    'R3: every COGS reversal entry carries a cost (expense) line and is balanced',
    noCogsLine.length === 0 && unbalanced.length === 0,
    `withoutCogsLine=${noCogsLine.length} unbalanced=${unbalanced.length}`
  );
  await check(
    'R4: a release row names no entry only when the delivery line cost sits on the delivery COGS entry',
    hiddenReversal.length === 0,
    `hiddenReversal=${hiddenReversal.length}`
  );

  console.log(`[verify:cogs-reversal-integrity] scanned ${rows.length} reversal rows (${withEntry.length} name a reversal entry)`);
  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
