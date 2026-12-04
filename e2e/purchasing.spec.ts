import { test, expect, type Page, type Locator } from 'playwright/test';
import { selectSeededCompany, companyIdsSeen } from './helpers/companySelection.js';

// Needs scripts/seedE2ePurchasing.ts (company, accounts, warehouse, item, cash register with 5000).
const USER = process.env.E2E_PURCH_ADMIN_USERNAME || '';
let companyId = '';
const PASS = process.env.E2E_PURCH_PASSWORD || '';

const modal = (page: Page) => page.locator('.fixed').last();
// The forms use a <label> followed by its control (no htmlFor), so find the control that follows the label text.
const field = (scope: Locator, label: string) => scope.locator('label', { hasText: label }).first().locator('xpath=following-sibling::*[1]');
const banner = async (page: Page) => (await page.locator('main div.text-emerald-300, main div.text-red-300').allTextContents()).join(' ');


async function openPurchasing(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  companyId = await selectSeededCompany(page, 'purchasing');
  await page.locator('aside').getByRole('button', { name: 'المشتريات', exact: true }).click();
  await expect.poll(() => companyIdsSeen(page)).toContain(companyId);
  await expect(page.getByRole('button', { name: 'أمر شراء جديد' })).toBeVisible({ timeout: 15_000 });
}
const tab = (page: Page, name: RegExp) => page.locator('main').getByRole('button', { name }).first().click();

test.describe.configure({ mode: 'serial' });
test.beforeAll(() => { if (!USER || !PASS) throw new Error('BLOCKED: E2E_PURCH_ADMIN_USERNAME / E2E_PURCH_PASSWORD are not set (run scripts/seedE2ePurchasing.ts first).'); });

