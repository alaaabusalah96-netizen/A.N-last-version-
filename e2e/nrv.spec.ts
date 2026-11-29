import { test, expect, type Page } from 'playwright/test';

// Needs scripts/seedE2eSales.ts (item with 10 in stock at cost 60 = 600, expense and asset accounts). Run it after the sales spec or on a fresh seed.
const USER = process.env.E2E_SALES_ADMIN_USERNAME || '';
const PASS = process.env.E2E_SALES_PASSWORD || '';
const banner = async (page: Page) => (await page.locator('main div.text-emerald-300, main div.text-red-300, main div.text-rose-300').allTextContents()).join(' ');

test.beforeAll(() => { if (!USER || !PASS) throw new Error('BLOCKED: E2E_SALES_ADMIN_USERNAME / E2E_SALES_PASSWORD are not set (run scripts/seedE2eSales.ts first).'); });

test('inventory write-down to net realisable value through the screen', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  await page.locator('aside').getByRole('button', { name: 'المخزون', exact: true }).click();
  await page.locator('main').getByRole('button', { name: 'صافي القيمة البيعية' }).first().click();
  const row = page.locator('main table').first().locator('tbody tr').first();
  await expect(row).toContainText('600.00', { timeout: 15_000 });
  await row.getByRole('button', { name: 'تقييم' }).click();
  const form = page.getByTestId('nrv-form');
  await form.getByPlaceholder('سعر البيع المقدّر').fill('50');
  await form.getByPlaceholder('مثال: آخر سعر بيع مرحّل').fill('قائمة الأسعار');
  await form.locator('select').nth(0).selectOption({ index: 1 });
  await form.locator('select').nth(1).selectOption({ index: 1 });
  await form.getByRole('button', { name: 'تأكيد التقييم' }).click();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toContain('تم تخفيض المخزون بمبلغ 100.00');
  await expect(page.locator('main table').last()).toContainText('تخفيض', { timeout: 15_000 });
});
