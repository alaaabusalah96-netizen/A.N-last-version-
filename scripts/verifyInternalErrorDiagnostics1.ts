import { check, summary } from './lib/testkit.js';
import { errorHandler } from '../src/server/http/errorHandler.js';
import { defaultCompanyService } from '../src/server/org/companyService.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { closeAllExecutors } from '../src/server/db/index.js';

function mockRes() {
  const out: any = { statusCode: 0, body: null, headers: {} as Record<string, string> };
  out.status = (c: number) => { out.statusCode = c; return out; };
  out.json = (b: any) => { out.body = b; return out; };
  out.setHeader = (k: string, v: string) => { out.headers[k.toLowerCase()] = v; };
  return out;
}

async function main() {
  // A driver error the handler does not map: SQLSTATE + table + column, and a detail that carries a VALUE.
  const pgErr: any = new Error('column "operating_expense_account_id" does not exist');
  pgErr.code = '42703';
  pgErr.table = 'company_settings';
  pgErr.column = 'operating_expense_account_id';
  pgErr.detail = 'Key (code)=(QA-SRC01) already exists.';
  pgErr.step = 'company.insert';
  const res = mockRes();
  await errorHandler(pgErr, { headers: {}, method: 'POST', url: '/api/companies' } as any, res as any, (() => {}) as any);
  const b = res.body || {};
  check('IED-1 unexpected DB error answers 500 INTERNAL', res.statusCode === 500 && b.code === 'INTERNAL', JSON.stringify({ s: res.statusCode, c: b.code }));
  check('IED-2 body carries the SQLSTATE, table, column and step', b.diagnostic?.sqlState === '42703' && b.diagnostic?.table === 'company_settings' && b.diagnostic?.column === 'operating_expense_account_id' && b.diagnostic?.step === 'company.insert', JSON.stringify(b.diagnostic));
  check('IED-3 body carries an Arabic message for the user', /[\u0600-\u06FF]/.test(String(b.message || '')), String(b.message || ''));
  check('IED-4 no value, SQL text or stack leaks into the body', !JSON.stringify(b).includes('QA-SRC01') && !JSON.stringify(b).includes('does not exist') && !JSON.stringify(b).includes('at '), JSON.stringify(b).slice(0, 300));
  check('IED-5 the request id still travels', !!b.requestId || !!res.headers['x-request-id'], JSON.stringify({ rid: b.requestId, h: res.headers }));

  const dup: any = new Error('duplicate key value violates unique constraint "companies_code_key"');
  dup.code = '23505'; dup.table = 'companies'; dup.constraint = 'companies_code_key';
  const resDup = mockRes();
  await errorHandler(dup, { headers: {}, method: 'POST', url: '/api/companies' } as any, resDup as any, (() => {}) as any);
  check('IED-6 a unique violation still answers 409 CONFLICT', resDup.statusCode === 409 && resDup.body?.code === 'CONFLICT', JSON.stringify({ s: resDup.statusCode, c: resDup.body?.code }));

  const actor = (await new UserRepository().createUser({ username: `ied_${Date.now().toString().slice(-8)}`, passwordHash: 'x', role: 'platform_admin' } as any)).id;
  let caught: any = null;
  try {
    await defaultCompanyService.createCompanyWithAdmin(
      { code: `STEP_${Date.now().toString().slice(-6)}`, nameAr: 'شركة خطوة', createdBy: actor } as any,
      actor,
      '127.0.0.1',
      { seedAccountingDefaults: async () => { const e: any = new Error('boom in seed'); e.code = '42P01'; e.table = 'accounts'; throw e; } } as any
    );
  } catch (e) { caught = e; }
  check('IED-7 a failing create-company step is labelled on the error', caught?.step === 'accounts.seed', JSON.stringify({ step: caught?.step, msg: String(caught?.message || '').slice(0, 120) }));
  check('IED-8 the original SQLSTATE and table survive the labelling', caught?.code === '42P01' && caught?.table === 'accounts', JSON.stringify({ code: caught?.code, table: caught?.table }));

  await closeAllExecutors();
  process.exit(summary().exitCode);
}
main();