test('purchase cycle through the screens', async ({ page }) => {
  await openPurchasing(page);
  // supplier
  await page.getByRole('button', { name: 'إضافة مورد' }).click();
  await field(modal(page), 'كود المورد').fill('SUP-E2E');
  await field(modal(page), 'اسم المورد').fill('مورد الحديد e2e');
  await modal(page).locator('button[type=submit]').click();
  await expect(page.getByText('SUP-E2E').first()).toBeVisible({ timeout: 15_000 });
  // purchase order: 10 x 50
  await page.getByRole('button', { name: 'أمر شراء جديد' }).click();
  await field(modal(page), 'المورد').selectOption({ index: 1 });
  await modal(page).locator('select').nth(1).selectOption({ index: 1 });
  await modal(page).getByPlaceholder('الكمية').fill('10');
  await modal(page).getByPlaceholder('التكلفة (اختياري)').fill('50');
  await modal(page).locator('button[type=submit]').click();
  await tab(page, /أوامر الشراء/);
  await expect.poll(() => banner(page)).toContain('أمر الشراء');
  await page.locator('main table').last().getByRole('button', { name: 'اعتماد' }).click();
  await expect(page.locator('main table').last()).toContainText('معتمد', { timeout: 15_000 });
  // goods receipt of 6 against the order, then post it
  await page.getByRole('button', { name: 'سند استلام جديد' }).click();
  await field(modal(page), 'الربط بأمر شراء').selectOption({ index: 1 });
  await field(modal(page), 'مستودع الاستلام').selectOption({ index: 1 });
  await modal(page).getByPlaceholder('الكمية').first().fill('6');
  await modal(page).locator('button[type=submit]').click();
  await expect.poll(() => banner(page)).toContain('سند استلام');
  await tab(page, /سندات استلام البضائع/);
  await page.locator('main table').last().getByRole('button', { name: 'رحّل للمخزون' }).click();
  await expect(page.locator('main table').last()).toContainText(/مرح/, { timeout: 15_000 });
  const invoiceDraft = async (no: string, qty: string) => {
    await page.getByRole('button', { name: 'فاتورة مورد جديدة' }).click();
    await field(modal(page), 'المورد').selectOption({ index: 1 });
    await field(modal(page), 'رقم فاتورة المورد').fill(no);
    // The quantity field is type=text with inputMode=decimal so Arabic-Indic digits are accepted;
    // select it by its test id instead of by input type.
    const q = modal(page).getByTestId('invoice-line-qty').first();
    await expect(q).toBeVisible({ timeout: 10_000 });
    if (no === 'SUP-INV-1') {
      expect(await q.inputValue(), 'nothing is pre-selected: quantity starts at 0').toBe('0');
      await expect(page.getByTestId('invoice-select-counter')).toContainText('تم تحديد 0 من 1');
      await expect(modal(page).locator('button[type=submit]')).toBeDisabled();
      await page.screenshot({ path: `${process.env.E2E_SHOTS_DIR || '.test-reports/e2e-shots'}/10-invoice-nothing-selected.png` });
      await page.getByTestId('invoice-select-all').click();
      expect(await q.inputValue()).toBe('6');
      await expect(page.getByTestId('invoice-select-counter')).toContainText('تم تحديد 1 من 1');
      await page.screenshot({ path: `${process.env.E2E_SHOTS_DIR || '.test-reports/e2e-shots'}/11-invoice-select-all.png` });
      await page.getByTestId('invoice-select-none').click();
      expect(await q.inputValue()).toBe('0');
    }
    await q.fill(qty);
    if (Number(qty) > 6) expect(await q.inputValue(), 'the screen limits the quantity to what was received').toBe('6');
    await modal(page).locator('button[type=submit]').click();
    await expect.poll(() => banner(page)).toContain('مسودة');
  };
  await invoiceDraft('SUP-INV-1', '7');
  await tab(page, /فواتير الموردين/);
  const invRow = page.locator('main table').last().locator('tr', { hasText: 'SUP-INV-1' });
  await invRow.getByRole('button', { name: 'ترحيل', exact: true }).click();
  await page.getByTestId('confirm-yes').click();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toContain('تم ترحيل فاتورة المورد');
  await expect(invRow).toContainText(/مرح/);
  // nothing is left to invoice on the receipt
  await page.getByRole('button', { name: 'فاتورة مورد جديدة' }).click();
  await field(modal(page), 'المورد').selectOption({ index: 1 });
  await expect(modal(page)).toContainText('لا توجد');
  await modal(page).locator('div.border-b button').first().click();
  // payment screen
  await page.getByRole('button', { name: 'سداد مورد نقداً' }).click();
  await field(modal(page), 'المورد').selectOption({ index: 1 });
  const sels = modal(page).locator('select');
  await expect(sels.nth(1).locator('option').nth(1)).toContainText('الرصيد المتبقي: 300.00', { timeout: 10_000 });
  await sels.nth(1).selectOption({ index: 1 });
  await sels.nth(2).selectOption({ index: 1 });
  const amount = modal(page).getByTestId('payment-line-amount').first();
  await amount.fill('400');
  await modal(page).locator('button[type=submit]').click();
  // A127: the rejection must be announced inside the payment modal, not on the page behind its overlay.
  await expect(modal(page).getByRole('alert')).toContainText('يتجاوز الرصيد المتبقي المفتوح للفاتورة (300.00)');
  await amount.fill('300');
  await modal(page).locator('button[type=submit]').click();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toContain('مسودة سند السداد');
  await tab(page, /سداد الموردين نقداً/);
  const payRow = page.locator('main table').last().locator('tr', { hasText: 'SUP-INV-1' });
  await payRow.getByRole('button', { name: 'ترحيل', exact: true }).click();
  await page.getByTestId('confirm-yes').click();
  await expect.poll(() => banner(page), { timeout: 15_000 }).toContain('تم ترحيل');
  await expect(payRow).toContainText(/مرح/);
  await tab(page, /المستحقات المفتوحة/);
  const apRow = page.getByTestId('ap-open-items-table').locator('tbody tr').first();
  await expect(apRow).toContainText('مسدد بالكامل');
  await expect(apRow).toContainText(/300\.00[\s\S]*0\.00[\s\S]*300\.00[\s\S]*0\.00/);
  await page.locator('aside').getByRole('button', { name: 'الخزينة والعهد', exact: true }).click();
  await expect(page.locator('main table').first()).toContainText('4700.00', { timeout: 20_000 });
  await expect(page.locator('main table').first()).toContainText('REG-E2E');
});
