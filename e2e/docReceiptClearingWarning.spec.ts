import { test, expect } from 'playwright/test';
import { selectSeededCompany, companyIdsSeen } from './helpers/companySelection.js';

// Needs scripts/seedE2eSupplierCredit.ts, then the company's purchasesClearingAccountId set to NULL (owner SQL).
const USER = process.env.E2E_SCA_USER || '';
let companyId = '';
const PASS = process.env.E2E_SCA_PASSWORD || '';
const SHOTS = process.env.E2E_SHOTS_DIR || '.test-reports/e2e-shots';

test('multi-line receipt document warns when the purchases-clearing account is not configured', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  companyId = await selectSeededCompany(page, 'no-clearing');
  await page.locator('aside').getByRole('button', { name: 'المخزون', exact: true }).click();
  await expect.poll(() => companyIdsSeen(page)).toContain(companyId);
  await page.getByRole('button', { name: 'مستند متعدد الأسطر' }).first().click();
  await page.locator('select').filter({ hasText: 'إذن استلام' }).first().selectOption('receipt');
  const warn = page.getByTestId('doc-receipt-no-clearing-warning');
  await expect(warn).toBeVisible({ timeout: 15_000 });
  await expect(warn).toContainText('المشتريات المعلقة');
  await page.screenshot({ path: `${SHOTS}/5-doc-receipt-warning.png` });
  await page.locator('select').filter({ hasText: 'إذن استلام' }).first().selectOption('issue');
  await expect(warn).toHaveCount(0);
});
