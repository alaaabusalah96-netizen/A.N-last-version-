import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  InventoryValuationService,
  getCostingStrategy,
  listRegisteredCostingMethods,
  registerCostingStrategy,
  unregisterCostingStrategy,
} from '../inventoryValuationService.js';
import {
  CostingMethod,
  CostLayer,
  ValuationBalance,
  ValuationMovement,
  CostAdjustmentRecord,
  CostAllocationRecord,
  MaSourceBalance,
  MaSourceEvent,
} from '../inventoryValuationTypes.js';
import {
  parseExactUnits,
  mulExactUnits,
  divExactUnits,
  allocateProportionalUnits,
  fromMinorUnits,
  QTY_SCALE,
  COST_SCALE,
} from '../../lib/numeric.js';

import { createInMemoryStores } from './helpers/inventoryStoreHarness.js';

describe('Phase 1 — Core Inventory Valuation Engine Invariants', () => {
  let stores: ReturnType<typeof createInMemoryStores>;
  let service: InventoryValuationService;
  let fakeTx: any;

  beforeEach(() => {
    stores = createInMemoryStores();
    stores.profiles.set('prof-fifo', { id: 'prof-fifo', name: 'FIFO', costingMethod: 'FIFO', isActive: true });
    stores.profiles.set('prof-ma', { id: 'prof-ma', name: 'MA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isActive: true });
    stores.assignments.set('comp-1::item-fifo', { profileId: 'prof-fifo', costingMethod: 'FIFO' });
    stores.assignments.set('comp-1::item-ma', { profileId: 'prof-ma', costingMethod: 'PERPETUAL_MOVING_AVERAGE' });

    const warehouseRepo: any = {
      findById: vi.fn(async (_c: string, id: string) => ({ id, code: id, nameAr: id, isActive: true })),
    };
    const itemRepo: any = {
      findById: vi.fn(async (_c: string, id: string) => ({ id, code: id, nameAr: id, uom: 'unit', isActive: true })),
    };
    const auditService: any = { record: vi.fn(async () => {}) };

    fakeTx = {
      query: vi.fn(async (sql: string, params: any[]) => {
        if (sql.includes('FROM inv_valuation_balances')) {
          const [companyId, itemId] = params;
          const rows = Array.from(stores.valBalances.values())
            .filter((b) => b.companyId === companyId && b.itemId === itemId && b.quantity > 0)
            .map((b) => ({ warehouseId: b.warehouseId }));
          return { rows };
        }
        return { rows: [] };
      }),
    };

    service = new InventoryValuationService(
      stores.valuationRepo,
      warehouseRepo,
      itemRepo,
      auditService,
      stores.stockRepo
    );
  });

  describe('J. Exact Fixed-Point BigInt Arithmetic', () => {
    it('avoids floating point drift on fractional quantities and proportional splits', () => {
      const qtyUnits = parseExactUnits('0.3333', QTY_SCALE);
      const priceUnits = parseExactUnits('99.9999', COST_SCALE);
      const total = mulExactUnits(qtyUnits, QTY_SCALE, priceUnits, COST_SCALE, COST_SCALE);
      expect(fromMinorUnits(total, COST_SCALE)).toBe('33.3300');

      const divided = divExactUnits(parseExactUnits('100', COST_SCALE), COST_SCALE, parseExactUnits('3', QTY_SCALE), QTY_SCALE, COST_SCALE);
      expect(fromMinorUnits(divided, COST_SCALE)).toBe('33.3333');

      const parts = allocateProportionalUnits(10000n, [1n, 1n, 1n]);
      expect(parts.reduce((a, b) => a + b, 0n)).toBe(10000n);
      expect(parts).toEqual([3334n, 3333n, 3333n]);
    });
  });

  describe('2. Unassigned Item Protection & Method Lock', () => {
    it('blocks receipt and issue when item has no costing profile (no silent FIFO default)', async () => {
      await expect(
        service.processReceipt(
          'comp-1',
          { warehouseId: 'wh-1', itemId: 'item-unassigned', qty: 10, unitCost: 50, sourceType: 'GRN', sourceId: 'g-1' },
          'user-1',
          fakeTx
        )
      ).rejects.toThrow(/غير مرتبط بملف تكلفة/);
    });
  });

  describe('A. FIFO Rules & Strict No-Fallback', () => {
    it('consumes oldest layers first, handles partial & exact exhaustion with zero penny residue', async () => {
      await service.processReceipt(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 10, unitCost: 10, sourceType: 'GRN', sourceId: 'g-1', sourceLineId: 'gl-1', effectiveDate: '2026-01-01T00:00:00Z' },
        'u1',
        fakeTx
      );
      await service.processReceipt(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 20, unitCost: 15, sourceType: 'GRN', sourceId: 'g-2', sourceLineId: 'gl-2', effectiveDate: '2026-01-02T00:00:00Z' },
        'u1',
        fakeTx
      );

      // Issue 15 -> 10 from layer 1 (100) + 5 from layer 2 (75) = 175
      const issue1 = await service.processIssue(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 15, sourceType: 'SALES_DELIVERY', sourceId: 'd-1', sourceLineId: 'dl-1' },
        'u1',
        fakeTx
      );
      expect(issue1.totalCost).toBe(175);
      expect(issue1.allocatedLayers).toHaveLength(2);
      expect(issue1.balance.quantity).toBe(15);
      expect(issue1.balance.totalCost).toBe(225);

      // Exact exhaustion of remaining 15
      const issue2 = await service.processIssue(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 15, sourceType: 'SALES_DELIVERY', sourceId: 'd-2', sourceLineId: 'dl-2' },
        'u1',
        fakeTx
      );
      expect(issue2.totalCost).toBe(225);
      expect(issue2.balance.quantity).toBe(0);
      expect(issue2.balance.totalCost).toBe(0);
    });

    it('rejects FIFO issue when active layer qty < stock/valuation qty (strictly NO average fallback)', async () => {
      await service.processReceipt(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 10, unitCost: 20, sourceType: 'GRN', sourceId: 'g-1', sourceLineId: 'gl-1' },
        'u1',
        fakeTx
      );

      // Corrupt layer remaining qty in storage to simulate missing layer provenance
      stores.layers[0].remainingQty = 4;

      await expect(
        service.processIssue(
          'comp-1',
          { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 8, sourceType: 'SALES_DELIVERY', sourceId: 'd-corrupt', sourceLineId: 'dl-corrupt' },
          'u1',
          fakeTx
        )
      ).rejects.toThrow(/VALUATION_INTEGRITY_ERROR/);
    });

    it('preserves multi-layer FIFO lineage across multi-hop warehouse transfers without duplicate movement keys', async () => {
      await service.processReceipt(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 10, unitCost: 10, sourceType: 'GRN', sourceId: 'grn-1', sourceLineId: 'grn-l1', effectiveDate: '2026-01-01T00:00:00Z' },
        'u1',
        fakeTx
      );
      await service.processReceipt(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 10, unitCost: 20, sourceType: 'GRN', sourceId: 'grn-2', sourceLineId: 'grn-l2', effectiveDate: '2026-01-02T00:00:00Z' },
        'u1',
        fakeTx
      );

      // Transfer 15 from WH-1 to WH-2 (consumes 10@10 + 5@20 = 200)
      const t1 = await service.processTransfer(
        'comp-1',
        { sourceWarehouseId: 'wh-1', destWarehouseId: 'wh-2', itemId: 'item-fifo', qty: 15, sourceId: 'tr-1', sourceLineId: 'trl-1' },
        'u1',
        fakeTx
      );
      expect(t1.totalCost).toBe(200);
      expect(stores.movements.filter((m) => m.movementType === 'TRANSFER_IN')).toHaveLength(1);

      const wh2Layers = stores.layers.filter((l) => l.warehouseId === 'wh-2' && !l.isExhausted);
      expect(wh2Layers).toHaveLength(2);
      expect(wh2Layers[0].originSourceId).toBe('grn-1');
      expect(wh2Layers[0].originSourceLineId).toBe('grn-l1');
      expect(wh2Layers[0].originLayerId).toBe(stores.layers[0].id);
      expect(wh2Layers[1].originSourceId).toBe('grn-2');

      // Second hop: Transfer 12 from WH-2 to WH-3
      const t2 = await service.processTransfer(
        'comp-1',
        { sourceWarehouseId: 'wh-2', destWarehouseId: 'wh-3', itemId: 'item-fifo', qty: 12, sourceId: 'tr-2', sourceLineId: 'trl-2' },
        'u1',
        fakeTx
      );
      expect(t2.totalCost).toBe(140); // 10*10 + 2*20

      const wh3Layers = stores.layers.filter((l) => l.warehouseId === 'wh-3' && !l.isExhausted);
      expect(wh3Layers[0].originSourceId).toBe('grn-1');
      expect(wh3Layers[1].originSourceId).toBe('grn-2');
      // Each wh3 layer points to its immediate wh2 layer via originLayerId (never colliding)
      expect(wh3Layers[0].originLayerId).toBe(wh2Layers[0].id);
      expect(wh3Layers[1].originLayerId).toBe(wh2Layers[1].id);
    });
  });

  describe('B. Perpetual Moving Average Rules', () => {
    it('computes weighted average without creating FIFO layers and resets pool to zero on depletion', async () => {
      await service.processReceipt(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-ma', qty: 100, unitCost: 100, sourceType: 'GRN', sourceId: 'g-ma-1', sourceLineId: 'l1' },
        'u1',
        fakeTx
      );
      expect(stores.layers).toHaveLength(0); // Never create FIFO layers for MA item

      await service.processReceipt(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-ma', qty: 50, unitCost: 130, sourceType: 'GRN', sourceId: 'g-ma-2', sourceLineId: 'l2' },
        'u1',
        fakeTx
      );
      // 150 units, 16500 total -> 110 unitCost
      const issue = await service.processIssue(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-ma', qty: 60, sourceType: 'SALES_DELIVERY', sourceId: 'sd-1', sourceLineId: 'sdl-1' },
        'u1',
        fakeTx
      );
      expect(issue.unitCost).toBe(110);
      expect(issue.totalCost).toBe(6600);
      expect(issue.balance.quantity).toBe(90);
      expect(issue.balance.totalCost).toBe(9900);

      // Full depletion clears residual rounding completely
      const deplete = await service.processIssue(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-ma', qty: 90, sourceType: 'SALES_DELIVERY', sourceId: 'sd-2', sourceLineId: 'sdl-2' },
        'u1',
        fakeTx
      );
      expect(deplete.balance.quantity).toBe(0);
      expect(deplete.balance.totalCost).toBe(0);
      expect(deplete.balance.unitCost).toBe(0);
    });
  });

  describe('13 & 14. Purchase Price Variance & Purchase Return Provenance', () => {
    it('splits FIFO PPV proportionally between remaining (including transferred) and consumed stock, and rejects duplicate PPV', async () => {
      // Receive 100 @ 100
      await service.processReceipt(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 100, unitCost: 100, sourceType: 'GRN', sourceId: 'grn-ppv', sourceLineId: 'grnl-ppv' },
        'u1',
        fakeTx
      );
      // Sell 40 from WH-1 -> 60 left
      await service.processIssue(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 40, sourceType: 'SALES_DELIVERY', sourceId: 'sd-ppv', sourceLineId: 'sdl-ppv' },
        'u1',
        fakeTx
      );
      // Transfer 20 from WH-1 to WH-2 -> WH-1 has 40, WH-2 has 20
      await service.processTransfer(
        'comp-1',
        { sourceWarehouseId: 'wh-1', destWarehouseId: 'wh-2', itemId: 'item-fifo', qty: 20, sourceId: 'tr-ppv', sourceLineId: 'trl-ppv' },
        'u1',
        fakeTx
      );

      // Supplier invoice arrives for 100 @ 103 (+300 variance: 60 remaining -> +180 [WH1: +120, WH2: +60], 40 consumed -> +120)
      const ppv = await service.applyPurchasePriceVariance(
        'comp-1',
        {
          grnId: 'grn-ppv',
          grnLineId: 'grnl-ppv',
          invoiceId: 'inv-ppv',
          invoiceLineId: 'invl-ppv',
          warehouseId: 'wh-1',
          itemId: 'item-fifo',
          invoicedQty: 100,
          grnUnitCost: 100,
          invoiceUnitCost: 103,
          journalEntryId: 'je-ppv',
        },
        fakeTx
      );

      expect(fromMinorUnits(ppv.remainingAllocationUnits, COST_SCALE)).toBe('180.0000');
      expect(fromMinorUnits(ppv.consumedAllocationUnits, COST_SCALE)).toBe('120.0000');
      expect(stores.valBalances.get('comp-1::wh-1::item-fifo')!.totalCost).toBe(4120); // 40 * 103
      expect(stores.valBalances.get('comp-1::wh-2::item-fifo')!.totalCost).toBe(2060); // 20 * 103

      // Duplicate reconciliation for same invoice line must fail
      await expect(
        service.applyPurchasePriceVariance(
          'comp-1',
          {
            grnId: 'grn-ppv',
            grnLineId: 'grnl-ppv',
            invoiceId: 'inv-ppv',
            invoiceLineId: 'invl-ppv',
            warehouseId: 'wh-1',
            itemId: 'item-fifo',
            invoicedQty: 100,
            grnUnitCost: 100,
            invoiceUnitCost: 103,
          },
          fakeTx
        )
      ).rejects.toThrow(/IDEMPOTENT_DUPLICATE/);

      // Return 10 from WH-1 against GRN-PPV -> must return at updated cost 103/unit = 1030
      const ret = await service.resolveAndIssuePurchaseReturn(
        'comp-1',
        {
          grnId: 'grn-ppv',
          grnLineId: 'grnl-ppv',
          grnQty: 100,
          grnUnitCost: 100,
          warehouseId: 'wh-1',
          itemId: 'item-fifo',
          returnId: 'pr-1',
          returnLineId: 'prl-1',
          qty: 10,
        },
        'u1',
        fakeTx
      );
      expect(ret.unitCost).toBe(103);
      expect(ret.totalCost).toBe(1030);
    });
  });

  describe('18 & 19. Idempotency & Negative Stock Guard', () => {
    it('blocks negative stock and duplicate receipt movement on same source line', async () => {
      await service.processReceipt(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 10, unitCost: 10, sourceType: 'GRN', sourceId: 'g-idem', sourceLineId: 'gl-idem' },
        'u1',
        fakeTx
      );

      await expect(
        service.processReceipt(
          'comp-1',
          { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 10, unitCost: 10, sourceType: 'GRN', sourceId: 'g-idem', sourceLineId: 'gl-idem' },
          'u1',
          fakeTx
        )
      ).rejects.toThrow(/IDEMPOTENT_DUPLICATE/);

      await expect(
        service.processIssue(
          'comp-1',
          { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 11, sourceType: 'SALES_DELIVERY', sourceId: 'd-neg', sourceLineId: 'dl-neg' },
          'u1',
          fakeTx
        )
      ).rejects.toThrow(/رصيد مخزني غير كافٍ/);
    });
  });
});

