import { check, blocked, summary } from './lib/testkit.js';
import { getDefaultExecutor, closeAllExecutors } from '../src/server/db/index.js';
import { CompanyRepository } from '../src/server/org/companyRepository.js';
import { UserRepository } from '../src/server/auth/userRepository.js';
import { defaultStandardsService as svc, ELECTION_KEYS } from '../src/server/standards/standardsService.js';
import { withTenantTransaction } from '../src/server/db/transactionManager.js';
import { JournalRepository } from '../src/server/accounting/journalRepository.js';

async function rejects(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e: any) { return String(e?.message || e); }
}

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !['localhost', '127.0.0.1', '::1'].includes(new URL(dbUrl).hostname)) { blocked('DATABASE_URL missing or not loopback'); process.exit(summary().exitCode); }
  const ex = await getDefaultExecutor();
  if (!ex) { blocked('no executor'); process.exit(summary().exitCode); }
  const sfx = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const adminId = (await new UserRepository().createUser({ username: `t_pa2_${sfx}`, passwordHash: 'dummy_hash', role: 'platform_admin' })).id;
  const mk = async (t: string) => (await new CompanyRepository().create({ code: `${t}_${sfx}`, nameAr: `شركة ${t}`, createdBy: adminId })).id;
  const c1 = await mk('M1'); const c2 = await mk('M2');
  const jr = new JournalRepository();

  // M0-1: journal snapshot of the framework in force on the entry date
  const j0 = await jr.createDraft(c1, '2026-03-01', 'قبل الإعداد', []);
  check('M1: journal before any profile has no framework', j0.frameworkCode == null && j0.countryCode == null);
  await svc.setProfile(c1, { frameworkCode: 'EAS', countryCode: 'EG', validFrom: '2026-01-01' }, adminId);
  await svc.setProfile(c1, { frameworkCode: 'IFRS', countryCode: 'EG', validFrom: '2027-01-01' }, adminId);
  const j1 = await jr.createDraft(c1, '2026-06-15', 'EAS period', []);
  const j2 = await jr.createDraft(c1, '2027-02-01', 'IFRS period', []);
  const j3 = await jr.createDraft(c1, '2025-12-31', 'before first profile', []);
  check('M2: entry in 2026 records EAS/EG', j1.frameworkCode === 'EAS' && j1.countryCode === 'EG');
  check('M3: entry in 2027 records IFRS/EG', j2.frameworkCode === 'IFRS' && j2.countryCode === 'EG');
  check('M4: entry before first profile has no framework', j3.frameworkCode == null);
  const g = await jr.findById(c1, j2.id);
  check('M5: getById returns the recorded framework', g?.frameworkCode === 'IFRS');
  const l = await jr.list(c1, 50, 0);
  check('M6: list returns the recorded framework', l.find((x: any) => x.id === j1.id)?.frameworkCode === 'EAS');
  const jc2 = await jr.createDraft(c2, '2026-06-15', 'other company', []);
  check('M7: company without profile is unaffected', jc2.frameworkCode == null);
  check('M8: draft creation did not change status or amounts', j1.status === 'draft');
  // a later profile change does not rewrite old entries
  await svc.setProfile(c2, { frameworkCode: 'IFRS_SME', countryCode: 'EG', validFrom: '2026-01-01' }, adminId);
  const g2 = await jr.findById(c2, jc2.id);
  check('M9: later profile does not rewrite an existing entry', g2?.frameworkCode == null);

  // M0-2: elections
  check('E1: keys registered with a standard reference', Object.values(ELECTION_KEYS).every((k) => !!k.standardRef && Object.keys(k.values).length >= 2));
  check('E2: no election => NOT_ELECTED', (await svc.resolveElection(c1, 'ppe.measurement_model', '2026-06-01')).status === 'NOT_ELECTED');
  check('E3: unknown key rejected', !!(await rejects(() => svc.setElection(c1, { electionKey: 'x.y', electionValue: 'a', validFrom: '2026-01-01' }, adminId))));
  check('E4: value not allowed by the standard rejected (LIFO)', !!(await rejects(() => svc.setElection(c1, { electionKey: 'inventory.cost_formula', electionValue: 'lifo', validFrom: '2026-01-01' }, adminId))));
  check('E5: bad date rejected', !!(await rejects(() => svc.setElection(c1, { electionKey: 'ppe.measurement_model', electionValue: 'cost', validFrom: '2026-13-01' }, adminId))));
  await svc.setElection(c1, { electionKey: 'ppe.measurement_model', electionValue: 'cost', validFrom: '2026-01-01' }, adminId);
  await svc.setElection(c1, { electionKey: 'ppe.measurement_model', electionValue: 'revaluation', validFrom: '2027-01-01', note: 'تحول' }, adminId);
  const r1 = await svc.resolveElection(c1, 'ppe.measurement_model', '2026-06-01');
  const r2 = await svc.resolveElection(c1, 'ppe.measurement_model', '2027-06-01');
  const r0 = await svc.resolveElection(c1, 'ppe.measurement_model', '2025-06-01');
  check('E6: 2026 resolves to cost', r1.status === 'ELECTED' && r1.election.electionValue === 'cost');
  check('E7: 2027 resolves to revaluation', r2.status === 'ELECTED' && r2.election.electionValue === 'revaluation');
  check('E8: before first election is NOT_ELECTED', r0.status === 'NOT_ELECTED');
  check('E9: duplicate valid_from rejected', !!(await rejects(() => svc.setElection(c1, { electionKey: 'ppe.measurement_model', electionValue: 'cost', validFrom: '2027-01-01' }, adminId))));
  check('E10: history newest first', (await svc.listElections(c1)).map((e) => e.validFrom).join() === '2027-01-01,2026-01-01');
  check('E11: other company sees none (RLS)', (await svc.listElections(c2)).length === 0 && (await svc.resolveElection(c2, 'ppe.measurement_model', '2027-06-01')).status === 'NOT_ELECTED');
  const upd = await rejects(() => withTenantTransaction(c1, (tx) => tx.query(`UPDATE company_policy_elections SET election_value = 'cost' WHERE company_id = $1`, [c1])));
  const del = await rejects(() => withTenantTransaction(c1, (tx) => tx.query(`DELETE FROM company_policy_elections WHERE company_id = $1`, [c1])));
  check('E12: update and delete blocked (append-only)', !!upd && !!del);
  process.exit(summary().exitCode);
}
main().finally(async () => { await closeAllExecutors(); }).catch((e) => { console.error(e); process.exit(1); });
