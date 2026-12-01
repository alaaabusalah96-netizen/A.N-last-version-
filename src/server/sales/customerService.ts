import { CustomerRepository, defaultCustomerRepository } from './customerRepository.js';
import { Customer, CreateCustomerInput, UpdateCustomerInput } from './salesTypes.js';
import { ValidationError, NotFoundError, ConflictError } from '../http/errors.js';
import { defaultAuditService, AuditService } from '../audit/auditService.js';
import { withTenantTransaction } from '../db/transactionManager.js';

export class CustomerService {
  constructor(
    private customerRepo: CustomerRepository = defaultCustomerRepository,
    private auditService: AuditService = defaultAuditService
  ) {}

  async listCustomers(companyId: string): Promise<Customer[]> {
    if (!companyId) throw new ValidationError('companyId is required');
    return await this.customerRepo.list(companyId);
  }

  async getCustomer(companyId: string, id: string): Promise<Customer> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!id) throw new ValidationError('id is required');
    const customer = await this.customerRepo.findById(companyId, id);
    if (!customer) throw new NotFoundError('العميل غير موجود');
    return customer;
  }

  async createCustomer(companyId: string, input: CreateCustomerInput, actorUserId?: string): Promise<Customer> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!input.code || typeof input.code !== 'string' || input.code.trim() === '') {
      throw new ValidationError('كود العميل مطلوب');
    }
    if (!input.nameAr || input.nameAr.trim() === '') {
      throw new ValidationError('اسم العميل بالعربية مطلوب');
    }

    const normalizedCode = input.code.trim().toUpperCase();
    const existing = await this.customerRepo.findByCode(companyId, normalizedCode);
    if (existing) {
      throw new ConflictError(`كود العميل '${normalizedCode}' مستخدم بالفعل في هذه الشركة`);
    }

    const customer = await this.customerRepo.create(companyId, {
      ...input,
      code: normalizedCode,
    });

    await this.auditService.record({
      actorUserId: actorUserId || null,
      companyId,
      action: 'SALES_CUSTOMER_CREATE',
      entityType: 'sales_customers',
      entityId: customer.id,
      metadata: { code: customer.code, nameAr: customer.nameAr },
    });

    return customer;
  }

  /**
   * Bulk import: all-or-nothing in one transaction, at most 100 rows. Any invalid row or a code that already
   * exists in the company rejects the whole file, so a partial import never needs cleaning up.
   */
  async importCustomers(companyId: string, rows: CreateCustomerInput[], actorUserId?: string): Promise<{ imported: number }> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!Array.isArray(rows) || rows.length === 0) throw new ValidationError('لا توجد صفوف للاستيراد');
    if (rows.length > 100) throw new ValidationError('الحد الأقصى 100 عميل فى الملف الواحد');
    const errors: string[] = [];
    const seen = new Set<string>();
    const clean = rows.map((r, i) => {
      const n = i + 1;
      const code = String(r?.code ?? '').trim().toUpperCase();
      const nameAr = String(r?.nameAr ?? '').trim();
      if (!code) errors.push(`الصف ${n}: الكود مطلوب`);
      else if (seen.has(code)) errors.push(`الصف ${n}: الكود ${code} مكرر داخل الملف`);
      seen.add(code);
      if (!nameAr) errors.push(`الصف ${n}: الاسم مطلوب`);
      const limit = r?.creditLimit === undefined || r?.creditLimit === null ? 0 : Number(r.creditLimit);
      if (!Number.isFinite(limit) || limit < 0) errors.push(`الصف ${n}: الحد الائتماني غير صالح`);
      return { ...r, code, nameAr, creditLimit: limit };
    });
    if (errors.length > 0) throw new ValidationError(errors.slice(0, 10).join('، '));
    return await withTenantTransaction(companyId, async (tx) => {
      const existing = await tx.query<any>(`SELECT upper(code) AS code FROM sales_customers WHERE company_id = $1 AND upper(code) = ANY($2::text[])`, [companyId, clean.map((c) => c.code)]);
      if ((existing.rows?.length ?? 0) > 0) {
        throw new ConflictError(`أكواد موجودة بالفعل فى هذه الشركة: ${existing.rows.slice(0, 10).map((r: any) => r.code).join('، ')}`);
      }
      for (const c of clean) await this.customerRepo.create(companyId, c, tx);
      await this.auditService.record(
        { actorUserId: actorUserId || null, companyId, action: 'SALES_CUSTOMERS_IMPORT', entityType: 'sales_customers', entityId: companyId, metadata: { count: clean.length } },
        { executor: tx }
      );
      return { imported: clean.length };
    });
  }

  async updateCustomer(companyId: string, id: string, input: UpdateCustomerInput, actorUserId?: string): Promise<Customer> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!id) throw new ValidationError('id is required');

    const updated = await this.customerRepo.update(companyId, id, input);
    if (!updated) throw new NotFoundError('العميل غير موجود');

    await this.auditService.record({
      actorUserId: actorUserId || null,
      companyId,
      action: 'SALES_CUSTOMER_UPDATE',
      entityType: 'sales_customers',
      entityId: updated.id,
      metadata: { nameAr: updated.nameAr },
    });

    return updated;
  }

  async deleteCustomer(companyId: string, id: string, actorUserId?: string): Promise<boolean> {
    if (!companyId) throw new ValidationError('companyId is required');
    if (!id) throw new ValidationError('id is required');

    const success = await this.customerRepo.delete(companyId, id);
    if (!success) throw new NotFoundError('العميل غير موجود أو مرتبط بعمليات مبيعات');

    await this.auditService.record({
      actorUserId: actorUserId || null,
      companyId,
      action: 'SALES_CUSTOMER_DELETE',
      entityType: 'sales_customers',
      entityId: id,
    });

    return true;
  }
}

export const defaultCustomerService = new CustomerService();
