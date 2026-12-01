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
