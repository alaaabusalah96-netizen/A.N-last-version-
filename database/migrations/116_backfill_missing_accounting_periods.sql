-- Migration 116: give the companies that have a chart of accounts but no accounting period the twelve
-- monthly periods of their creation year.
--
-- Why: periods were only ever created by hand (POST /api/accounting/periods or the year-close flow),
-- and journalService.postEntry refuses any entry whose date is not covered by a period. A company that
-- exists with a chart of accounts and no period therefore cannot post a single entry.
-- Company creation now opens the fiscal year inside its own transaction; this backfills the companies
-- created before that change.
--
-- Scope: companies WITH a chart of accounts and WITHOUT any period (measured locally: 79 of them).
-- Idempotent: the NOT EXISTS makes the whole statement a no-op for any company that already has at
-- least one period, so running it twice inserts nothing the second time.
-- Local note: the first draft of this file was broader (every company with zero periods). It was
-- applied locally in that shape and took accounting_periods from 2,176 to 32,188 rows; the file is now
-- narrowed to the agreed scope. Local state already satisfies the narrow predicate (0 companies left),
-- so re-running it here inserts nothing.

INSERT INTO accounting_periods (company_id, code, start_date, end_date, is_closed)
SELECT c.id,
       to_char(m.month_start, 'YYYY-MM'),
       m.month_start::date,
       (m.month_start + interval '1 month - 1 day')::date,
       false
  FROM companies c
  CROSS JOIN LATERAL generate_series(
    date_trunc('year', COALESCE(c.created_at, now())),
    date_trunc('year', COALESCE(c.created_at, now())) + interval '11 months',
    interval '1 month'
  ) AS m(month_start)
 WHERE EXISTS (
   -- Only companies that actually have a chart of accounts: those are the ones that can try to post.
   SELECT 1 FROM accounts a WHERE a.company_id = c.id
 )
   AND NOT EXISTS (
   SELECT 1 FROM accounting_periods p WHERE p.company_id = c.id
 )
ON CONFLICT DO NOTHING;
