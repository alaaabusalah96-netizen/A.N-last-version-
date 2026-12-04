import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

let failures = 0;
function assert(condition: boolean, label: string, details?: string) {
  if (!condition) {
    failures += 1;
    throw new Error(`[FAIL] ${label}${details ? `: ${details}` : ''}`);
  }
  console.log(`[PASS] ${label}`);
}

function resolvePlaywright(): any | null {
  const candidates = [
    'playwright',
    'playwright-core',
    '/usr/local/share/bun-global/node_modules/playwright-core',
    '/usr/local/lib/node_modules/playwright-core',
  ];
  for (const mod of candidates) {
    try {
      return require(mod);
    } catch {
      // try next
    }
  }
  return null;
}

function resolveChromiumExecutable(pw?: any): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH && fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH)) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const known = [
    '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
    '/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-linux64/chrome-headless-shell',
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
  ];
  for (const p of known) {
    if (fs.existsSync(p)) return p;
  }
  if (pw && typeof pw.chromium?.executablePath === 'function') {
    try {
      const pwPath = pw.chromium.executablePath();
      if (pwPath && fs.existsSync(pwPath)) return pwPath;
    } catch {
      // ignore
    }
  }
  return undefined;
}

async function isServerReachable(url: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

const APP_URL = process.env.APP_URL || 'http://127.0.0.1:3000';

async function staticChecks() {
  console.log('=== Static checks S1..S5 ===');
  const rootDir = process.cwd();
  const src = fs.readFileSync(path.join(rootDir, 'src/components/purchasing/PurchasingWorkspace.tsx'), 'utf8');

  assert(src.includes('/api/purchasing/ap/credit-refunds'), 'S1: refund voucher API is wired into the purchasing screen');
  assert(src.includes('/api/purchasing/ap/credit-notes'), 'S2: credit note API is wired into the purchasing screen');
  assert(
    src.includes('data-testid="refund-supplier-credit"') && src.includes('data-testid="issue-supplier-credit-note"'),
    'S3: both actions have stable test hooks'
  );
  assert(
    src.includes('سند استرداد رصيد المورد نقداً') && src.includes('إشعار دائن من المورد'),
    'S4: Arabic titles for both screens exist'
  );
  const migrations = fs.readdirSync(path.join(rootDir, 'database/migrations'));
  assert(
    migrations.some((f) => f.startsWith('111_')) && migrations.some((f) => f.startsWith('112_')),
    'S5: migrations 111 and 112 are present'
  );
  console.log(`Static checks 5/5 PASS`);
}

interface RecordedPost {
  path: string;
  body: any;
}

async function run() {
  await staticChecks();

  const pw = resolvePlaywright();
  if (!pw) {
    console.log('[BLOCKED] playwright is not installed in this environment.');
    process.exit(2);
  }
  const executablePath = resolveChromiumExecutable(pw);
  const reachable = await isServerReachable(`${APP_URL}/api/health`);
  if (!reachable) {
    console.log(`[BLOCKED] App server is not reachable at ${APP_URL}. Start the app before running UI browser verification.`);
    process.exit(2);
  }
  if (process.env.VERIFY_SESSION_SHIM !== '1') {
    console.log('[BLOCKED] VERIFY_SESSION_SHIM=1 is required for deterministic UI browser verification.');
    process.exit(2);
  }

  const company = {
    id: 'comp-purch-credit-1',
    nameAr: 'شركة النور للتجارة والتوزيع',
    name: 'شركة النور للتجارة والتوزيع',
    code: 'NOUR-01',
    createdAt: '2026-01-01T00:00:00.000Z',
    isActive: true,
  };
  const supplier = { id: 'sup-1', companyId: company.id, code: 'SUP-01', nameAr: 'مؤسسة الرياض للتوريدات', name: 'Riyadh Supplies', isActive: true };
  const invoice = {
    invoiceId: 'inv-credit-1',
    supplierId: supplier.id,
    supplierCode: supplier.code,
    supplierNameAr: supplier.nameAr,
    supplierInvoiceNo: 'SI-9001',
    invoiceNo: 'SI-9001',
    invoiceDate: '2026-02-01',
    dueDate: '2026-03-01',
    invoiceTotal: 1000,
    creditedReturnTotal: 0,
    paidPaymentTotal: 1000,
    creditAppliedNet: 0,
    signedBalance: 0,
    remainingOpenAmount: 0,
    supplierCreditAmount: 300,
    paymentStatus: 'paid',
    agingDays: 12,
  };
  const accounts = [
    { id: 'acc-ap', companyId: company.id, code: '2101', nameAr: 'ذمم الموردين', name: 'AP', type: 'liability', isPostable: true, isActive: true, reservedRole: 'supplier_control' },
    { id: 'acc-exp', companyId: company.id, code: '5101', nameAr: 'خصم مكتسب من الموردين', name: 'Purchase discount', type: 'expense', isPostable: true, isActive: true, reservedRole: null },
  ];
  const registers = [
    { id: 'reg-1', companyId: company.id, code: 'CASH-01', nameAr: 'الخزينة الرئيسية', name: 'Main cash', isActive: true, currentBalance: 5000 },
  ];

  const posts: RecordedPost[] = [];
  const refunds: any[] = [];
  const notes: any[] = [];
  let refundFailNext = true;

  const chromium = pw.chromium;
  const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  let expectingIntentionalHttpError = false;

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ar' });
    const page = await context.newPage();
    page.on('console', (msg: any) => {
      if (
        msg.type() === 'error' &&
        !msg.text().includes('WebSocket') &&
        !msg.text().includes('hmr') &&
        !(expectingIntentionalHttpError && msg.text().includes('Failed to load resource'))
      ) {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err: Error) => pageErrors.push(err.message));

    await page.route('**/api/**', async (route: any) => {
      const req = route.request();
      const url = new URL(req.url());
      const p = url.pathname;
      const method = req.method().toUpperCase();
      const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      const body = () => {
        try {
          return JSON.parse(req.postData() || '{}');
        } catch {
          return {};
        }
      };

      if (p.startsWith('/api/auth/csrf')) return json({ status: 'ok', csrfToken: 'verify-csrf-token' });
      if (p.startsWith('/api/auth/me'))
        return json({
          status: 'ok',
          user: { id: 'usr-purch-1', username: 'purchasing_verify', role: 'company_admin' },
          permissions: ['purchasing:read', 'purchasing:write', 'accounting:accounts:read'],
          memberships: [{ companyId: company.id, role: 'company_admin' }],
        });
      if (p.startsWith('/api/companies')) return json({ status: 'ok', companies: [company] });
      if (p.endsWith('/org-units'))
        return json({ status: 'ok', orgUnits: [{ id: 'org-1', companyId: company.id, code: 'HQ', nameAr: 'المركز الرئيسي', name: 'HQ', type: 'branch', parentId: null, isActive: true }] });
      if (p.endsWith('/settings'))
        return json({
          status: 'ok',
          settings: {
            companyId: company.id,
            defaultCurrencyCode: 'SAR',
            fiscalYearStartMonth: 1,
            fiscalYearStartDay: 1,
            timezone: 'Asia/Riyadh',
            locale: 'ar-SA',
            displayNameFinance: 'الإدارة المالية',
          },
        });
      if (p.endsWith('/custom-fields')) return json({ status: 'ok', fields: [] });
      if (p.startsWith('/api/accounting/accounts')) return json({ status: 'ok', accounts });
      if (p === '/api/accounting/journals' || p === '/api/accounting/periods' || p === '/api/accounting/gl-events')
        return json({ status: 'ok', journals: [], periods: [], events: [] });
      if (p === '/api/cash/registers') return json({ status: 'ok', registers });

      if (p === '/api/purchasing/suppliers') return json({ status: 'ok', suppliers: [supplier] });
      if (p === '/api/purchasing/ap/open-items') return json({ status: 'ok', openItems: [invoice] });
      if (p === '/api/purchasing/ap/credit-refunds') {
        if (method === 'POST') {
          const b = body();
          posts.push({ path: p, body: b });
          if (refundFailNext) {
            refundFailNext = false;
            return json({ status: 'error', message: 'مبلغ الاسترداد أكبر من رصيد المورد المتاح على الفاتورة (300.00)' }, 422);
          }
          const row = {
            id: 'ref-1',
            supplierId: supplier.id,
            sourceInvoiceId: b.sourceInvoiceId,
            registerId: b.registerId,
            refundNo: 'CRF-0001',
            journalEntryId: 'je-refund-1',
            amount: b.amount,
            refundDate: '2026-02-10',
            memo: b.memo || null,
          };
          refunds.unshift(row);
          return json({ status: 'ok', refund: row }, 201);
        }
        return json({ status: 'ok', refunds });
      }
      if (p === '/api/purchasing/ap/credit-notes') {
        if (method === 'POST') {
          const b = body();
          posts.push({ path: p, body: b });
          const row = {
            id: 'note-1',
            supplierId: supplier.id,
            invoiceId: b.invoiceId,
            noteNo: 'CN-0001',
            noteDate: '2026-02-11',
            amount: b.amount,
            counterAccountId: b.counterAccountId,
            reason: b.reason || null,
            journalEntryId: 'je-note-1',
          };
          notes.unshift(row);
          return json({ status: 'ok', creditNote: row }, 201);
        }
        return json({ status: 'ok', creditNotes: notes });
      }

      if (p.startsWith('/api/purchasing/')) {
        return json({ status: 'ok', purchaseOrders: [], grns: [], invoices: [], returns: [], payments: [], policy: null, suppliers: [supplier] });
      }
      if (p.startsWith('/api/inventory/')) return json({ status: 'ok', warehouses: [], items: [], balances: [], movements: [] });
      return json({ status: 'ok' });
    });

    await page.addInitScript((id: string) => {
      try {
        for (const k of ['an.purchasing.selectedCompanyId', 'an.companies.selectedCompanyId', 'an.accounting.selectedCompanyId', 'an.org.selectedCompanyId', 'an.cash.selectedCompanyId']) {
          window.localStorage.setItem(k, id);
        }
      } catch {
        /* storage unavailable */
      }
    }, company.id);

    await page.goto(APP_URL, { waitUntil: 'networkidle' });
    await page.locator('aside').waitFor({ state: 'attached', timeout: 15000 });
    await page.waitForTimeout(400);

    // U1: open the purchasing screen the way a user does
    await page.locator('aside').getByText('المشتريات', { exact: true }).first().click();
    await page.waitForTimeout(800);
    assert(await page.getByText(/الموردون \(/).first().isVisible(), 'U1: purchasing screen opens with its supplier tab');

    // U2: open the AP open items tab
    await page.getByRole('button', { name: /المستحقات المفتوحة/ }).first().click();
    await page.waitForTimeout(600);
    const apText = await page.locator('main').innerText().catch(() => '');
    const refundBtn = page.getByTestId('refund-supplier-credit').first();
    assert(
      await refundBtn.isVisible(),
      'U2: refund action is visible on an invoice that carries supplier credit',
      apText.slice(0, 1200)
    );

    // U3: refund modal prefills the register and the available credit
    await refundBtn.click();
    await page.getByTestId('credit-refund-modal').waitFor({ state: 'visible', timeout: 5000 });
    const prefilledAmount = await page.getByTestId('credit-refund-modal').getByTestId('credit-refund-amount').inputValue();
    assert(prefilledAmount === '300', 'U3: refund modal prefills the full supplier credit', `got ${prefilledAmount}`);

    // U4: the server Arabic rejection is shown inside the modal, not behind it
    expectingIntentionalHttpError = true;
    await page.getByTestId('credit-refund-modal').getByRole('button', { name: 'تسجيل السند' }).click();
    await page.getByTestId('credit-refund-error').waitFor({ state: 'visible', timeout: 5000 });
    expectingIntentionalHttpError = false;
    const errText = (await page.getByTestId('credit-refund-error').innerText()).trim();
    assert(errText.includes('مبلغ الاسترداد أكبر من رصيد المورد المتاح'), 'U4: server Arabic error renders inside the refund modal', errText);
    assert(await page.getByTestId('credit-refund-modal').isVisible(), 'U5: refund modal stays open after the rejection');

    // U6: retry succeeds and the voucher appears in the register
    await page.getByTestId('credit-refund-modal').getByRole('button', { name: 'تسجيل السند' }).click();
    await page.getByTestId('credit-refund-row').first().waitFor({ state: 'visible', timeout: 8000 });
    const refundRow = await page.getByTestId('credit-refund-row').first().innerText();
    assert(refundRow.includes('CRF-0001') && refundRow.includes('300.00'), 'U6: refund voucher row shows the document number and amount', refundRow);
    const refundPost = posts.find((x) => x.path === '/api/purchasing/ap/credit-refunds');
    assert(
      !!refundPost && refundPost.body.sourceInvoiceId === invoice.invoiceId && refundPost.body.registerId === 'reg-1' && Number(refundPost.body.amount) === 300,
      'U7: refund POST carries invoice, register and amount',
      JSON.stringify(refundPost?.body)
    );

    // U8: credit note screen opens with the postable counter accounts loaded
    await page.getByTestId('issue-supplier-credit-note').first().click();
    await page.getByTestId('credit-note-modal').waitFor({ state: 'visible', timeout: 5000 });
    const accountOptions = await page.getByTestId('credit-note-modal').locator('select option').allInnerTexts();
    assert(accountOptions.some((t: string) => t.includes('خصم مكتسب من الموردين')), 'U8: counter account picker lists postable accounts', accountOptions.join('|'));
    assert(!accountOptions.some((t: string) => t.includes('ذمم الموردين')), 'U9: counter account picker hides the supplier control account', accountOptions.join('|'));

    // U10: issuing the note posts the chosen account and shows the note row
    await page.getByTestId('credit-note-modal').getByTestId('credit-note-amount').fill('150');
    await page.getByTestId('credit-note-modal').locator('select').selectOption('acc-exp');
    await page.getByTestId('credit-note-modal').getByRole('button', { name: 'إصدار الإشعار' }).click();
    await page.getByTestId('credit-note-row').first().waitFor({ state: 'visible', timeout: 8000 });
    const noteRow = await page.getByTestId('credit-note-row').first().innerText();
    assert(noteRow.includes('CN-0001') && noteRow.includes('150.00'), 'U10: credit note row shows the document number and amount', noteRow);
    const notePost = posts.filter((x) => x.path === '/api/purchasing/ap/credit-notes').pop();
    assert(
      !!notePost && notePost.body.invoiceId === invoice.invoiceId && notePost.body.counterAccountId === 'acc-exp' && Number(notePost.body.amount) === 150,
      'U11: credit note POST carries invoice, counter account and amount',
      JSON.stringify(notePost?.body)
    );

    // U12: no silent console or page errors during the whole flow
    assert(consoleErrors.length === 0 && pageErrors.length === 0, 'U12: zero console.error and zero pageerror across U1..U11', JSON.stringify({ consoleErrors, pageErrors }));

    console.log(`\n[PASS] verifyPurchCreditUi1 COMPLETE: Static 5/5 | Browser U1..U12 12/12`);
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
