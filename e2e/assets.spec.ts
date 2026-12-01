import { test, expect, type Page, type Browser } from 'playwright/test';
import { selectSeededCompany, companyIdsSeen } from './helpers/companySelection.js';

// Needs scripts/seedE2eAssets.ts to have run (company, assets with posted depreciation, an impaired asset).
const COMPANY = process.env.E2E_COMPANY_NAME || 'شركة e2e أصول';
const ADMIN = process.env.E2E_ASSETS_ADMIN_USERNAME || '';
let companyId = '';
const PASS = process.env.E2E_ASSETS_PASSWORD || '';

async function openAssets(page: Page, user: string, pass: string, relogin = true) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  if (relogin) {
    await page.locator('input[type="text"]').fill(user);
    await page.locator('input[type="password"]').fill(pass);
    await page.locator('button[type="submit"]').click();
  }
  await expect(page.locator('aside')).toBeVisible({ timeout: 20_000 });
  companyId = await selectSeededCompany(page, 'assets');
  await page.locator('aside').getByRole('button', { name: 'الأصول الثابتة', exact: true }).click();
  await expect.poll(() => companyIdsSeen(page)).toContain(companyId);
  const sel = page.getByLabel('الشركة').first();
  await expect(sel).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await sel.locator('option').allTextContents()).some((t) => t.includes(COMPANY)), { timeout: 15_000 }).toBe(true);
  const label = (await sel.locator('option').allTextContents()).find((t) => t.includes(COMPANY))!;
  await sel.selectOption({ label });
  await expect(page.locator('[data-testid=fa-part-replacement]')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('PUMP-1').first()).toBeVisible({ timeout: 15_000 });
}

const api = (page: Page, method: string, path: string, body?: unknown) => page.evaluate(async ({ method, path, body }) => {
  const m = document.cookie.match(/an_csrf=([^;]+)/);
  const res = await fetch(path, { method, credentials: 'include', headers: { 'Content-Type': 'application/json', 'x-csrf-token': m ? decodeURIComponent(m[1]) : '' }, body: body ? JSON.stringify(body) : undefined });
  return { s: res.status, j: await res.json().catch(() => ({})) };
}, { method, path, body });

const msg = async (page: Page) => (await page.locator('[data-testid=fa-msg], [data-testid=fa-err]').allTextContents()).join(' ');

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => { if (!ADMIN || !PASS) throw new Error('BLOCKED: E2E_ASSETS_ADMIN_USERNAME / E2E_ASSETS_PASSWORD are not set (run scripts/seedE2eAssets.ts first).'); });

test('wrong password is refused with a message and no session', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"]').fill(ADMIN);
  await page.locator('input[type="password"]').fill('definitely-wrong-password');
  const resP = page.waitForResponse((r) => r.url().includes('/api/auth/login') && r.request().method() === 'POST');
  await page.locator('button[type="submit"]').click();
  expect((await resP).status()).toBe(401);
  await expect(page.locator('aside')).toHaveCount(0);
});

