import { test, expect } from 'playwright/test';
import { selectSeededCompany, companyIdsSeen } from './helpers/companySelection.js';

// Needs a company with one posted receipt (60 units): seed with a stock document before running.
const USER = process.env.E2E_SCA_USER || '';
let companyId = '';
const PASS = process.env.E2E_SCA_PASSWORD || '';
const SHOTS = process.env.E2E_SHOTS_DIR || '.test-reports/e2e-shots';

test('a stock document is reversed from the movements tab', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  companyId = await selectSeededCompany(page, 'movement');
  await page.locator('aside').getByRole('button', { name: 'المخزون', exact: true }).click();
  await expect.poll(() => companyIdsSeen(page)).toContain(companyId);
  await page.getByRole('button', { name: /الحركات/ }).first().click();
  const btn = page.getByTestId(/^reverse-doc-SR-/).first();
  await expect(btn).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: `${SHOTS}/5-movements-reverse-button.png` });
  await btn.click();
  await expect(page.getByTestId('reverse-doc-confirm')).toBeDisabled();
  await page.getByTestId('reverse-doc-reason').fill('خطأ في الإدخال');
  await page.screenshot({ path: `${SHOTS}/6-reverse-modal.png` });
  await page.getByTestId('reverse-doc-confirm').click();
  await expect(page.getByText(/تم عكس المستند SR-/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('معكوس').first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/7-after-reverse.png` });
});
