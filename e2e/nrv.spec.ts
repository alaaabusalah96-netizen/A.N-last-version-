import { test, expect, type Page } from 'playwright/test';
import { selectSeededCompany, companyIdsSeen } from './helpers/companySelection.js';

// Needs scripts/seedE2eSales.ts (item with 10 in stock at cost 60 = 600, expense and asset accounts). Run it after the sales spec or on a fresh seed.
const USER = process.env.E2E_SALES_ADMIN_USERNAME || '';
let companyId = '';
const PASS = process.env.E2E_SALES_PASSWORD || '';
const banner = async (page: Page) => (await page.locator('main div.text-emerald-300, main div.text-red-300, main div.text-rose-300').allTextContents()).join(' ');

test.beforeAll(() => { if (!USER || !PASS) throw new Error('BLOCKED: E2E_SALES_ADMIN_USERNAME / E2E_SALES_PASSWORD are not set (run scripts/seedE2eSales.ts first).'); });

test('inventory write-down to net realisable value through the screen', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  companyId = await selectSeededCompany(page, 'sales');
  await page.locator('aside').getByRole('button', { name: 'المخزون', exact: true }).click();
  await expect.poll(() => companyIdsSeen(page)).toContain(companyId);
  await page.locator('main').getByRole('button', { name: 'صافي القيمة البيعية' }).first().click();
  const row = page.locator('main table').first().locator('tbody tr').first();
  await expect(row).toContainText('600.00', { timeout: 15_000 });
  await row.getByRole('button', { name: 'تقييم' }).click();
  const form = page.getByTestId('nrv-form');
  await form.getByPlaceholder('سعر البيع المقدّر').fill('50');
  await form.getByPlaceholder('مثال: آخر سعر بيع مرحّل').fill('قائمة الأسعار');
  const shots = process.env.E2E_SHOTS_DIR || '.test-reports/e2e-shots';
  await expect.poll(async () => (await form.locator('select').nth(1).locator('option').allTextContents()).length, { timeout: 15_000 }).toBeGreaterThan(1);
  const allowOpts = (await form.locator('select').nth(1).locator('option').allTextContents()).join('\n');
  expect(allowOpts).toContain('1390');
  expect(allowOpts).not.toContain('1010');
  expect(allowOpts).not.toContain('1200');
  expect(allowOpts).not.toContain('1310');
  const lossOpts = await form.locator('select').nth(0).locator('option').allTextContents();
  await form.locator('select').nth(0).selectOption({ label: lossOpts.find((o) => o.includes('5900')) || '' });
  await expect(page.getByTestId('nrv-loss-account-note')).toBeVisible();
  await page.screenshot({ path: `${shots}/13-nrv-loss-note.png` });
  await form.locator('select').nth(0).selectOption({ label: lossOpts.find((o) => o.includes('5110')) || '' });
  await expect(page.getByTestId('nrv-loss-account-note')).toHaveCount(0);
  await form.locator('select').nth(1).selectOption({ label: allowOpts.split('\n').find((o) => o.includes('1390')) || '' });
  await form.getByRole('button', { name: 'تأكيد التقييم' }).click();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toContain('تم تخفيض المخزون بمبلغ 100.00');
  await expect(page.locator('main table').last()).toContainText('تخفيض', { timeout: 15_000 });
  const row2 = page.locator('main table').first().locator('tbody tr').first();
  await row2.getByRole('button', { name: 'تقييم' }).click();
  const note = page.getByTestId('nrv-reversal-cap-note');
  await expect(note).toBeVisible({ timeout: 10_000 });
  await expect(note).toContainText('100.00');
  await page.screenshot({ path: `${shots}/8-nrv-cap-note.png` });
});

test('NRV form explains what to create when no eligible provision account exists', async ({ page }) => {
  await page.route('**/api/inventory/nrv-accounts**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', lossAccounts: [], allowanceAccounts: [] }) })
  );
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  companyId = await selectSeededCompany(page, 'sales');
  await page.locator('aside').getByRole('button', { name: 'المخزون', exact: true }).click();
  await page.locator('main').getByRole('button', { name: 'صافي القيمة البيعية' }).first().click();
  await page.locator('main table').first().locator('tbody tr').first().getByRole('button', { name: 'تقييم' }).click();
  const g = page.getByTestId('nrv-no-account-guidance');
  await expect(g).toBeVisible({ timeout: 10_000 });
  await expect(g).toContainText('مخصص تخفيض المخزون');
  await expect(page.getByTestId('nrv-form').getByRole('button', { name: 'تأكيد التقييم' })).toBeDisabled();
  await page.screenshot({ path: `${process.env.E2E_SHOTS_DIR || '.test-reports/e2e-shots'}/12-nrv-no-account.png` });
});
