import fs from 'node:fs';
import path from 'node:path';

// A seed writes the company it just created here, and the browser specs bind to that exact id.
// Never guess the company from the newest row: with concurrent seeds or leftover data the newest
// company is not necessarily the one this suite seeded.
export interface E2eCompany { seed: string; id: string; code: string; nameAr: string; at: string }

export function e2eCompanyFilePath(): string {
  return process.env.E2E_COMPANY_FILE || path.join('.test-reports', 'e2e-company.json');
}

export function writeE2eCompany(seed: string, company: { id: string; code: string; nameAr: string }): string {
  const file = e2eCompanyFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload: E2eCompany = { seed, id: company.id, code: company.code, nameAr: company.nameAr, at: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2));
  console.log(`[e2e] seeded company ${company.code} (${company.id}) for "${seed}" -> ${file}`);
  return file;
}
