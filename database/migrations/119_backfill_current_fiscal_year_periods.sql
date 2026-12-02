-- Migration 119: open the current fiscal year's monthly periods for companies that have a chart of
-- accounts but no accounting period covering today's date.
-- Why: migration 116 only opened the creation year, so a company created in an earlier year cannot
-- post today (journalService.postEntry refuses dates with no covering period).
-- Additive and idempotent: ON CONFLICT DO NOTHING, the NOT EXISTS guard skips companies already
-- covered, no row is updated or deleted. Old calendar periods are untouched.
-- Previous-year periods: not created here. Measured on live: 0 companies have posted entries
-- dated outside any period (if that changes, a CLOSED previous-year set is the follow-up).
INSERT INTO accounting_periods (company_id, code, start_date, end_date, is_closed)
SELECT c.id,
       to_char(m.month_start, 'YYYY-MM'),
       m.month_start::date,
       (m.month_start + interval '1 month - 1 day')::date,
       false
  FROM companies c
  LEFT JOIN company_settings s ON s.company_id = c.id
  CROSS JOIN LATERAL (SELECT CASE
      WHEN make_date(extract(year FROM current_date)::int, COALESCE(s.fiscal_year_start_month,1), COALESCE(s.fiscal_year_start_day,1)) <= current_date
      THEN make_date(extract(year FROM current_date)::int, COALESCE(s.fiscal_year_start_month,1), COALESCE(s.fiscal_year_start_day,1))
      ELSE make_date(extract(year FROM current_date)::int - 1, COALESCE(s.fiscal_year_start_month,1), COALESCE(s.fiscal_year_start_day,1))
    END AS fy_start) f
  CROSS JOIN LATERAL generate_series(f.fy_start::timestamp, (f.fy_start + interval '11 months')::timestamp, interval '1 month') AS m(month_start)
 WHERE EXISTS (SELECT 1 FROM accounts a WHERE a.company_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM accounting_periods p WHERE p.company_id = c.id AND current_date BETWEEN p.start_date AND p.end_date)
ON CONFLICT DO NOTHING;