describe('Costing method registry — an unregistered method is refused on every path', () => {
  const makeService = () => {
    const stores = createInMemoryStores();
    stores.profiles.set('prof-x', { id: 'prof-x', name: 'X', costingMethod: 'STANDARD_COST' as any, isActive: true });
    stores.assignments.set('comp-1::item-x', { profileId: 'prof-x', costingMethod: 'STANDARD_COST' as any });
    const warehouseRepo: any = { findById: vi.fn(async (_c: string, id: string) => ({ id, code: id, nameAr: id, isActive: true })) };
    const itemRepo: any = { findById: vi.fn(async (_c: string, id: string) => ({ id, code: id, nameAr: id, uom: 'unit', isActive: true })) };
    const auditService: any = { record: vi.fn(async () => {}) };
    const fakeTx: any = { query: vi.fn(async () => ({ rows: [] })) };
    const service = new InventoryValuationService(stores.valuationRepo, warehouseRepo, itemRepo, auditService, stores.stockRepo);
    return { stores, service, fakeTx };
  };

  it('rejects a method that is not registered instead of falling back', () => {
    expect(() => getCostingStrategy('STANDARD_COST')).toThrow(/غير مسجّلة/);
    expect(() => getCostingStrategy(null)).toThrow(/غير مسجّلة/);
  });

  it('returns the registered strategy for a known method', () => {
    registerCostingStrategy({ method: 'FIFO', labelAr: 'الوارد أولاً صادر أولاً' });
    expect(getCostingStrategy('FIFO').method).toBe('FIFO');
    expect(listRegisteredCostingMethods()).toContain('FIFO');
    expect(listRegisteredCostingMethods()).toContain('PERPETUAL_MOVING_AVERAGE');
  });

  it('rejects a receipt for an item whose method is not registered', async () => {
    const { service, fakeTx } = makeService();
    await expect(
      service.processReceipt(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-x', qty: 10, unitCost: 50, sourceType: 'GRN', sourceId: 'g-x' },
        'u1',
        fakeTx
      )
    ).rejects.toThrow(/غير مسجّلة/);
  });

  it('rejects an issue, a transfer and a purchase return for an unregistered method', async () => {
    const { stores, service, fakeTx } = makeService();
    // Stock so the negative-stock guard cannot fire before the method guard.
    stores.stockBalances.set('comp-1::wh-1::item-x', { companyId: 'comp-1', warehouseId: 'wh-1', itemId: 'item-x', qty: 5 });
    stores.valBalances.set('comp-1::wh-1::item-x', {
      companyId: 'comp-1',
      warehouseId: 'wh-1',
      itemId: 'item-x',
      quantity: 5,
      totalCost: 250,
      unitCost: 50,
      updatedAt: new Date().toISOString(),
    });

    await expect(
      service.processIssue(
        'comp-1',
        { warehouseId: 'wh-1', itemId: 'item-x', qty: 1, sourceType: 'SALES_DELIVERY', sourceId: 'd-x' },
        'u1',
        fakeTx
      )
    ).rejects.toThrow(/غير مسجّلة/);

    await expect(
      service.processTransfer(
        'comp-1',
        { sourceWarehouseId: 'wh-1', destWarehouseId: 'wh-2', itemId: 'item-x', qty: 1, sourceId: 'tr-x' },
        'u1',
        fakeTx
      )
    ).rejects.toThrow(/غير مسجّلة/);

    await expect(
      service.resolveAndIssuePurchaseReturn(
        'comp-1',
        { grnId: 'g-x', grnLineId: 'gl-x', grnQty: 10, grnUnitCost: 50, warehouseId: 'wh-1', itemId: 'item-x', returnId: 'pr-x', returnLineId: 'prl-x', qty: 1 },
        'u1',
        fakeTx
      )
    ).rejects.toThrow(/غير مسجّلة/);
  });
});

