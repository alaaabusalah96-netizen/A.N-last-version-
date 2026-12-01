import { test, expect, type Page } from 'playwright/test';
import { selectSeededCompany } from './helpers/companySelection.js';

// Items CSV import through the real screen (inventory > items > import), against the sales seed company.
//   - a good file imports and the items exist afterwards
//   - duplicate codes inside the file are rejected on screen and nothing is saved
//   - an invalid file (missing name, wrong columns, oversized) is rejected and nothing is saved
//   - a file the server refuses (one code already exists) saves none of its rows
// Needs scripts/seedE2eSales.ts.
const USER = process.env.E2E_SALES_ADMIN_USERNAME || '';
const PASS = process.env.E2E_SALES_PASSWORD || '';
const RUN = `IMP${Date.now().toString(36).toUpperCase()}`;
let companyId = '';

test.describe.configure({ mode: 'serial' });
test.beforeAll(() => { if (!USER || !PASS) throw new Error('BLOCKED: E2E_SALES_ADMIN_USERNAME / E2E_SALES_PASSWORD are not set (run scripts/seedE2eSales.ts first).'); });

async function openImport(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  companyId = await selectSeededCompany(page, 'sales');
  await page.locator('aside').getByRole('button', { name: 'المخزون', exact: true }).click();
  await page.locator('main').getByRole('button', { name: /^الأصناف/ }).first().click();
  await page.getByTestId('items-csv-toggle').click();
}

const savedCodes = async (page: Page): Promise<string[]> => {
  const res = await page.request.get(`/api/inventory/items?companyId=${companyId}`);
  expect(res.ok()).toBe(true);
  const body = await res.json();
  return (body.items || []).map((i: any) => String(i.code)).filter((c: string) => c.startsWith(RUN));
};

const upload = (page: Page, name: string, content: string | Buffer) =>
  page.getByTestId('items-csv-file').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8') });

test('a good file (Arabic names, quoted comma, semicolon delimiter) imports and the items exist afterwards', async ({ page }) => {
  await openImport(page);
  expect(await savedCodes(page)).toEqual([]);
  await upload(page, 'good.csv', `\uFEFFالكود;الاسم;الوحدة\n${RUN}-1;"قلم, أزرق";قطعة\n${RUN}-2;دفتر;قطعة\n${RUN}-3;مسطرة;قطعة\n`);
  await expect(page.getByTestId('items-csv-summary')).toContainText('3 صنف صالح، 0 خطأ');
  await expect(page.getByTestId('items-csv-errors')).toHaveCount(0);
  await page.getByTestId('items-csv-submit').click();
  await expect.poll(async () => (await savedCodes(page)).sort().join(','), { timeout: 15_000 }).toBe(`${RUN}-1,${RUN}-2,${RUN}-3`);
});

test('duplicate codes inside the file are rejected on screen and nothing is saved', async ({ page }) => {
  await openImport(page);
  await upload(page, 'dup.csv', `code,name\n${RUN}-D1,صنف أ\n${RUN}-D2,صنف ب\n${RUN}-D1,صنف ج\n`);
  await expect(page.getByTestId('items-csv-errors')).toContainText('مكرر');
  await expect(page.getByTestId('items-csv-submit')).toHaveCount(0);
  expect((await savedCodes(page)).filter((c) => c.includes('-D'))).toEqual([]);
});

test('invalid files are rejected and nothing is saved: missing name, wrong columns, oversized', async ({ page }) => {
  await openImport(page);
  await upload(page, 'noname.csv', `code,name\n${RUN}-N1,\n`);
  await expect(page.getByTestId('items-csv-errors')).toContainText('الاسم مطلوب');
  await expect(page.getByTestId('items-csv-submit')).toHaveCount(0);

  await upload(page, 'cols.csv', `foo,bar\n${RUN}-N2,x\n`);
  await expect(page.getByTestId('items-csv-errors')).toContainText('الأعمدة المطلوبة');
  await expect(page.getByTestId('items-csv-submit')).toHaveCount(0);

  await upload(page, 'big.csv', Buffer.from(`code,name\n${'x'.repeat(300 * 1024)}\n`));
  await expect(page.getByTestId('items-csv-error')).toContainText('حجم الملف أكبر من الحد المسموح');
  await expect(page.getByTestId('items-csv-submit')).toHaveCount(0);
  expect((await savedCodes(page)).filter((c) => c.includes('-N'))).toEqual([]);
});

test('a file the server refuses (one code already exists) shows the error and saves none of its rows', async ({ page }) => {
  await openImport(page);
  await upload(page, 'clash.csv', `code,name\n${RUN}-C1,صنف جديد\n${RUN}-1,مكرر مع صنف موجود\n`);
  await expect(page.getByTestId('items-csv-summary')).toContainText('2 صنف صالح، 0 خطأ');
  await page.getByTestId('items-csv-submit').click();
  await expect(page.getByTestId('items-csv-error')).toBeVisible({ timeout: 15_000 });
  expect((await savedCodes(page)).filter((c) => c.includes('-C1'))).toEqual([]);
  expect((await savedCodes(page)).sort()).toEqual([`${RUN}-1`, `${RUN}-2`, `${RUN}-3`]);
});
