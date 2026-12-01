// Verifies the purchase-return screen starts every line at zero quantity,
// so saving without reviewing can never draft a return of the whole receipt.
import fs from 'fs';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

function assert(condition: boolean, label: string, details?: string) {
  if (!condition) throw new Error(`[FAIL] ${label}${details ? `: ${details}` : ''}`);
  console.log(`[PASS] ${label}`);
}

function resolvePlaywright(): any | null {
  for (const mod of ['playwright', 'playwright-core', '/usr/local/share/bun-global/node_modules/playwright-core', '/usr/local/lib/node_modules/playwright-core']) {
    try {
      return require(mod);
    } catch {
      // next
    }
  }
  return null;
}

function resolveChromium(): string | undefined {
  for (const p of [
    '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
    '/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-linux64/chrome-headless-shell',
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
  ]) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

const APP = process.env.APP_URL || 'http://127.0.0.1:3000';
const company = { id: 'comp-return-1', nameAr: 'شركة اختبار المرتجعات', name: 'Returns Co', code: 'RET-01', createdAt: '2026-01-01T00:00:00.000Z', isActive: true };
const supplier = { id: 'sup-1', code: 'SUP-01', nameAr: 'مورد الاختبار', name: 'Test supplier', isActive: true };
const returnableLines = [
  { grnId: 'grn-1', grnNo: 'GRN-0001', warehouseId: 'wh-1', grnLineId: 'gl-1', itemId: 'it-1', itemNameAr: 'صنف أول', returnableQty: 12, unitCost: 25 },
  { grnId: 'grn-1', grnNo: 'GRN-0001', warehouseId: 'wh-1', grnLineId: 'gl-2', itemId: 'it-2', itemNameAr: 'صنف ثانٍ', returnableQty: 7, unitCost: 10 },
];

async function run() {
  console.log('=== verifyPurchReturnPrefill1: purchase-return lines start at zero ===');
  const src = fs.readFileSync('src/components/purchasing/PurchasingWorkspace.tsx', 'utf8');
  assert(/qty: 0,/.test(src), 'S1: the return prefill sets qty to 0 in the source');
  assert(/Start at zero so saving without reviewing never drafts a return of the whole receipt/.test(src), 'S2: the intent is documented next to the prefill');

  const pw = resolvePlaywright();
  if (!pw) {
    console.log('[BLOCKED] playwright is not installed in this environment.');
    process.exit(2);
  }
  let reachable = false;
  try {
    reachable = (await fetch(`${APP}/api/health`, { signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    reachable = false;
  }
  if (!reachable) {
    console.log(`[BLOCKED] App server is not reachable at ${APP}. Start the app before running UI browser verification.`);
    process.exit(2);
  }
  if (process.env.VERIFY_SESSION_SHIM !== '1') {
    console.log('[BLOCKED] VERIFY_SESSION_SHIM=1 is required for deterministic UI browser verification.');
    process.exit(2);
  }

  const browser = await pw.chromium.launch({ headless: true, executablePath: resolveChromium(), args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ar' });
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (m: any) => {
      if (m.type() === 'error' && !m.text().includes('WebSocket') && !m.text().includes('hmr')) consoleErrors.push(m.text());
    });
    page.on('pageerror', (e: Error) => pageErrors.push(e.message));

    await page.route('**/api/**', (route: any) => {
      const u = new URL(route.request().url()).pathname;
      const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (u.startsWith('/api/auth/me'))
        return json({ status: 'ok', user: { id: 'u1', username: 'returns_verify', role: 'company_admin' }, permissions: ['purchasing:read', 'purchasing:write'], memberships: [{ companyId: company.id, role: 'company_admin' }] });
      if (u.startsWith('/api/companies')) return json({ status: 'ok', companies: [company] });
      if (u.endsWith('/settings')) return json({ status: 'ok', settings: { companyId: company.id, defaultCurrencyCode: 'SAR', timezone: 'Africa/Cairo', fiscalYearStartMonth: 1, fiscalYearStartDay: 1 } });
      if (u.endsWith('/org-units')) return json({ status: 'ok', orgUnits: [] });
      if (u.endsWith('/custom-fields')) return json({ status: 'ok', fields: [] });
      if (u === '/api/purchasing/suppliers') return json({ status: 'ok', suppliers: [supplier] });
      if (u === '/api/purchasing/returns/returnable') return json({ status: 'ok', returnableLines });
      if (u === '/api/inventory/warehouses') return json({ status: 'ok', warehouses: [{ id: 'wh-1', code: 'WH-1', nameAr: 'المخزن الرئيسي' }] });
      if (u.startsWith('/api/purchasing/')) return json({ status: 'ok', returns: [], grns: [], invoices: [], payments: [], purchaseOrders: [], suppliers: [supplier], policy: null });
      if (u.startsWith('/api/inventory/')) return json({ status: 'ok', items: [], balances: [], movements: [], warehouses: [] });
      if (u.startsWith('/api/accounting/')) return json({ status: 'ok', accounts: [], journals: [], periods: [], events: [] });
      if (u === '/api/cash/registers') return json({ status: 'ok', registers: [] });
      return json({ status: 'ok' });
    });

    await page.addInitScript((id: string) => {
      try {
        for (const k of ['an.purchasing.selectedCompanyId', 'an.companies.selectedCompanyId']) window.localStorage.setItem(k, id);
      } catch {
        /* ignore */
      }
    }, company.id);

    await page.goto(APP, { waitUntil: 'networkidle' });
    await page.locator('aside').waitFor({ state: 'attached', timeout: 15000 });
    await page.locator('aside').getByText('المشتريات', { exact: true }).first().click();
    await page.waitForTimeout(700);

    // U1: open the purchase-return screen
    await page.getByRole('button', { name: /مردودات المشتريات/ }).first().click();
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: 'مرتجع مشتريات جديد' }).first().click();
    await page.waitForTimeout(400);
    const modal = page.locator('div.fixed.inset-0').last();
    await modal.waitFor({ state: 'visible', timeout: 5000 });
    assert(await modal.isVisible(), 'U1: the purchase-return form opens');

    // U2: choose the supplier, then the receipt
    const selects = modal.locator('select');
    await selects.first().selectOption({ index: 1 });
    await page.waitForTimeout(500);
    await page.getByTestId('return-grn-select').selectOption('grn-1');
    await page.waitForTimeout(400);

    // U3: every prefilled line starts at zero, not at the returnable quantity
    const qtyInputs = modal.locator('input[type="number"]');
    const values = await qtyInputs.evaluateAll((els: Element[]) => els.map((e) => (e as HTMLInputElement).value));
    assert(values.length === 2, 'U2: both receipt lines are listed', JSON.stringify(values));
    assert(values.every((v: string) => Number(v) === 0), 'U3: every return line prefills with quantity 0', JSON.stringify(values));

    // U4: saving is blocked until the user deliberately raises a quantity
    const submit = modal.locator('button[type="submit"]').last();
    assert(await submit.isDisabled(), 'U4: saving is disabled while every line is zero');

    // U5: raising one line enables saving
    await qtyInputs.first().fill('3');
    await page.waitForTimeout(200);
    assert(await submit.isEnabled(), 'U5: saving becomes possible once a line quantity is raised');

    assert(consoleErrors.length === 0 && pageErrors.length === 0, 'U6: zero console.error and zero pageerror', JSON.stringify({ consoleErrors, pageErrors }));

    console.log('\n[PASS] verifyPurchReturnPrefill1 COMPLETE: static 2/2 | browser U1..U6 6/6');
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
