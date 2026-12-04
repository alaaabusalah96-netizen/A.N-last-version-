import { test, expect, type Page } from 'playwright/test';
import { selectSeededCompany, companyIdsSeen } from './helpers/companySelection.js';

// Needs scripts/seedE2eSupplierCredit.ts: invoice A has a 200 supplier credit (return after full payment), invoice B of the same supplier has 500 open.
const USER = process.env.E2E_SCA_USER || '';
let companyId = '';
const PASS = process.env.E2E_SCA_PASSWORD || '';
const SHOTS = process.env.E2E_SHOTS_DIR || '.test-reports/e2e-shots';
const banner = async (page: Page) => (await page.locator('main div.text-emerald-300, main div.text-red-300, main div.text-rose-300').allTextContents()).join(' ');

test.beforeAll(() => { if (!USER || !PASS) throw new Error('BLOCKED: E2E_SCA_USER / E2E_SCA_PASSWORD are not set (run scripts/seedE2eSupplierCredit.ts first).'); });

test('accountant applies a supplier credit to another invoice through the screen', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  companyId = await selectSeededCompany(page, 'supplier-credit');
  await page.locator('aside').getByRole('button', { name: 'المشتريات', exact: true }).click();
  await expect.poll(() => companyIdsSeen(page)).toContain(companyId);
  await page.locator('main').getByRole('button', { name: /المستحقات المفتوحة/ }).first().click();
  const neg = page.getByTestId('ap-negative-balance');
  await expect(neg).toHaveText('-200.00', { timeout: 15_000 });
  await page.screenshot({ path: `${SHOTS}/1-ap-negative-balance.png`, fullPage: false });
  await page.getByTestId('apply-supplier-credit').click();
  const modal = page.getByTestId('apply-credit-modal');
  await expect(modal).toContainText('تطبيق رصيد المورد على فاتورة أخرى');
  await expect(modal.getByTestId('apply-credit-amount')).toHaveValue('200');
  await page.screenshot({ path: `${SHOTS}/2-apply-modal.png`, fullPage: false });
  await modal.getByRole('button', { name: 'تطبيق الرصيد' }).click();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toContain('تم تطبيق رصيد المورد');
  await expect(page.getByTestId('ap-negative-balance')).toHaveCount(0);
  await expect(page.locator('main table').first()).toContainText('300.00');
  const applied = await page.getByTestId('ap-applied-credit').allTextContents();
  expect(applied.map((t) => t.trim()).sort()).toEqual(['+200.00', '-200.00']);
  await page.screenshot({ path: `${SHOTS}/3-after-application.png`, fullPage: false });
});
