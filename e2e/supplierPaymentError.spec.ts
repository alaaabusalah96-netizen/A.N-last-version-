import { test, expect, type Page, type Locator } from 'playwright/test';

// A127 (warehouse tester): a rejected supplier cash payment used to print its message on the page
// behind the payment modal, with no role=alert, so the person never saw why the voucher was refused.
// This spec drives the real screen and asserts the rejection is rendered INSIDE the modal, is an alert,
// is not clipped by the modal, and that no voucher was created.
// Needs scripts/seedE2ePurchasing.ts (company, accounts, warehouse, item, cash register with 5000).
const USER = process.env.E2E_PURCH_ADMIN_USERNAME || '';
const PASS = process.env.E2E_PURCH_PASSWORD || '';

const modal = (page: Page) => page.locator('.fixed').last();
const field = (scope: Locator, label: string) => scope.locator('label', { hasText: label }).first().locator('xpath=following-sibling::*[1]');
const banner = async (page: Page) => (await page.locator('main div.text-emerald-300, main div.text-red-300').allTextContents()).join(' ');
const tab = (page: Page, name: RegExp) => page.locator('main').getByRole('button', { name }).first().click();
const shots = process.env.E2E_SHOTS_DIR || '.test-reports/e2e-shots';

async function openPurchasing(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  await page.locator('aside').getByRole('button', { name: 'المشتريات', exact: true }).click();
  await expect(page.getByRole('button', { name: 'أمر شراء جديد' })).toBeVisible({ timeout: 15_000 });
}

test.describe.configure({ mode: 'serial' });
test.beforeAll(() => {
  if (!USER || !PASS) throw new Error('BLOCKED: E2E_PURCH_ADMIN_USERNAME / E2E_PURCH_PASSWORD are not set (run scripts/seedE2ePurchasing.ts first).');
});

test('A127: a rejected payment shows its error inside the payment modal, as an alert', async ({ page }) => {
  await openPurchasing(page);

  // A screen with no confirmed company must say so in the selector instead of showing a company it did not pick.
  const companySelect = page.getByTestId('purchasing-company-select');
  await expect(companySelect).toBeVisible();
  await expect(companySelect).toHaveValue('');
  await expect(companySelect.locator('option').first()).toHaveText('-- اختر الشركة --');

  const companyName = process.env.E2E_COMPANY_NAME || '';
  const options = await companySelect.locator('option').evaluateAll((els) =>
    els.map((e) => ({ value: (e as HTMLOptionElement).value, text: (e.textContent || '').trim() })));
  const target = companyName ? options.find((o) => o.value && o.text.includes(companyName)) : undefined;
  await companySelect.selectOption(target ? target.value : { index: 1 });
  await expect(companySelect).not.toHaveValue('');
  await expect(page.getByText('جلسة نشطة')).toBeVisible();

  // supplier + purchase order 6 x 10 = 60
  await page.getByRole('button', { name: 'إضافة مورد' }).click();
  await field(modal(page), 'كود المورد').fill('SUP-A127');
  await field(modal(page), 'اسم المورد').fill('مورد A127');
  await modal(page).locator('button[type=submit]').click();
  await expect(page.getByText('SUP-A127').first()).toBeVisible({ timeout: 15_000 });

  await page.getByRole('button', { name: 'أمر شراء جديد' }).click();
  await field(modal(page), 'المورد').selectOption({ index: 1 });
  await modal(page).locator('select').nth(1).selectOption({ index: 1 });
  await modal(page).getByPlaceholder('الكمية').fill('6');
  await modal(page).getByPlaceholder('التكلفة (اختياري)').fill('10');
  await modal(page).locator('button[type=submit]').click();
  await tab(page, /أوامر الشراء/);
  await expect.poll(() => banner(page)).toContain('أمر الشراء');
  await page.locator('main table').last().getByRole('button', { name: 'اعتماد' }).click();
  await expect(page.locator('main table').last()).toContainText('معتمد', { timeout: 15_000 });

  // goods receipt of 6, posted
  await page.getByRole('button', { name: 'سند استلام جديد' }).click();
  await field(modal(page), 'الربط بأمر شراء').selectOption({ index: 1 });
  await field(modal(page), 'مستودع الاستلام').selectOption({ index: 1 });
  await modal(page).getByPlaceholder('الكمية').first().fill('6');
  await modal(page).locator('button[type=submit]').click();
  await expect.poll(() => banner(page)).toContain('سند استلام');
  await tab(page, /سندات استلام البضائع/);
  await page.locator('main table').last().getByRole('button', { name: 'رحّل للمخزون' }).click();
  await expect(page.locator('main table').last()).toContainText(/مرح/, { timeout: 15_000 });

  // supplier invoice for the full 60, posted
  await page.getByRole('button', { name: 'فاتورة مورد جديدة' }).click();
  await field(modal(page), 'المورد').selectOption({ index: 1 });
  await field(modal(page), 'رقم فاتورة المورد').fill('SUP-A127-INV');
  await expect(modal(page).locator('input[inputmode=decimal]').first()).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('invoice-select-all').click();
  await modal(page).locator('button[type=submit]').click();
  await expect.poll(() => banner(page)).toContain('مسودة');
  await tab(page, /فواتير الموردين/);
  const invRow = page.locator('main table').last().locator('tr', { hasText: 'SUP-A127-INV' });
  await invRow.getByRole('button', { name: 'ترحيل', exact: true }).click();
  await page.getByTestId('confirm-yes').click();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toContain('تم ترحيل فاتورة المورد');
  await expect(invRow).toContainText(/مرح/);

  // pay 61 against a balance of 60 -> rejected
  await page.getByRole('button', { name: 'سداد مورد نقداً' }).click();
  const dialog = page.getByTestId('supplier-payment-modal');
  await expect(dialog).toBeVisible();
  await field(dialog, 'المورد').selectOption({ index: 1 });
  const selects = dialog.locator('select');
  await expect(selects.nth(1).locator('option').nth(1)).toContainText('الرصيد المتبقي: 60.00', { timeout: 10_000 });
  await selects.nth(1).selectOption({ index: 1 });
  await selects.nth(2).selectOption({ index: 1 });
  await dialog.getByTestId('payment-line-amount').first().fill('61');
  await dialog.locator('button[type=submit]').click();

  // the rejection must live inside the modal and be announced as an alert
  const alert = dialog.getByRole('alert');
  await expect(alert).toBeVisible({ timeout: 15_000 });
  await expect(alert).toContainText('يتجاوز الرصيد المتبقي المفتوح للفاتورة');
  await expect(alert).toContainText('60.00');
  await expect(page.getByTestId('purchasing-page-error')).toHaveCount(0);

  // and it must not be painted outside/behind the modal
  const box = await alert.boundingBox();
  const dbox = await dialog.boundingBox();
  expect(box && dbox).toBeTruthy();
  expect(box!.y).toBeGreaterThanOrEqual(dbox!.y);
  expect(box!.y + box!.height).toBeLessThanOrEqual(dbox!.y + dbox!.height + 1);
  expect(box!.x).toBeGreaterThanOrEqual(dbox!.x);
  expect(box!.x + box!.width).toBeLessThanOrEqual(dbox!.x + dbox!.width + 1);
  await page.screenshot({ path: `${shots}/a127-payment-error-in-modal.png` });

  // the modal stays open and no voucher was created
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'إلغاء' }).click();
  await expect(dialog).toHaveCount(0);
  await tab(page, /سداد الموردين نقداً/);
  await expect(page.locator('main table').last().locator('tr', { hasText: 'SUP-A127-INV' })).toHaveCount(0);
});
