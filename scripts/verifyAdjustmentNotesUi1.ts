// Verifies the adjustment-note screen (إشعارات إضافة/خصم) renders in both workspaces, shows the
// Egyptian Arabic naming by direction, and that the create form posts the fields the service needs.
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
const company = { id: 'comp-adj-1', nameAr: 'شركة اختبار الإشعارات', name: 'Adjust Co', code: 'ADJ-01', createdAt: '2026-01-01T00:00:00.000Z', isActive: true };
const customer = { id: 'c-1', code: 'C-01', nameAr: 'عميل الاختبار', isActive: true };
const supplier = { id: 's-1', code: 'S-01', nameAr: 'مورد الاختبار', isActive: true };
const postedInvoice = {
  id: 'sinv-1',
  invoiceNo: 'SINV-000024',
  customerId: 'c-1',
  customerNameAr: 'عميل الاختبار',
  status: 'posted',
  invoiceDate: '2026-12-02',
  subtotal: 1000,
  taxAmount: 0,
  totalAmount: 1000,
};

async function run() {
  console.log('=== verifyAdjustmentNotesUi1: adjustment notes screen ===');

  const panel = fs.readFileSync('src/components/adjustments/AdjustmentNotesPanel.tsx', 'utf8');
  const salesWs = fs.readFileSync('src/components/sales/SalesWorkspace.tsx', 'utf8');
  const purchWs = fs.readFileSync('src/components/purchasing/PurchasingWorkspace.tsx', 'utf8');
  assert(panel.includes('data-testid="adjustment-notes-panel"'), 'S1: the panel carries its test id');
  assert(/increase: 'إشعار إضافة/.test(panel) && /decrease: 'إشعار خصم/.test(panel), 'S2: Arabic naming is bound to the stored direction (إشعار إضافة = increase, إشعار خصم = decrease)');
  assert(panel.includes('<ModalError message={modalErr} />'), 'S3: the modal renders its own error banner');
  assert(salesWs.includes('tab-adjnotes') && purchWs.includes('tab-adjnotes'), 'S4: both workspaces expose the adjustment-notes tab');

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
    const context = await browser.newContext({ viewport: { width: 1400, height: 950 }, locale: 'ar' });
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (m: any) => {
      if (m.type() === 'error' && !m.text().includes('WebSocket') && !m.text().includes('hmr')) consoleErrors.push(m.text());
    });
    page.on('pageerror', (e: Error) => pageErrors.push(e.message));

    let postedBody: any = null;
    let notes: any[] = [];

    await page.route('**/api/**', (route: any) => {
      const req = route.request();
      const u = new URL(req.url()).pathname;
      const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (u.startsWith('/api/auth/me'))
        return json({ status: 'ok', user: { id: 'u1', username: 'adj_verify', role: 'company_admin' }, permissions: ['sales:read', 'sales:write', 'sales:post', 'purchasing:read', 'purchasing:write', 'purchasing:post'], memberships: [{ companyId: company.id, role: 'company_admin' }] });
      if (u.startsWith('/api/companies')) return json({ status: 'ok', companies: [company] });
      if (u.endsWith('/settings')) return json({ status: 'ok', settings: { companyId: company.id, defaultCurrencyCode: 'EGP', timezone: 'Africa/Cairo', fiscalYearStartMonth: 1, fiscalYearStartDay: 1 } });
      if (u.endsWith('/org-units')) return json({ status: 'ok', orgUnits: [] });
      if (u.endsWith('/custom-fields')) return json({ status: 'ok', fields: [] });
      if (u === '/api/sales/customers') return json({ status: 'ok', customers: [customer] });
      if (u === '/api/sales/invoices') return json({ status: 'ok', invoices: [postedInvoice] });
      if (u === '/api/sales/adjustment-notes' && req.method() === 'POST') {
        postedBody = JSON.parse(req.postData() || '{}');
        notes = [
          {
            id: 'adj-1',
            noteNo: 'ADJN-000001',
            direction: postedBody.direction,
            partyType: 'customer',
            customerId: customer.id,
            supplierId: null,
            salesInvoiceId: postedBody.invoiceId,
            supplierInvoiceId: null,
            noteDate: postedBody.noteDate,
            reason: postedBody.reason,
            netAmount: '100.00',
            taxAmount: '14.00',
            totalAmount: '114.00',
            status: 'posted',
            journalEntryId: 'je-1',
          },
        ];
        return json({ status: 'ok', note: notes[0] }, 201);
      }
      if (u === '/api/sales/adjustment-notes') return json({ status: 'ok', notes });
      if (u === '/api/purchasing/suppliers') return json({ status: 'ok', suppliers: [supplier] });
      if (u === '/api/purchasing/supplier-invoices') return json({ status: 'ok', invoices: [] });
      if (u === '/api/purchasing/adjustment-notes') return json({ status: 'ok', notes: [] });
      if (u.startsWith('/api/purchasing/')) return json({ status: 'ok', returns: [], grns: [], invoices: [], payments: [], purchaseOrders: [], suppliers: [supplier], policy: null });
      if (u.startsWith('/api/sales/')) return json({ status: 'ok', returns: [], deliveries: [], collections: [], invoices: [postedInvoice], customers: [customer] });
      if (u.startsWith('/api/inventory/')) return json({ status: 'ok', items: [], balances: [], movements: [], warehouses: [] });
      if (u.startsWith('/api/accounting/')) return json({ status: 'ok', accounts: [], journals: [], periods: [], events: [] });
      if (u === '/api/cash/registers') return json({ status: 'ok', registers: [] });
      return json({ status: 'ok' });
    });

    await page.addInitScript((id: string) => {
      try {
        for (const k of ['an.sales.selectedCompanyId', 'an.purchasing.selectedCompanyId', 'an.companies.selectedCompanyId']) {
          window.localStorage.setItem(k, id);
        }
      } catch {
        /* ignore */
      }
    }, company.id);

    await page.goto(APP, { waitUntil: 'networkidle' });
    await page.locator('aside').waitFor({ state: 'attached', timeout: 15000 });
    await page.locator('aside').getByText('المبيعات', { exact: true }).first().click();
    await page.waitForTimeout(700);

    await page.getByRole('button', { name: /إشعارات إضافة\/خصم/ }).first().click();
    await page.waitForTimeout(400);
    const panelLoc = page.locator('[data-testid="adjustment-notes-panel"]');
    await panelLoc.waitFor({ state: 'visible', timeout: 8000 });
    assert(await panelLoc.isVisible(), 'U1: the adjustment-notes panel opens from the sales workspace');
    assert(await panelLoc.getByText('لا توجد إشعارات تسوية حتى الآن.').isVisible(), 'U2: an empty list says so in Arabic');

    await panelLoc.getByRole('button', { name: 'إشعار تسوية جديد' }).click();
    const modal = page.locator('div.fixed.inset-0').last();
    await modal.waitFor({ state: 'visible', timeout: 5000 });
    assert(await modal.isVisible(), 'U3: the create form opens');

    const options = await modal.locator('select[aria-label="نوع الإشعار"] option').allTextContents();
    assert(
      options.some((o: string) => o.includes('إشعار إضافة')) && options.some((o: string) => o.includes('إشعار خصم')),
      'U4: the direction choices use the Egyptian names (إشعار إضافة / إشعار خصم)'
    );

    // Empty submit must show the Arabic message inside the modal, not behind it.
    await modal.getByRole('button', { name: 'حفظ كمسودة' }).click();
    await page.waitForTimeout(300);
    const modalError = modal.locator('[data-testid="modal-error"]');
    await modalError.waitFor({ state: 'visible', timeout: 4000 });
    assert(/اختر الفاتورة الأصلية/.test(await modalError.innerText()), 'U5: saving without an invoice shows an Arabic error inside the modal');

    await modal.locator('select[aria-label="فاتورة المبيعات"]').selectOption('sinv-1');
    await modal.locator('select[aria-label="نوع الإشعار"]').selectOption('decrease');
    await modal.locator('input[aria-label="القيمة قبل الضريبة"]').fill('100');
    await modal.locator('input[aria-label="قيمة الضريبة"]').fill('14');
    await modal.locator('input[aria-label="سبب الإشعار"]').fill('خصم إضافي متفق عليه');
    await modal.getByRole('button', { name: 'حفظ كمسودة' }).click();
    await page.waitForTimeout(600);

    assert(
      postedBody &&
        postedBody.direction === 'decrease' &&
        postedBody.invoiceId === 'sinv-1' &&
        Number(postedBody.netAmount) === 100 &&
        Number(postedBody.taxAmount) === 14 &&
        postedBody.reason === 'خصم إضافي متفق عليه',
      `U6: the create call carries direction, invoice, amounts and reason (${JSON.stringify(postedBody)})`
    );
    assert(await panelLoc.getByText('تم حفظ الإشعار كمسودة').isVisible(), 'U7: success is confirmed in Arabic');
    assert(await panelLoc.getByText('ADJN-000001').isVisible(), 'U8: the new note appears in the list with its number');
    assert(await panelLoc.getByText('إشعار خصم (تخفيض)').isVisible(), 'U9: the row shows the Arabic name for a decrease');

    const shotDir = fs.existsSync('/downloads') ? '/downloads' : '/tmp';
    await page.screenshot({ path: `${shotDir}/adjnote-panel-sales.png`, fullPage: false });

    // The supplier side shows the same screen with the supplier invoice column.
    await page.locator('aside').getByText('المشتريات', { exact: true }).first().click();
    await page.waitForTimeout(800);
    await page.getByRole('button', { name: /إشعارات إضافة\/خصم/ }).first().click();
    await page.waitForTimeout(400);
    const purchPanel = page.locator('[data-testid="adjustment-notes-panel"]');
    await purchPanel.waitFor({ state: 'visible', timeout: 8000 });
    assert(await purchPanel.getByText('فاتورة المورد').isVisible(), 'U10: the supplier screen labels the original document as a supplier invoice');
    await page.screenshot({ path: `${shotDir}/adjnote-panel-supplier.png`, fullPage: false });

    assert(consoleErrors.length === 0, `U11: zero console errors (${consoleErrors.join(' | ')})`);
    assert(pageErrors.length === 0, `U12: zero page errors (${pageErrors.join(' | ')})`);

    console.log('[PASS] verifyAdjustmentNotesUi1 COMPLETE: static 4/4 | browser U1..U12 12/12');
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
