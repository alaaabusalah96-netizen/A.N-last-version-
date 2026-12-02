import { DbExecutor } from '../db/types.js';

export interface PlannedPeriod {
  code: string;
  startDate: string;
  endDate: string;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function lastDay(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Twelve monthly periods of the fiscal year that contains `today`, for a fiscal year that starts on
 * the first of `startMonth` (1-12). Codes are 'YYYY-MM' of each period's start month.
 */
export function planFiscalYearPeriods(today: Date, startMonth: number): PlannedPeriod[] {
  const sm = Number.isInteger(startMonth) && startMonth >= 1 && startMonth <= 12 ? startMonth : 1;
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth() + 1;
  const firstYear = m >= sm ? y : y - 1;
  const out: PlannedPeriod[] = [];
  for (let i = 0; i < 12; i++) {
    const idx = sm - 1 + i;
    const month = (idx % 12) + 1;
    const year = firstYear + Math.floor(idx / 12);
    out.push({
      code: `${year}-${pad(month)}`,
      startDate: `${year}-${pad(month)}-01`,
      endDate: `${year}-${pad(month)}-${pad(lastDay(year, month))}`,
    });
  }
  return out;
}

/**
 * Opens the current fiscal year's monthly periods for a new company, on the caller's transaction
 * (tenant context already set). Does nothing when the company already has any period, so existing
 * calendars are never touched. Returns how many periods were created.
 */
export async function seedCompanyAccountingPeriods(
  tx: DbExecutor,
  companyId: string,
  now: Date = new Date()
): Promise<{ createdCount: number }> {
  const existing = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM accounting_periods WHERE company_id = $1`,
    [companyId]
  );
  if (Number(existing.rows[0]?.n || 0) > 0) return { createdCount: 0 };

  const settings = await tx.query<{ m: number | null }>(
    `SELECT fiscal_year_start_month AS m FROM company_settings WHERE company_id = $1`,
    [companyId]
  );
  const periods = planFiscalYearPeriods(now, Number(settings.rows[0]?.m || 1));
  for (const p of periods) {
    await tx.query(
      `INSERT INTO accounting_periods (company_id, code, start_date, end_date, is_closed)
       VALUES ($1, $2, $3::date, $4::date, false)
       ON CONFLICT (company_id, code) DO NOTHING`,
      [companyId, p.code, p.startDate, p.endDate]
    );
  }
  return { createdCount: periods.length };
}
