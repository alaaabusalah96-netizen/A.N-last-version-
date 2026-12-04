import { defaultCompanyRepository, CompanyRepository } from './companyRepository.js';
import { defaultMembershipRepository, MembershipRepository } from './membershipRepository.js';
import { defaultAuditService, AuditService } from '../audit/auditService.js';
import { getDefaultExecutor } from '../db/index.js';
import { DbExecutor } from '../db/types.js';
import { Company, CreateCompanyInput } from './companyTypes.js';
import { seedCompanyAccountingDefaults } from './companyAccountingDefaults.js';
import { seedCompanyAccountingPeriods } from './companyAccountingPeriods.js';

export interface CreateCompanyDependencies {
  companyRepo?: CompanyRepository;
  membershipRepo?: MembershipRepository;
  auditService?: AuditService;
  getExecutor?: () => Promise<DbExecutor | null>;
  seedAccountingDefaults?: typeof seedCompanyAccountingDefaults;
  seedAccountingPeriods?: typeof seedCompanyAccountingPeriods;
}

export class CompanyService {
  async createCompanyWithAdmin(
    input: CreateCompanyInput,
    actorUserId: string,
    ipAddress?: string,
    deps: CreateCompanyDependencies = {}
  ): Promise<Company> {
    const companyRepo = deps.companyRepo || defaultCompanyRepository;
    const membershipRepo = deps.membershipRepo || defaultMembershipRepository;
    const auditService = deps.auditService || defaultAuditService;
    const getExecutor = deps.getExecutor || getDefaultExecutor;

    const executor = await getExecutor();
    if (!executor) {
      throw new Error('DB_UNAVAILABLE: Database executor required to create company');
    }

    let createdCompany: Company | undefined;

    // Every step carries a name: when the transaction fails, the error that reaches the handler says
    // which step broke, so a 500 body names the failing step instead of "Internal Server Error" alone.
    const step = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (e: any) {
        if (e && typeof e === 'object' && !e.step) {
          try { e.step = name; } catch { /* frozen error: the label is best effort */ }
        }
        throw e;
      }
    };

    await step('transaction.commit', () => executor.withTransaction(async (tx) => {
      // 1. Create company record
      createdCompany = await step('company.insert', () => companyRepo.create(input, tx));

      // 2. Scope the transaction to the new company before anything tenant-bound runs. 135 limits
      // company_memberships writes to app.current_tenant_id, so the tenant is set before the grant.
      await step('tenant.set', () => tx.query("SELECT set_config('app.current_tenant_id', $1, true)", [createdCompany!.id]));

      // 3. Grant creator company_admin membership
      await step('membership.grant', () => membershipRepo.addMember(actorUserId, createdCompany!.id, 'company_admin', true, tx));

      // 4. Default chart of accounts + accounting role mapping, so a new company can post
      // receipts, invoices and cash movements immediately (same transaction: all or nothing).
      await step('accounts.seed', () => (deps.seedAccountingDefaults || seedCompanyAccountingDefaults)(tx, createdCompany!.id, actorUserId));
      // The chart of accounts alone does not let a company post: the ledger also needs an open period.
      await step('periods.seed', () => (deps.seedAccountingPeriods || seedCompanyAccountingPeriods)(tx, createdCompany!.id));

      // 4. Record audit log (Required mode inside transaction)
      await step('audit.record', () => auditService.record(
        {
          actorUserId,
          companyId: createdCompany!.id,
          action: 'company.create',
          entityType: 'company',
          entityId: createdCompany!.id,
          ipAddress: ipAddress || 'unknown',
          metadata: { code: createdCompany!.code, nameAr: createdCompany!.nameAr },
        },
        { mode: 'required', executor: tx }
      ));
    }));

    return createdCompany!;
  }
}

export const defaultCompanyService = new CompanyService();
