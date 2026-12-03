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

  /** A tax number is either absent or exactly 9 digits; anything else is rejected before it reaches the DB. */
  private normalizeTaxNumber(value: string | undefined | null): string | null {
    const raw = (value ?? '').trim();
    if (!raw) return null;
    if (!/^\d{9}$/.test(raw)) {
      throw new ValidationError('الرقم الضريبي يجب أن يكون 9 أرقام بالضبط');
    }
    return raw;
  }

  private normalizePhone(value: string | undefined | null): string | null {
    const raw = (value ?? '').trim();
    return raw || null;
  }

  private assertCreditLimit(value: number | undefined | null): void {
    if (value === undefined || value === null) return;
    const limit = Number(value);
    if (!Number.isFinite(limit) || limit < 0) {
      throw new ValidationError('الحد الائتماني لا يمكن أن يكون سالباً');
    }
  }

  /** Rejects the write with 409 and names the customer that already holds the value, so the user can find it. */
  private assertNoDuplicate(existing: { code: string; nameAr: string } | null, field: string): void {
    if (!existing) return;
    throw new ConflictError(`${field} مسجّل بالفعل للعميل '${existing.nameAr}' (كود ${existing.code})`);
  }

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

    const taxNumber = this.normalizeTaxNumber(input.taxNumber);
    const phone = this.normalizePhone(input.phone);
    const nameAr = input.nameAr.trim();
    this.assertCreditLimit(input.creditLimit);

    this.assertNoDuplicate(
      taxNumber ? await this.customerRepo.findConflict(companyId, { taxNumber }) : null,
      'الرقم الضريبي'
    );
    this.assertNoDuplicate(
      phone ? await this.customerRepo.findConflict(companyId, { phone }) : null,
      'رقم الهاتف'
    );
    this.assertNoDuplicate(
      await this.customerRepo.findConflict(companyId, { nameAr: nameAr.toLowerCase() }),
      'اسم العميل'
    );

    const customer = await this.customerRepo.create(companyId, {
      ...input,
      code: normalizedCode,
      nameAr,
      phone: phone ?? undefined,
      taxNumber: taxNumber ?? undefined,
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
      const taxNumber = String(r?.taxNumber ?? '').trim();
      if (taxNumber && !/^\d{9}$/.test(taxNumber)) errors.push(`الصف ${n}: الرقم الضريبي يجب أن يكون 9 أرقام`);
      return { ...r, code, nameAr, creditLimit: limit, taxNumber: taxNumber || undefined };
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

    const patch: UpdateCustomerInput = { ...input };
    if (input.nameAr !== undefined) patch.nameAr = input.nameAr.trim();
    if (input.phone !== undefined) patch.phone = this.normalizePhone(input.phone) ?? undefined;
    if (input.taxNumber !== undefined) patch.taxNumber = this.normalizeTaxNumber(input.taxNumber) ?? undefined;
    this.assertCreditLimit(input.creditLimit);

    this.assertNoDuplicate(
      patch.taxNumber ? await this.customerRepo.findConflict(companyId, { taxNumber: patch.taxNumber }, id) : null,
      'الرقم الضريبي'
    );
    this.assertNoDuplicate(
      patch.phone ? await this.customerRepo.findConflict(companyId, { phone: patch.phone }, id) : null,
      'رقم الهاتف'
    );
    this.assertNoDuplicate(
      patch.nameAr ? await this.customerRepo.findConflict(companyId, { nameAr: patch.nameAr.toLowerCase() }, id) : null,
      'اسم العميل'
    );

    const updated = await this.customerRepo.update(companyId, id, patch);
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

    let success = false;
    try {
      success = await this.customerRepo.delete(companyId, id);
    } catch (err: any) {
      // 23503 = the row is still referenced by sales documents; the user needs a sentence, not a Postgres code.
      if (err?.code === '23503') {
        throw new ValidationError('لا يمكن حذف العميل لأنه مرتبط بعمليات');
      }
      throw err;
    }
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
