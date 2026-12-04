import { test, expect, type Page } from 'playwright/test';
import { selectSeededCompany, companyIdsSeen } from './helpers/companySelection.js';

// Needs scripts/seedE2eSales.ts (company, accounts, warehouse, item with 10 in stock at cost 60, cash register with 5000).
const USER = process.env.E2E_SALES_ADMIN_USERNAME || '';
let companyId = '';
const PASS = process.env.E2E_SALES_PASSWORD || '';

const modal = (page: Page) => page.locator('.fixed').last();
const banner = async (page: Page) => (await page.locator('main div.text-emerald-300, main div.text-red-300, main div.text-rose-300').allTextContents()).join(' ');

async function openSales(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  companyId = await selectSeededCompany(page, 'sales');
  await page.locator('aside').getByRole('button', { name: 'المبيعات', exact: true }).click();
  await expect.poll(() => companyIdsSeen(page)).toContain(companyId);
  await expect(page.getByRole('button', { name: 'عميل جديد' })).toBeVisible({ timeout: 15_000 });
}
const tab = (page: Page, name: RegExp) => page.locator('main').getByRole('button', { name }).first().click();

test.describe.configure({ mode: 'serial' });
test.beforeAll(() => { if (!USER || !PASS) throw new Error('BLOCKED: E2E_SALES_ADMIN_USERNAME / E2E_SALES_PASSWORD are not set (run scripts/seedE2eSales.ts first).'); });

test('sales cycle through the screens', async ({ page }) => {
  await openSales(page);
  // customer
  await page.getByRole('button', { name: 'عميل جديد' }).click();
  await page.getByPlaceholder('مثال: CUST-001').fill('CUST-E2ES');
  await page.getByPlaceholder('اسم العميل أو المؤسسة').fill('عميل الحديد e2e');
  await modal(page).locator('button[type=submit]').click();
  await expect.poll(() => banner(page)).toContain('تم إنشاء العميل بنجاح');
  // delivery of 4 from the 10 in stock
  await tab(page, /أذون التسليم والصرف/);
  await page.getByRole('button', { name: 'إذن تسليم جديد' }).click();
  await modal(page).locator('select').nth(0).selectOption({ index: 1 });
  await modal(page).locator('select').nth(1).selectOption({ index: 1 });
  await modal(page).locator('select').nth(2).selectOption({ index: 1 });
  await modal(page).getByPlaceholder('الكمية').fill('4');
  await modal(page).locator('button[type=submit]').click();
  await expect.poll(() => banner(page)).toContain('تم إنشاء مسودة إذن التسليم بنجاح');
  await page.locator('main table').last().getByRole('button', { name: 'ترحيل وصرف' }).click();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toContain('تم ترحيل إذن التسليم وخصم المخزون بنجاح');
  await expect(page.locator('main table').last()).toContainText('مرحّل', { timeout: 15_000 });
  // invoice 4 x 150 = 600, then post
  await tab(page, /فواتير المبيعات/);
  await page.getByRole('button', { name: 'فاتورة مبيعات جديدة' }).click();
  await modal(page).locator('select:not([data-testid=doc-branch-field])').nth(0).selectOption({ index: 1 });
  // QA-M3-02: a direct invoice (no delivery note) names the warehouse it ships from
  await modal(page).getByTestId('inv-warehouse').selectOption({ index: 1 });
  await modal(page).locator('select:not([data-testid=doc-branch-field]):not([data-testid=inv-warehouse])').nth(2).selectOption({ index: 1 });
  await modal(page).getByPlaceholder('الكمية').fill('4');
  await modal(page).getByPlaceholder('السعر').fill('150');
  await modal(page).locator('button[type=submit]').click();
  await expect.poll(() => banner(page)).toContain('تم إنشاء مسودة فاتورة المبيعات بنجاح');
  // zero-VAT guard: the first press only warns and posts nothing, the second posts
  await page.locator('main table').last().getByRole('button', { name: 'ترحيل للـ GL' }).click();
  await expect(page.getByTestId('zero-tax-warning')).toBeVisible();
  await expect(page.locator('main table').last()).not.toContainText('مرحّل بالـ GL');
  await page.locator('main table').last().getByRole('button', { name: 'تأكيد الترحيل بدون ضريبة' }).click();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toContain('تم ترحيل فاتورة المبيعات');
  await expect(page.locator('main table').last()).toContainText('600', { timeout: 15_000 });
  // collection of 600 into the register
  await tab(page, /التحصيل النقدي/);
  await page.getByRole('button', { name: 'سند تحصيل نقدي' }).click();
  await modal(page).locator('select').nth(0).selectOption({ index: 1 });
  await modal(page).locator('[data-testid=collection-lines-section] select').first().selectOption({ index: 1 });
  await modal(page).locator('[data-testid=collection-lines-section] [data-testid=collection-line-amount]').first().fill('600');
  await modal(page).locator('select').last().selectOption({ index: 1 });
  await modal(page).locator('button[type=submit]').click();
  await expect.poll(() => banner(page)).toContain('تم إنشاء مسودة سند التحصيل النقدي بنجاح');
  await page.locator('main table').last().getByRole('button', { name: 'ترحيل', exact: true }).click();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toContain('تم ترحيل سند التحصيل النقدي');
  // treasury shows 5000 + 600
  await page.locator('aside').getByRole('button', { name: 'الخزينة والعهد', exact: true }).click();
  await expect(page.locator('main table').first()).toContainText('5600.00', { timeout: 20_000 });
  await expect(page.locator('main table').first()).toContainText('REG-E2ES');
});

test('a delivery above the stock on hand is refused at posting', async ({ page }) => {
  await openSales(page);
  await tab(page, /أذون التسليم والصرف/);
  await page.getByRole('button', { name: 'إذن تسليم جديد' }).click();
  await modal(page).locator('select').nth(0).selectOption({ index: 1 });
  await modal(page).locator('select').nth(1).selectOption({ index: 1 });
  await modal(page).locator('select').nth(2).selectOption({ index: 1 });
  await modal(page).getByPlaceholder('الكمية').fill('500');
  await modal(page).locator('button[type=submit]').click();
  await expect.poll(() => banner(page)).toContain('تم إنشاء مسودة إذن التسليم بنجاح');
  await page.locator('main table').last().getByRole('button', { name: 'ترحيل وصرف' }).first().click();
  // the posting must be refused: a red banner, never the success text
  await expect(page.locator('main div.text-red-300, main div.text-rose-300').first()).toBeVisible({ timeout: 15_000 });
  expect(await banner(page)).not.toContain('تم ترحيل إذن التسليم وخصم المخزون بنجاح');
});
