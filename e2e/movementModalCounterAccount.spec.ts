import { test, expect } from 'playwright/test';
import { selectSeededCompany, companyIdsSeen } from './helpers/companySelection.js';

// Needs scripts/seedE2eSupplierCredit.ts (accounts: 1310 inventory, 2110 clearing, 2120 payables, 1110 cash, 3110 equity).
const USER = process.env.E2E_SCA_USER || '';
let companyId = '';
const PASS = process.env.E2E_SCA_PASSWORD || '';
const SHOTS = process.env.E2E_SHOTS_DIR || '.test-reports/e2e-shots';

test('receipt modal lists only eligible counter accounts and shows a server error inside the modal', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  companyId = await selectSeededCompany(page, 'movement');
  await page.locator('aside').getByRole('button', { name: 'المخزون', exact: true }).click();
  await expect.poll(() => companyIdsSeen(page)).toContain(companyId);
  await page.getByRole('button', { name: 'إذن استلام' }).first().click();
  const sel = page.locator('select').filter({ hasText: 'استخدام الحساب الافتراضي' });
  await expect(sel).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await sel.locator('option').allTextContents()).length, { timeout: 15_000 }).toBeGreaterThan(1);
  const opts = (await sel.locator('option').allTextContents()).join('\n');
  expect(opts).toContain('3110');
  expect(opts).not.toContain('2120');
  expect(opts).not.toContain('1110');
  await page.screenshot({ path: `${SHOTS}/6-counter-accounts.png` });

  await page.route('**/api/inventory/receive', (route) =>
    route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ status: 'error', message: 'الحساب المقابل غير صالح لحركة المخزون' }) })
  );
  await page.locator('select[required]').first().selectOption({ index: 1 });
  await page.locator('select[required]').nth(1).selectOption({ index: 1 });
  await page.locator('input[type="number"][required]').first().fill('1');
  await page.locator('input[type="number"][required]').nth(1).fill('5');
  await page.locator('input[required]:not([type="number"])').first().fill('اختبار');
  await page.getByRole('button', { name: 'تأكيد الاستلام' }).click();
  const err = page.getByTestId('movement-modal-error');
  await expect(err).toBeVisible({ timeout: 10_000 });
  await expect(err).toContainText('غير صالح');
  await page.screenshot({ path: `${SHOTS}/7-modal-error.png` });
});
