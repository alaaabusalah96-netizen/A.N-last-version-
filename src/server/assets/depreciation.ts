/**
 * Depreciation arithmetic for fixed assets (IAS 16). Pure functions, integer cents, no database.
 *
 * Sources used (opened, see docs/foundation/FIXED_ASSETS.md):
 * - IAS 16 para 55: depreciation begins when the asset is available for use, that is, when it is in the location and condition
 *   needed to operate as management intends. The start convention below is therefore chosen by the company: the month of
 *   in-service date, the following month, or a daily pro-rata for the first month.
 * - IAS 16 para 50 and 53: the depreciable amount is cost less residual value, allocated over the useful life.
 * - IAS 16 para 62: straight-line and diminishing-balance are two of the methods named by the standard.
 * No life, rate or residual value is built in. The company enters them.
 */
export type DeprMethod = 'straight_line' | 'declining_balance';
export type StartConvention = 'in_service_month' | 'following_month' | 'daily_prorata';

export interface DeprAsset {
  cost: number;
  salvageValue: number;
  usefulLifeMonths: number;
  method: DeprMethod;
  decliningRate: number | null;
  startConvention: StartConvention;
  inServiceDate: string; // YYYY-MM-DD
}

const cents = (n: number) => Math.round(n * 100 + (n >= 0 ? 1e-9 : -1e-9));
const fromCents = (c: number) => c / 100;

export function isMonthEnd(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date); if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  return d === new Date(Date.UTC(y, mo, 0)).getUTCDate() && mo >= 1 && mo <= 12;
}

/** Index of the month in the asset's life: 0 for the first month charged, negative before depreciation starts. */
export function monthIndex(asset: Pick<DeprAsset, 'inServiceDate' | 'startConvention'>, periodEnd: string): number {
  const [sy, sm] = asset.inServiceDate.split('-').map(Number);
  const [py, pm] = periodEnd.split('-').map(Number);
  const startMonth = sy * 12 + (sm - 1) + (asset.startConvention === 'following_month' ? 1 : 0);
  return py * 12 + (pm - 1) - startMonth;
}

/** Share of a full month charged in the first month: 1, except for the daily pro-rata convention. */
export function firstMonthShare(asset: Pick<DeprAsset, 'inServiceDate' | 'startConvention'>): number {
  if (asset.startConvention !== 'daily_prorata') return 1;
  const [y, m, d] = asset.inServiceDate.split('-').map(Number);
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return (dim - d + 1) / dim;
}

/**
 * Charge for one month given the accumulated depreciation before it. Never takes the book value below the residual value.
 * The last month of the useful life takes whatever is left of the depreciable amount, so book value ends exactly at residual
 * value (rounding differences land in that month). With the daily pro-rata convention the life ends one month later.
 */
export function monthlyCharge(asset: DeprAsset, periodEnd: string, accumulatedBefore: number): number {
  const k = monthIndex(asset, periodEnd);
  if (k < 0) return 0;
  const depreciable = cents(asset.cost) - cents(asset.salvageValue);
  const remaining = depreciable - cents(accumulatedBefore);
  if (remaining <= 0) return 0;
  const p = firstMonthShare(asset);
  const lastIndex = asset.startConvention === 'daily_prorata' && p < 1 ? asset.usefulLifeMonths : asset.usefulLifeMonths - 1;
  if (k >= lastIndex) return fromCents(remaining);
  const share = k === 0 ? p : 1;
  let c: number;
  if (asset.method === 'straight_line') {
    c = Math.round((depreciable / asset.usefulLifeMonths) * share);
  } else {
    const rate = asset.decliningRate ?? 0;
    const netBook = cents(asset.cost) - cents(accumulatedBefore);
    c = Math.round(netBook * (rate / 12) * share);
  }
  c = Math.min(c, remaining);
  return c > 0 ? fromCents(c) : 0;
}

/** The full schedule month by month (for tests and for the screen preview). */
export function fullSchedule(asset: DeprAsset): Array<{ periodEnd: string; amount: number; accumulated: number }> {
  const out: Array<{ periodEnd: string; amount: number; accumulated: number }> = [];
  const [sy, sm] = asset.inServiceDate.split('-').map(Number);
  let y = sy, m = sm - 1 + (asset.startConvention === 'following_month' ? 1 : 0);
  y += Math.floor(m / 12); m = m % 12;
  let acc = 0;
  for (let i = 0; i < asset.usefulLifeMonths + 2; i++) {
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const periodEnd = `${y}-${String(m + 1).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
    const amt = monthlyCharge(asset, periodEnd, acc);
    if (amt > 0) { acc = fromCents(cents(acc) + cents(amt)); out.push({ periodEnd, amount: amt, accumulated: acc }); }
    m++; if (m > 11) { m = 0; y++; }
  }
  return out;
}