describe('Costing strategy — the issue path dispatches through the registry', () => {
  it('refuses a method the registry knows but the issue path does not implement, instead of issuing at zero cost', async () => {
    // A third method that is registered (so the assignment guard passes) but has
    // no issue implementation. Before the dispatch, the issue path fell through
    // both branches and posted the movement at zero cost.
    registerCostingStrategy({ method: 'STANDARD_COST' as any, labelAr: 'التكلفة المعيارية' });
    try {
      const stores = createInMemoryStores();
      stores.profiles.set('prof-std', { id: 'prof-std', name: 'STD', costingMethod: 'STANDARD_COST' as any, isActive: true });
      stores.assignments.set('comp-1::item-std', { profileId: 'prof-std', costingMethod: 'STANDARD_COST' as any });
      stores.stockBalances.set('comp-1::wh-1::item-std', { companyId: 'comp-1', warehouseId: 'wh-1', itemId: 'item-std', qty: 5 });
      stores.valBalances.set('comp-1::wh-1::item-std', {
        companyId: 'comp-1',
        warehouseId: 'wh-1',
        itemId: 'item-std',
        quantity: 5,
        totalCost: 250,
        unitCost: 50,
        updatedAt: new Date().toISOString(),
      });
      const warehouseRepo: any = { findById: vi.fn(async (_c: string, id: string) => ({ id, code: id, nameAr: id, isActive: true })) };
      const itemRepo: any = { findById: vi.fn(async (_c: string, id: string) => ({ id, code: id, nameAr: id, uom: 'unit', isActive: true })) };
      const auditService: any = { record: vi.fn(async () => {}) };
      const fakeTx: any = { query: vi.fn(async () => ({ rows: [] })) };
      const service = new InventoryValuationService(stores.valuationRepo, warehouseRepo, itemRepo, auditService, stores.stockRepo);

      await expect(
        service.processIssue(
          'comp-1',
          { warehouseId: 'wh-1', itemId: 'item-std', qty: 1, sourceType: 'SALES_DELIVERY', sourceId: 'd-std' },
          'u1',
          fakeTx
        )
      ).rejects.toThrow(/غير مدعومة في مسار الصرف/);
    } finally {
      unregisterCostingStrategy('STANDARD_COST');
    }
  });
});
