import { check, blocked, summary, addTestMembership } from './lib/testkit.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { hashPassword } from '../src/server/auth/passwordHash.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { defaultMembershipRepository } from '../src/server/org/membershipRepository.js';
import { defaultRbacService } from '../src/server/rbac/rbacService.js';
import { PERMISSIONS } from '../src/server/rbac/permissions.js';
import { defaultCustomerService } from '../src/server/sales/customerService.js';
import { defaultItemService } from '../src/server/inventory/itemService.js';
import { closeAllExecutors } from '../src/server/db/index.js';

// Behavioural proof that a company-scoped write can never land on a company the caller is not
// confirmed for, and that data from the previously selected company never shows up under another one.
// Real services + real database; no source-text assertions.

async function main() {
  if (process.env.NODE_ENV !== 'test') { console.error('REFUSED: NODE_ENV=test only'); process.exit(1); }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) {
    blocked('DATABASE_URL missing or not loopback. Company-context proof is BLOCKED.');
    process.exit(summary().exitCode);
  }

  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const actorId = (await new UserRepository().createUser({
    username: `cc_admin_${sfx}`,
    passwordHash: await hashPassword('Cc-Pass-12345'),
    role: 'platform_admin' as any,
  })).id;

  const companyRepo = new CompanyRepository();
  const a = await companyRepo.create({ code: `CCA_${sfx}`, nameAr: 'شركة أ', createdBy: actorId });
  const b = await companyRepo.create({ code: `CCB_${sfx}`, nameAr: 'شركة ب', createdBy: actorId });

  // A normal (non admin) user who is a member of company A only.
  const userRepo = new UserRepository();
  const userId = (await userRepo.createUser({
    username: `cc_user_${sfx}`,
    passwordHash: await hashPassword('Cc-Pass-12345'),
    role: 'company_admin' as any,
  })).id;
  await addTestMembership(defaultMembershipRepository, userId, a.id, 'company_admin');
  const user = { id: userId, role: 'company_admin' as any, username: `cc_user_${sfx}` } as any;

  // C1/C2: the write permission is scoped to the confirmed company.
  await check('C1: member of A holds sales:write on A', await defaultRbacService.hasPermission(user, PERMISSIONS.SALES_WRITE, a.id));
  await check('C2: the same user is refused sales:write on B, so a write addressed to B cannot land there',
    (await defaultRbacService.hasPermission(user, PERMISSIONS.SALES_WRITE, b.id)) === false);

  // C3: data is per company.
  const custA = await defaultCustomerService.createCustomer(a.id, { code: 'CA-1', nameAr: 'عميل أ' } as any, actorId);
  const custB = await defaultCustomerService.createCustomer(b.id, { code: 'CB-1', nameAr: 'عميل ب' } as any, actorId);
  const listA = await defaultCustomerService.listCustomers(a.id);
  const listB = await defaultCustomerService.listCustomers(b.id);
  await check('C3: company A list holds only A customers', listA.some((c) => c.id === custA.id) && !listA.some((c) => c.id === custB.id),
    `${listA.length} rows`);
  await check('C4: company B list holds only B customers (nothing carried over from A)',
    listB.some((c) => c.id === custB.id) && !listB.some((c) => c.id === custA.id), `${listB.length} rows`);

  // C5: while B is selected, A's record is unreachable by id.
  const crossRead = await defaultCustomerService.getCustomer(b.id, custA.id).then(() => null, (e) => e);
  await check('C5: reading A customer id under company B is refused', crossRead instanceof Error, String(crossRead?.message ?? 'returned A data'));

  // C6: an import is scoped to its company and does not leak into the other one.
  await defaultItemService.importItems(a.id, [
    { code: 'IA-1', nameAr: 'صنف أ 1', uom: 'قطعة' } as any,
    { code: 'IA-2', nameAr: 'صنف أ 2', uom: 'قطعة' } as any,
  ], actorId);
  const itemsA = await defaultItemService.listItems(a.id);
  const itemsB = await defaultItemService.listItems(b.id);
  await check('C6: imported items appear under A only',
    itemsA.filter((i) => i.code === 'IA-1' || i.code === 'IA-2').length === 2 &&
    itemsB.filter((i) => i.code === 'IA-1' || i.code === 'IA-2').length === 0);

  // C7: no company at all is refused instead of guessing one.
  const noCompany = await defaultCustomerService.listCustomers('').then(() => null, (e) => e);
  await check('C7: a call with no company is refused', noCompany instanceof Error, String(noCompany?.message ?? 'accepted empty company'));

  // C8: codes are unique per company, so B's data never blocks a write on A.
  const sameCode = await defaultCustomerService.createCustomer(a.id, { code: 'CB-1', nameAr: 'عميل أ بنفس الكود' } as any, actorId)
    .then(() => null, (e) => e);
  await check('C8: a code that exists in B does not block creating it in A', sameCode === null, String(sameCode?.message ?? 'created'));

  await closeAllExecutors();
  const s = summary();
  console.log(`passed=${s.passed} failed=${s.failed} blocked=${s.blocked}`);
  process.exit(s.exitCode);
}

main().catch(async (e) => { console.error(e); try { await closeAllExecutors(); } catch {} process.exit(1); });
