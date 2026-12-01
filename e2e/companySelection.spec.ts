import fs from 'node:fs';
import { test, expect, type Page } from 'playwright/test';

// A126 coverage without the e2e company helper: this spec never pre-populates the stored selection,
// so it proves the real screen behaviour a person sees.
//   - nothing confirmed: the selector says so and a write is refused in Arabic, nothing is created
//   - the user picks a company: the screen uses that company
//   - after a reload (remount) the screen comes back to the same company, not the first one in the list
// Needs scripts/seedE2eSales.ts.
const USER = process.env.E2E_SALES_ADMIN_USERNAME || '';
const PASS = process.env.E2E_SALES_PASSWORD || '';
const COMPANY_FILE = process.env.E2E_COMPANY_FILE || '.test-reports/e2e-company.json';

interface SeedFile { seed: string; id: string; code: string; nameAr: string }

function seededCompany(): SeedFile {
  if (!fs.existsSync(COMPANY_FILE)) throw new Error(`BLOCKED: ${COMPANY_FILE} is missing (run the sales seed first)`);
  const seeded = JSON.parse(fs.readFileSync(COMPANY_FILE, 'utf8')) as SeedFile;
  if (seeded.seed !== 'sales') throw new Error(`BLOCKED: ${COMPANY_FILE} was written by seed "${seeded.seed}", expected "sales"`);
  return seeded;
}

const companySelect = (page: Page) => page.getByTestId('sales-company-select');

async function openSales(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  await page.locator('aside').getByRole('button', { name: 'المبيعات', exact: true }).click();
  await expect(companySelect(page)).toBeVisible({ timeout: 15_000 });
}

test.describe.configure({ mode: 'serial' });
test.beforeAll(() => { if (!USER || !PASS) throw new Error('BLOCKED: E2E_SALES_ADMIN_USERNAME / E2E_SALES_PASSWORD are not set.'); });

test('A126: no company confirmed means no company shown and no write, and a picked company survives a reload', async ({ page }) => {
  const seeded = seededCompany();
  await openSales(page);

  // 1) nothing confirmed: the selector must not pretend a company is chosen
  await expect(companySelect(page)).toBeVisible();
  await expect(companySelect(page)).toHaveValue('');
  await expect(companySelect(page).locator('option').first()).toHaveText('-- اختر الشركة --');

  // 2) with no company confirmed the write entry points are not offered at all
  await expect(page.getByRole('button', { name: 'عميل جديد' })).toHaveCount(0);

  // 3) the user picks the seeded company through the screen
  await companySelect(page).selectOption(seeded.id);
  await expect(companySelect(page)).toHaveValue(seeded.id);
  await expect(page.locator('main')).toContainText(`${seeded.code}`, { timeout: 15_000 });

  // 4) remount: a reload must come back to the same company, and the screen must query that company
  const seen: string[] = [];
  page.on('request', (req) => {
    const m = req.url().match(/[?&]companyId=([^&]+)/);
    if (m) seen.push(decodeURIComponent(m[1]));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  await page.locator('aside').getByRole('button', { name: 'المبيعات', exact: true }).click();
  await expect(companySelect(page)).toHaveValue(seeded.id, { timeout: 15_000 });
  await expect(companySelect(page)).not.toHaveValue('');
  await expect.poll(() => seen.length, { timeout: 15_000 }).toBeGreaterThan(0);
  expect(seen.every((id) => id === seeded.id)).toBe(true);

});

// Fetch from inside the logged-in page, so the real session cookie and the CSRF token are used exactly as the app does.
async function apiFromPage(page: Page, method: 'GET' | 'POST', url: string, body?: unknown): Promise<{ status: number; json: any }> {
  return page.evaluate(async ({ method, url, body }) => {
    const m = document.cookie.match(/(?:^|; )an_csrf=([^;]+)/);
    let csrf = m ? decodeURIComponent(m[1]) : '';
    if (!csrf) { const r = await fetch('/api/auth/csrf', { credentials: 'include' }); csrf = (await r.json()).csrfToken || ''; }
    const res = await fetch(url, { method, credentials: 'include', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrf }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json: any = null; try { json = await res.json(); } catch { /* not json */ }
    return { status: res.status, json };
  }, { method, url, body });
}

test('A126b: a write attempted with no company is refused and creates nothing', async ({ page }) => {
  const seeded = seededCompany();
  await openSales(page);
  await expect(companySelect(page)).toHaveValue('');
  const code = `NOCO-${Date.now()}`;

  // the real write request, sent with no company at all
  const noCompany = await apiFromPage(page, 'POST', '/api/sales/customers', { code, nameAr: 'عميل بدون شركة' });
  expect(noCompany.status, `no-company write must be refused, got ${noCompany.status}`).toBeGreaterThanOrEqual(400);
  expect(noCompany.status).toBeLessThan(500);

  // and the same write aimed at a company id that does not exist for this user
  const bogus = '00000000-0000-4000-8000-000000000999';
  const unknownCompany = await apiFromPage(page, 'POST', '/api/sales/customers', { companyId: bogus, code, nameAr: 'عميل شركة غير مصرح بها' });
  expect(unknownCompany.status, `write on an unauthorized company must be refused, got ${unknownCompany.status}`).toBeGreaterThanOrEqual(400);
  expect(unknownCompany.status).toBeLessThan(500);

  // nothing was created: the seeded company has no customer with that code
  const list = await apiFromPage(page, 'GET', `/api/sales/customers?companyId=${seeded.id}`);
  expect(list.status).toBe(200);
  const created = (list.json?.customers || []).filter((c: any) => c.code === code);
  expect(created.length, 'no customer may exist after the refused writes').toBe(0);
});

test('A126c: a stored company that is no longer authorized is not used', async ({ page }) => {
  seededCompany();
  const stale = '00000000-0000-4000-8000-000000000777';
  await page.addInitScript((id: string) => { try { window.localStorage.setItem('an.sales.selectedCompanyId', id); } catch { /* storage unavailable */ } }, stale);
  const seen: string[] = [];
  page.on('request', (req) => { if (req.url().includes(stale)) seen.push(req.method() + ' ' + req.url()); });
  await openSales(page);
  await expect(companySelect(page)).toHaveValue('');
  await expect(page.getByRole('button', { name: 'عميل جديد' })).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(seen, 'no request may carry the stale company id').toEqual([]);
});
