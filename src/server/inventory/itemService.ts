import { defaultItemRepository, ItemRepository } from './itemRepository.js';
import { defaultAuditService, AuditService } from '../audit/auditService.js';
import { defaultCustomFieldService, CustomFieldService } from '../customization/customFieldService.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { ValidationError, NotFoundError, ConflictError } from '../http/errors.js';
import { Item, CreateItemInput, UpdateItemInput } from './inventoryTypes.js';

export class ItemService {
  constructor(
    private itemRepo: ItemRepository = defaultItemRepository,
    private auditService: AuditService = defaultAuditService,
    private customFieldService: Pick<CustomFieldService, 'validateValuesAgainstDefinitions' | 'setValues'> = defaultCustomFieldService
  ) {}

  async listItems(companyId: string): Promise<Item[]> {
    if (!companyId || typeof companyId !== 'string') {
      throw new ValidationError('companyId is required');
    }
    return await this.itemRepo.listByCompany(companyId);
  }

  async getItem(companyId: string, itemId: string): Promise<Item> {
    if (!companyId || typeof companyId !== 'string') {
      throw new ValidationError('companyId is required');
    }
    if (!itemId || typeof itemId !== 'string') {
      throw new ValidationError('itemId is required');
    }
    const item = await this.itemRepo.findById(companyId, itemId);
    if (!item) {
      throw new NotFoundError('الصنف المحدد غير موجود');
    }
    return item;
  }

  async createItem(
    companyId: string,
    input: CreateItemInput,
    actorId?: string
  ): Promise<Item> {
    if (!companyId || typeof companyId !== 'string') {
      throw new ValidationError('companyId is required');
    }

    if (!input.code || typeof input.code !== 'string' || input.code.trim().length === 0) {
      throw new ValidationError('رمز الصنف/المنتج مطلوب');
    }

    if (!input.nameAr || typeof input.nameAr !== 'string' || input.nameAr.trim().length === 0) {
      throw new ValidationError('اسم الصنف بالعربية مطلوب');
    }

    return await withTenantTransaction(companyId, async (tx) => {
      const existing = await this.itemRepo.findByCode(companyId, input.code, tx);
      if (existing) {
        throw new ValidationError(`رمز الصنف (${input.code.trim()}) مستخدم مسبقاً لهذه الشركة`);
      }

      const customValues = Array.isArray(input.customValues) ? input.customValues : [];
      await this.customFieldService.validateValuesAgainstDefinitions(
        companyId,
        'item',
        null,
        customValues,
        tx
      );

      const item = await this.itemRepo.create(companyId, input, tx);

      if (customValues.length > 0) {
        await this.customFieldService.setValues(
          companyId,
          item.id,
          customValues,
          actorId,
          'item',
          tx
        );
      }

      await this.auditService.record(
        {
          actorUserId: actorId || null,
          companyId,
          action: 'ITEM_CREATE',
          entityType: 'inv_item',
          entityId: item.id,
          metadata: { code: item.code, nameAr: item.nameAr, uom: item.uom },
        },
        { executor: tx }
      );

      return item;
    });
  }

  async importItems(
    companyId: string,
    rows: CreateItemInput[],
    actorId?: string
  ): Promise<{ imported: number }> {
    if (!companyId || typeof companyId !== 'string') throw new ValidationError('companyId is required');
    if (!Array.isArray(rows) || rows.length === 0) throw new ValidationError('لا توجد صفوف للاستيراد');
    if (rows.length > 100) throw new ValidationError('الحد الأقصى 100 صنف فى الملف الواحد');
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
      // Optional text fields must be text: a number/array/object here used to surface as a raw "trim is not a function".
      for (const [field, label] of [['code', 'الكود'], ['nameAr', 'الاسم'], ['nameEn', 'الاسم الإنجليزى'], ['uom', 'الوحدة']] as const) {
        const v = (r as any)?.[field];
        if (v !== undefined && v !== null && typeof v !== 'string') errors.push(`الصف ${n}: ${label} يجب أن يكون نصاً`);
      }
      return { ...r, code, nameAr };
    });
    if (errors.length > 0) throw new ValidationError(errors.slice(0, 10).join('، '));
    return await withTenantTransaction(companyId, async (tx) => {
      const existing = await tx.query<any>(
        `SELECT upper(code) AS code FROM inv_items WHERE company_id = $1 AND upper(code) = ANY($2::text[])`,
        [companyId, clean.map((c) => c.code)]
      );
      if ((existing.rows?.length ?? 0) > 0) {
        throw new ConflictError(`أكواد موجودة بالفعل فى هذه الشركة: ${existing.rows.slice(0, 10).map((r: any) => r.code).join('، ')}`);
      }
      for (const c of clean) await this.itemRepo.create(companyId, c, tx);
      await this.auditService.record(
        { actorUserId: actorId || null, companyId, action: 'ITEMS_IMPORT', entityType: 'inv_item', entityId: companyId, metadata: { count: clean.length } },
        { executor: tx }
      );
      return { imported: clean.length };
    });
  }

  async updateItem(
    companyId: string,
    id: string,
    input: UpdateItemInput,
    actorId?: string
  ): Promise<Item> {
    if (!companyId || typeof companyId !== 'string') {
      throw new ValidationError('companyId is required');
    }
    if (!id || typeof id !== 'string') {
      throw new ValidationError('المعرف مطلوب');
    }
    if (input.nameAr !== undefined && (typeof input.nameAr !== 'string' || input.nameAr.trim().length === 0)) {
      throw new ValidationError('الاسم بالعربية لا يمكن أن يكون فارغاً');
    }
    if (input.isActive !== undefined && typeof input.isActive !== 'boolean') {
      throw new ValidationError('حالة التفعيل يجب أن تكون true أو false');
    }
    const existing = await this.itemRepo.findById(companyId, id);
    if (!existing) {
      throw new NotFoundError('الصنف المحدد غير موجود');
    }
    const updated = await this.itemRepo.update(companyId, id, input);
    if (!updated) {
      throw new NotFoundError('الصنف المحدد غير موجود');
    }
    await this.auditService.record({
      actorUserId: actorId || null,
      companyId,
      action: 'ITEM_UPDATE',
      entityType: 'inv_item',
      entityId: id,
      metadata: { code: updated.code, before: { nameAr: existing.nameAr, isActive: existing.isActive }, after: { nameAr: updated.nameAr, isActive: updated.isActive } },
    });
    return updated;
  }
}

export const defaultItemService = new ItemService();

