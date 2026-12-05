import fs from 'node:fs';
import { test, expect, type Page } from 'playwright/test';

// Item 7 / F-06 e2e coverage: the users-admin screen must never send a company-role user
// creation without a confirmed company, and must succeed once a company is picked.
//   - test 1 (fresh session, no confirmed company): the form refuses in Arabic and NO
//     POST /api/users request leaves the browser
//   - test 2 (admin picks the seeded company): creation succeeds and the user is listed
//     in that company's members
// Needs scripts/seedE2eSales.ts (seeds a platform admin plus one company).
// The CI database is disposable (NODE_ENV=test, C2_ALLOW_DISPOSABLE=1), so created users
// need no cleanup - same convention as the other specs.
const USER = process.env.E2E_SALES_ADMIN_USERNAME || '';
const PASS = process.env.E2E_SALES_PASSWORD || '';
const COMPANY_FILE = process.env.E2E_COMPANY_FILE || '.test-reports/e2e-company.json';

interface SeedFile { seed: string; id: string; code: string; nameAr: string }

function seededCompany(): SeedFile {
  if (!fs.existsSync(COMPANY_FILE)) throw new Error(`BLOCKED: ${COMPANY_FILE} is missing (run the sales seed first)`);
  const seeded = JSON.parse(fs.readFileSync(COMPANY_FILE, 'utf8')) as SeedFile;
  if (seeded.seed !== 'sales') throw new Error(`BLOCKED: ${COMPANY_FILE} was written by seed "${seeded.seed}", expected "sales"`);
  return seeded;
}

async function openUsersScreen(page: Page) {
  if (!USER || !PASS) throw new Error('BLOCKED: E2E_SALES_ADMIN_USERNAME / E2E_SALES_PASSWORD are required');
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(USER);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  await page.locator('aside').getByText('المستخدمون').click();
  await expect(page.getByText('إدارة المستخدمين')).toBeVisible({ timeout: 20_000 });
}

function createUserModal(page: Page) {
  return page.locator('div.fixed.inset-0', { has: page.getByText('إنشاء حساب مستخدم جديد') });
}

test('users admin: creating a company-role user without a confirmed company is refused and sends no request', async ({ page }) => {
  seededCompany(); // the seed must exist even though this test picks no company
  const createCalls: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().includes('/api/users')) createCalls.push(req.url());
  });

  await openUsersScreen(page);

  await page.getByRole('button', { name: 'مستخدم جديد', exact: true }).click();
  const modal = createUserModal(page);
  await expect(modal.getByText('إنشاء حساب مستخدم جديد')).toBeVisible();
  await modal.locator('input[type="text"]').fill(`e2e_block_${Date.now()}`);
  await modal.locator('input[type="password"]').fill('E2eUserPass12345');
  // the company select renders the first company visually, but nothing is confirmed yet:
  // submitting now must be refused locally with the Arabic guard message
  await modal.locator('select').first().waitFor({ state: 'visible', timeout: 20_000 });
  await modal.getByRole('button', { name: 'إنشاء المستخدم', exact: true }).click();
  await expect(page.getByText('اختر الشركة أولًا قبل إنشاء المستخدم')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('تم إنشاء المستخدم بنجاح')).toHaveCount(0);
  expect(createCalls, 'no user-creation request may leave the browser without a confirmed company').toEqual([]);
});

test('users admin: creating a company user after picking the seeded company succeeds and lists the user', async ({ page }) => {
  const company = seededCompany();
  const newUsername = `e2e_user_${Date.now()}`;

  await openUsersScreen(page);

  await page.getByRole('button', { name: 'مستخدم جديد', exact: true }).click();
  const modal = createUserModal(page);
  await expect(modal.getByText('إنشاء حساب مستخدم جديد')).toBeVisible();
  await modal.locator('input[type="text"]').fill(newUsername);
  await modal.locator('input[type="password"]').fill('E2eUserPass12345');
  const companySelect = modal.locator('select').first();
  await companySelect.waitFor({ state: 'visible', timeout: 20_000 });
  await companySelect.selectOption(company.id);
  const roleSelect = modal.locator('select').nth(1);
  await roleSelect.waitFor({ state: 'visible', timeout: 20_000 });
  await roleSelect.selectOption('legacy:company_user');
  await modal.getByRole('button', { name: 'إنشاء المستخدم', exact: true }).click();
  await expect(page.getByText('تم إنشاء المستخدم بنجاح')).toBeVisible({ timeout: 20_000 });
  // the users list is scoped to the selected company, so seeing the username there
  // proves the membership was created in the seeded company
  await expect(page.getByText(newUsername)).toBeVisible({ timeout: 20_000 });
});
