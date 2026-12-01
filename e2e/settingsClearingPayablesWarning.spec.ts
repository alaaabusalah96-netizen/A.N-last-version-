import { test, expect } from 'playwright/test';
import { selectSeededCompany, companyIdsSeen } from './helpers/companySelection.js';

// Needs scripts/seedE2eSupplierCredit.ts (2110 clearing, 2120 payables).
const USER = process.env.E2E_SCA_USER || '';
let companyId = '';
const PASS = process.env.E2E_SCA_PASSWORD || '';
const SHOTS = process.env.E2E_SHOTS_DIR || '.test-reports/e2e-shots';

test('company settings warn when the purchases clearing account is a payables account', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  companyId = await selectSeededCompany(page, 'clearing-payables');
  await page.locator('aside').getByRole('button', { name: 'إعدادات الشركة', exact: true }).click();
  await expect.poll(() => companyIdsSeen(page)).toContain(companyId);
  // Anchor on the account code at the start of the option text: company names also contain digits, so a
  // plain "contains 2110" would match the company selector instead of the clearing account field.
  const codeOption = (code: string) => page.locator('option').filter({ hasText: new RegExp(`^\\s*${code}\\s*-`) });
  const sel = page.locator('select').filter({ has: codeOption('2110') }).first();
  await expect(sel).toBeVisible({ timeout: 15_000 });
  await sel.selectOption({ label: (await sel.locator('option').allTextContents()).find((o) => /^\s*2110\s*-/.test(o)) || '' });
  await expect(page.getByTestId('clearing-shares-payables-warning')).toHaveCount(0);
  await sel.selectOption({ label: (await sel.locator('option').allTextContents()).find((o) => /^\s*2120\s*-/.test(o)) || '' });
  const w = page.getByTestId('clearing-shares-payables-warning');
  await expect(w).toBeVisible();
  await w.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/9-clearing-payables-warning.png` });
});