test('refusals show a plain Arabic reason and change nothing', async ({ page }) => {
  await openAssets(page, ADMIN, PASS);
  const pick = (n: string) => page.getByLabel('الأصل الذي يُستبدل جزء منه').selectOption({ label: `${n} ${n}` });
  const opts = await page.getByLabel('الأصل الذي يُستبدل جزء منه').locator('option').allTextContents();
  expect(opts.some((t) => t.startsWith('IMP-1')), 'impaired asset is not offered').toBe(false);
  await pick('PUMP-1');
  await page.getByLabel('تاريخ الاستبدال').fill('2026-04-10');
  await page.getByLabel('تكلفة الجزء القديم', { exact: true }).fill('24000');
  await page.getByRole('button', { name: 'استبدال الجزء' }).click();
  await expect.poll(() => msg(page), { timeout: 20_000 }).toContain('اكتب أساس تكلفة الجزء المستبدل');
  await page.getByLabel('أساس تكلفة الجزء القديم').fill('فاتورة الشراء الأصلية رقم 77');
  await page.getByRole('button', { name: 'استبدال الجزء' }).click();
  await expect.poll(() => msg(page), { timeout: 20_000 }).toContain('حساب خسارة استبدال الجزء');
  // a date inside a month that already has posted depreciation
  const lo = await page.getByLabel('حساب ربح أو خسارة الاستبدال').locator('option').allTextContents();
  await page.getByLabel('حساب ربح أو خسارة الاستبدال').selectOption({ label: lo.find((t) => t.startsWith('5410'))! });
  await page.getByLabel('تاريخ الاستبدال').fill('2026-03-15');
  await page.getByLabel('رقم الجزء الجديد').fill('PUMP-X'); await page.getByLabel('اسم الجزء الجديد').fill('x');
  await page.getByLabel('تكلفة الجزء الجديد', { exact: true }).fill('1000'); await page.getByLabel('عمر الجزء الجديد بالأشهر').fill('12');
  await page.getByLabel('بدء إهلاك الجزء الجديد').selectOption('in_service_month'); await page.getByLabel('طريقة إهلاك الجزء الجديد').selectOption('straight_line');
  await page.getByRole('button', { name: 'استبدال الجزء' }).click();
  await expect.poll(() => msg(page), { timeout: 20_000 }).toContain('مرحَّل إهلاكه');
  expect(await msg(page)).not.toMatch(/content\.|undefined|\[object|Error:/);
  await expect(page.locator('[data-testid=fa-part-replacement] tbody')).toContainText('لا توجد عمليات استبدال');
});

test('part replacement from the screen: cost, loss, next depreciation', async ({ page }) => {
  await openAssets(page, ADMIN, PASS);
  await page.getByLabel('الأصل الذي يُستبدل جزء منه').selectOption({ label: 'PUMP-1 PUMP-1' });
  await page.getByLabel('تاريخ الاستبدال').fill('2026-04-10');
  await page.getByLabel('تكلفة الجزء القديم', { exact: true }).fill('24000');
  await page.getByLabel('أساس تكلفة الجزء القديم').fill('فاتورة الشراء الأصلية رقم 77');
  const lo = await page.getByLabel('حساب ربح أو خسارة الاستبدال').locator('option').allTextContents();
  await page.getByLabel('حساب ربح أو خسارة الاستبدال').selectOption({ label: lo.find((t) => t.startsWith('5410'))! });
  await page.getByLabel('رقم الجزء الجديد').fill('PUMP-1-N1'); await page.getByLabel('اسم الجزء الجديد').fill('محرك جديد');
  await page.getByLabel('تكلفة الجزء الجديد', { exact: true }).fill('30000'); await page.getByLabel('عمر الجزء الجديد بالأشهر').fill('60');
  await page.getByLabel('بدء إهلاك الجزء الجديد').selectOption('in_service_month'); await page.getByLabel('طريقة إهلاك الجزء الجديد').selectOption('straight_line');
  await page.getByRole('button', { name: 'استبدال الجزء' }).click();
  // 3 months x 1000 charged: share 3000 x 24000 / 120000 = 600, carrying 23400
  await expect.poll(() => msg(page), { timeout: 20_000 }).toContain('خسارة 23400.00');
  expect(await msg(page)).toContain('تكلفة الأصل بعد الاستبدال 96000.00');
  await expect(page.locator('[data-testid=fa-part-replacement] tbody')).toContainText('600.00 (بالتناسب)');
  // next month: PUMP-1 (96000 - 2400) / 117 = 800 and the new part 30000 / 60 = 500
  await page.getByLabel('نهاية الشهر').fill('2026-04-30');
  await page.getByRole('button', { name: 'معاينة' }).click();
  const prev = page.locator('[data-testid=fa-preview]');
  await expect(prev).toContainText('PUMP-1-N1', { timeout: 15_000 });
  await expect(prev.locator('tr', { hasText: 'PUMP-1-N1' })).toContainText('500.00');
  await expect(prev.locator('tr', { hasText: /PUMP-1(?!-)/ })).toContainText('800.00');
});

test('sale of an asset from the screen shows the gain', async ({ page }) => {
  await openAssets(page, ADMIN, PASS);
  await page.getByLabel('الأصل المستبعد').selectOption({ label: 'SELL-1 SELL-1' });
  await page.getByLabel('تاريخ الاستبعاد').fill('2026-04-20');
  await page.getByLabel('نوع الاستبعاد').selectOption('sale');
  await page.getByLabel('قيمة البيع', { exact: true }).fill('58000');
  const po = await page.getByLabel('حساب استلام قيمة البيع').locator('option').allTextContents();
  await page.getByLabel('حساب استلام قيمة البيع').selectOption({ label: po.find((t) => t.startsWith('1010'))! });
  const lo = await page.getByLabel('حساب ربح أو خسارة الاستبعاد').locator('option').allTextContents();
  await page.getByLabel('حساب ربح أو خسارة الاستبعاد').selectOption({ label: lo.find((t) => t.startsWith('4410'))! });
  await page.getByRole('button', { name: 'تسجيل الاستبعاد' }).click();
  // April depreciation is not posted yet: the screen refuses until it is
  await expect.poll(() => msg(page), { timeout: 20_000 }).toContain('رحّل إهلاك شهر الاستبعاد أولاً');
  await page.getByLabel('تاريخ الاستبعاد').fill('2026-03-20');
  await page.getByRole('button', { name: 'تسجيل الاستبعاد' }).click();
  await expect.poll(() => msg(page), { timeout: 20_000 }).toContain('تم استبعاد الأصل');
  expect(await msg(page)).toContain('القيمة الدفترية 57000.00'); expect(await msg(page)).toContain('ربح 1000.00');
  await expect(page.locator('[data-testid=fa-disposal] tbody')).toContainText('SELL-1');
});

test('impairment reversal from the screen: refusal in plain Arabic, then a reversal that stops at the cap', async ({ page }) => {
  await openAssets(page, ADMIN, PASS);
  const companies = await api(page, 'GET', '/api/companies');
  const co = (companies.j.companies || []).find((c: any) => String(c.nameAr).includes(COMPANY));
  expect(co, 'seeded company exists').toBeTruthy();
  const run = await api(page, 'POST', '/api/fixed-assets/depreciation/run', { companyId: co.id, periodEnd: '2026-04-30' });
  expect(run.s, JSON.stringify(run.j).slice(0, 200)).toBe(201);
  await openAssets(page, ADMIN, PASS, false);
  const sec = page.locator('[data-testid=fa-impairment]');
  await sec.getByLabel('الأصل المضمحل').selectOption({ label: 'IMP-1 IMP-1' }).catch(async () => {
    const o = await sec.getByLabel('الأصل المضمحل').locator('option').allTextContents();
    await sec.getByLabel('الأصل المضمحل').selectOption({ label: o.find((x) => x.startsWith('IMP-1'))! });
  });
  await sec.getByLabel('تاريخ اختبار الاضمحلال').fill('2026-04-30');
  await sec.getByLabel('المبلغ القابل للاسترداد').fill('20000');
  await sec.getByRole('button', { name: 'رد خسارة اضمحلال' }).click();
  await expect.poll(() => msg(page), { timeout: 20_000 }).toContain('أساس الرد مطلوب');
  expect(await msg(page)).not.toMatch(/content\.|undefined|\[object|Error:/);
  await sec.getByLabel('أساس التقدير').fill('ارتفاع القيمة العادلة بعد تغيّر سعر السوق');
  await sec.getByRole('button', { name: 'رد خسارة اضمحلال' }).click();
  await expect.poll(() => msg(page), { timeout: 20_000 }).toContain('حساب إيراد');
  const go = await sec.getByLabel('حساب إيراد رد الاضمحلال').locator('option').allTextContents();
  await sec.getByLabel('حساب إيراد رد الاضمحلال').selectOption({ label: go.find((x) => x.startsWith('4410'))! });
  await sec.getByLabel('أول شهر للإهلاك بعد الاضمحلال').fill('2026-05-01');
  await sec.getByLabel('العمر المتبقي بعد الاضمحلال بالأشهر').fill('8');
  await sec.getByLabel('طريقة الإهلاك بعد الاضمحلال').selectOption('straight_line');
  await sec.getByRole('button', { name: 'رد خسارة اضمحلال' }).click();
  await expect.poll(() => msg(page), { timeout: 20_000 }).toContain('تم رد خسارة اضمحلال 3000.00');
  expect(await msg(page)).toContain('الحد الأقصى');
  await expect(page.locator('[data-testid=fa-reversals] tbody')).toContainText('IMP-1');
  await expect(page.locator('[data-testid=fa-reversals] tbody')).toContainText('8000.00');
});

test('a read-only user sees the tables but no write forms', async ({ page, browser }: { page: Page; browser: Browser }) => {
  // the admin creates a role and a user with assets:read only, through the same API the screen uses
  await openAssets(page, ADMIN, PASS);
  const companies = await api(page, 'GET', '/api/companies');
  const co = (companies.j.companies || []).find((c: any) => String(c.nameAr).includes(COMPANY));
  expect(co, 'seeded company exists').toBeTruthy();
  const suffix = Date.now().toString().slice(-6);
  const role = await api(page, 'POST', `/api/companies/${co.id}/roles`, { code: `e2e_ro_${suffix}`, nameAr: 'مطلع أصول', description: 'e2e' });
  expect(role.s).toBe(201);
  const rp = await api(page, 'PUT', `/api/companies/${co.id}/roles/${role.j.role.id}/permissions`, { permissions: ['company:read', 'accounting.accounts.read', 'assets:read'] });
  expect(rp.s).toBeLessThan(300);
  const uname = `e2e_ro_${suffix}`;
  const u = await api(page, 'POST', '/api/users', { username: uname, password: PASS, companyId: co.id, roleId: role.j.role.id });
  expect(u.s).toBe(201);
  const ctx = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 800 } });
  const p2 = await ctx.newPage();
  await p2.goto('/', { waitUntil: 'domcontentloaded' });
  await p2.locator('input[type="text"]').fill(uname); await p2.locator('input[type="password"]').fill(PASS);
  await p2.locator('button[type="submit"]').click();
  await expect(p2.locator('aside')).toBeVisible({ timeout: 20_000 });
  companyId = await selectSeededCompany(p2, 'assets');
  await p2.locator('aside').getByRole('button', { name: 'الأصول الثابتة', exact: true }).click();
  await expect(p2.locator('[data-testid=fa-part-replacement]')).toBeVisible({ timeout: 15_000 });
  await expect(p2.locator('[data-testid=fa-part-replacement] tbody')).toContainText('PUMP-1');
  await expect(p2.getByRole('button', { name: 'استبدال الجزء' })).toHaveCount(0);
  await expect(p2.getByRole('button', { name: 'تسجيل الاستبعاد' })).toHaveCount(0);
  await ctx.close();
});
