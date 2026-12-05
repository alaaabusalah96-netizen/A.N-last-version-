import { DbExecutor } from '../db/types.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { Item, CreateItemInput, UpdateItemInput } from './inventoryTypes.js';

import { TtlLruCache } from '../lib/lruCache.js';

// Reference data cache: items change rarely and every invoice form reads the
// full list. 60s TTL, per instance, invalidated on any write.
const itemListCache = new TtlLruCache<Item[]>(200, 60_000);
const itemCachePrefix = (companyId: string) => `items:${companyId}`;

export class ItemRepository {
  async listByCompany(companyId: string, customExecutor?: DbExecutor): Promise<Item[]> {
    const cacheKey = `${itemCachePrefix(companyId)}:list`;
    const cached = itemListCache.get(cacheKey);
    if (cached && !customExecutor) return cached;
    const rows = await this.listByCompanyUncached(companyId, customExecutor);
    if (!customExecutor) itemListCache.set(cacheKey, rows);
    return rows;
  }

  private async listByCompanyUncached(companyId: string, customExecutor?: DbExecutor): Promise<Item[]> {
    const run = async (executor: DbExecutor) => {
      const sql = `
        SELECT 
          id, 
          company_id as "companyId", 
          code, 
          name_ar as "nameAr", 
          name_en as "nameEn", 
          uom,
          is_active as "isActive", 
          created_at as "createdAt"
        FROM inv_items
        WHERE company_id = $1
        ORDER BY code ASC
      `;
      const res = await executor.query<Item>(sql, [companyId]);
      return res.rows;
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  /** Batched lookup: one query for many ids (remote-DB round trips make per-line lookups slow). */
  async findByIds(companyId: string, itemIds: string[], customExecutor?: DbExecutor): Promise<Map<string, Item>> {
    const ids = Array.from(new Set(itemIds.filter((x) => typeof x === 'string' && x !== '')));
    const out = new Map<string, Item>();
    if (ids.length === 0) return out;
    const run = async (executor: DbExecutor) => {
      const res = await executor.query<Item>(
        `SELECT id, company_id as "companyId", code, name_ar as "nameAr", name_en as "nameEn", uom,
                is_active as "isActive", created_at as "createdAt"
         FROM inv_items WHERE company_id = $1 AND id = ANY($2::uuid[])`,
        [companyId, ids]
      );
      for (const r of res.rows) out.set(r.id, r);
      return out;
    };
    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  async findById(companyId: string, itemId: string, customExecutor?: DbExecutor): Promise<Item | null> {
    const run = async (executor: DbExecutor) => {
      const sql = `
        SELECT 
          id, 
          company_id as "companyId", 
          code, 
          name_ar as "nameAr", 
          name_en as "nameEn", 
          uom,
          is_active as "isActive", 
          created_at as "createdAt"
        FROM inv_items
        WHERE id = $1 AND company_id = $2
      `;
      const res = await executor.query<Item>(sql, [itemId, companyId]);
      return res.rows[0] || null;
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  async findByCode(companyId: string, code: string, customExecutor?: DbExecutor): Promise<Item | null> {
    const run = async (executor: DbExecutor) => {
      const sql = `
        SELECT 
          id, 
          company_id as "companyId", 
          code, 
          name_ar as "nameAr", 
          name_en as "nameEn", 
          uom,
          is_active as "isActive", 
          created_at as "createdAt"
        FROM inv_items
        WHERE company_id = $1 AND code = $2
      `;
      const res = await executor.query<Item>(sql, [companyId, code.trim()]);
      return res.rows[0] || null;
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  async create(companyId: string, input: CreateItemInput, customExecutor?: DbExecutor): Promise<Item> {
    itemListCache.invalidate(itemCachePrefix(companyId));
    const run = async (executor: DbExecutor) => {
      const sql = `
        INSERT INTO inv_items (company_id, code, name_ar, name_en, uom, is_active)
        VALUES ($1, $2, $3, $4, $5, true)
        RETURNING 
          id, 
          company_id as "companyId", 
          code, 
          name_ar as "nameAr", 
          name_en as "nameEn", 
          uom,
          is_active as "isActive", 
          created_at as "createdAt"
      `;
      const res = await executor.query<Item>(sql, [
        companyId,
        input.code.trim(),
        input.nameAr.trim(),
        input.nameEn ? input.nameEn.trim() : null,
        input.uom ? input.uom.trim() : 'unit',
      ]);
      return res.rows[0];
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }

  async update(
    companyId: string,
    itemId: string,
    input: UpdateItemInput,
    customExecutor?: DbExecutor
  ): Promise<Item | null> {
    itemListCache.invalidate(itemCachePrefix(companyId));
    const run = async (executor: DbExecutor) => {
      const sql = `
        UPDATE inv_items SET
          name_ar = COALESCE($3, name_ar),
          name_en = CASE WHEN $4 THEN $5 ELSE name_en END,
          is_active = COALESCE($6, is_active)
        WHERE id = $1 AND company_id = $2
        RETURNING
          id,
          company_id as "companyId",
          code,
          name_ar as "nameAr",
          name_en as "nameEn",
          uom,
          is_active as "isActive",
          created_at as "createdAt"
      `;
      const res = await executor.query<Item>(sql, [
        itemId,
        companyId,
        input.nameAr !== undefined ? input.nameAr.trim() : null,
        input.nameEn !== undefined,
        input.nameEn ? input.nameEn.trim() : null,
        typeof input.isActive === 'boolean' ? input.isActive : null,
      ]);
      return res.rows[0] || null;
    };

    if (customExecutor) return await run(customExecutor);
    return await withTenantTransaction(companyId, run);
  }
}

export const defaultItemRepository = new ItemRepository();
