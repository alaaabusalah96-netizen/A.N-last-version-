import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright/test';

// Company-scoped screens no longer guess a company: they restore the one the user confirmed and
// refuse writes while none is confirmed. A freshly logged-in browser has nothing stored yet, so each
// spec binds to the exact company its own seed step created (never "the newest company").
export const COMPANY_STORAGE_KEYS = [
  'an.accounting.selectedCompanyId',
  'an.cash.selectedCompanyId',
  'an.companies.selectedCompanyId',
  'an.config.selectedCompanyId',
  'an.customization.selectedCompanyId',
  'an.inventory.selectedCompanyId',
  'an.org.selectedCompanyId',
  'an.purchasing.selectedCompanyId',
  'an.rbac.selectedCompanyId',
  'an.sales.selectedCompanyId',
  'an.users.selectedCompanyId',
];

interface SeedFile { seed: string; id: string; code: string; nameAr: string }

const seenCompanyIds = new WeakMap<Page, string[]>();

export function e2eCompanyFile(): string {
  return process.env.E2E_COMPANY_FILE || path.join('.test-reports', 'e2e-company.json');
}

/** Company ids that appeared in /api requests (query string or JSON body) since the screen was opened. */
export function companyIdsSeen(page: Page): string[] {
  return seenCompanyIds.get(page) || [];
}

/**
 * Binds this browser session to the company the matching seed step created, and checks that the
 * logged-in user can actually see that company before any screen writes anything.
 */
export async function selectSeededCompany(page: Page, seed: string): Promise<string> {
  const file = e2eCompanyFile();
  if (!fs.existsSync(file)) throw new Error(`BLOCKED: ${file} is missing (run the seed step first)`);
  const seeded = JSON.parse(fs.readFileSync(file, 'utf8')) as SeedFile;
  if (seeded.seed !== seed) throw new Error(`BLOCKED: ${file} was written by seed "${seeded.seed}", expected "${seed}"`);
  if (!seeded.id) throw new Error(`BLOCKED: ${file} has no company id`);

  const res = await page.request.get('/api/companies');
  if (!res.ok()) throw new Error(`BLOCKED: GET /api/companies returned ${res.status()}`);
  const body = await res.json().catch(() => ({} as any));
  const rows: { id: string }[] = Array.isArray(body?.companies) ? body.companies : [];
  if (!rows.some((c) => c.id === seeded.id)) {
    throw new Error(`BLOCKED: seeded company ${seeded.code} (${seeded.id}) is not visible to this user`);
  }

  await page.evaluate(
    ([keys, id]) => { for (const k of keys) window.localStorage.setItem(k, id); },
    [COMPANY_STORAGE_KEYS, seeded.id] as [string[], string],
  );

  const ids: string[] = [];
  seenCompanyIds.set(page, ids);
  page.on('request', (req) => {
    const url = req.url();
    if (!url.includes('/api/')) return;
    const fromQuery = url.match(/[?&]companyId=([^&]+)/);
    if (fromQuery) ids.push(decodeURIComponent(fromQuery[1]));
    const payload = req.postData();
    if (payload) {
      const fromBody = payload.match(/"companyId"\s*:\s*"([^"]+)"/);
      if (fromBody) ids.push(fromBody[1]);
    }
  });

  return seeded.id;
}
