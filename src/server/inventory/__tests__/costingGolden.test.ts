import { describe, it, expect, vi, beforeEach } from 'vitest';
import { InventoryValuationService } from '../inventoryValuationService.js';
import { createInMemoryStores } from './helpers/inventoryStoreHarness.js';
import { fromMinorUnits, COST_SCALE } from '../../lib/numeric.js';

/**
 * Golden test for the costing engine (Phase 0 of the costing-methods plan).
 *
 * Purpose: freeze the exact arithmetic the current FIFO and perpetual moving
 * average paths produce, so the strategy/registry restructure cannot move a
 * single figure. Numbers below were captured from the pre-restructure code and
 * must not be edited to make a refactor pass: a diff here means behaviour
 * changed.
 *
 * Every figure is recorded as a fixed-point string with two decimals.
 */

const m = (n: number) => n.toFixed(2);

describe('Costing golden — FIFO path', () => {
  let stores: ReturnType<typeof createInMemoryStores>;
  let service: InventoryValuationService;
  let fakeTx: any;

  beforeEach(() => {
    stores = createInMemoryStores();
    stores.profiles.set('prof-fifo', { id: 'prof-fifo', name: 'FIFO', costingMethod: 'FIFO', isActive: true });
    stores.assignments.set('comp-1::item-fifo', { profileId: 'prof-fifo', costingMethod: 'FIFO' });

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

  it('produces the recorded fixed-point ledger across receipt, issue and transfer', async () => {
    const ledger: string[] = [];

    const r1 = await service.processReceipt(
      'comp-1',
      { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 10, unitCost: 10, sourceType: 'GRN', sourceId: 'g-1', sourceLineId: 'gl-1', effectiveDate: '2026-01-01T00:00:00Z' },
      'u1',
      fakeTx
    );
    ledger.push(`receipt1 cost=${m(r1.balance.totalCost)} balQty=${r1.balance.quantity} balCost=${m(r1.balance.totalCost)}`);

    const r2 = await service.processReceipt(
      'comp-1',
      { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 20, unitCost: 15, sourceType: 'GRN', sourceId: 'g-2', sourceLineId: 'gl-2', effectiveDate: '2026-01-02T00:00:00Z' },
      'u1',
      fakeTx
    );
    ledger.push(`receipt2 balQty=${r2.balance.quantity} balCost=${m(r2.balance.totalCost)}`);

    const i1 = await service.processIssue(
      'comp-1',
      { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 15, sourceType: 'SALES_DELIVERY', sourceId: 'd-1', sourceLineId: 'dl-1' },
      'u1',
      fakeTx
    );
    ledger.push(`issue15 totalCost=${m(i1.totalCost)} layers=${i1.allocatedLayers.length} balQty=${i1.balance.quantity} balCost=${m(i1.balance.totalCost)}`);

    const t1 = await service.processTransfer(
      'comp-1',
      { sourceWarehouseId: 'wh-1', destWarehouseId: 'wh-2', itemId: 'item-fifo', qty: 15, sourceId: 'tr-1', sourceLineId: 'trl-1' },
      'u1',
      fakeTx
    );
    ledger.push(`transfer15 totalCost=${m(t1.totalCost)}`);

    const wh2 = stores.layers.filter((l) => l.warehouseId === 'wh-2' && !l.isExhausted);
    ledger.push(`wh2 layers=${wh2.length} ` + wh2.map((l) => `${l.remainingQty}@${m(l.unitCost)}`).join('|'));

    const i2 = await service.processIssue(
      'comp-1',
      { warehouseId: 'wh-2', itemId: 'item-fifo', qty: 15, sourceType: 'SALES_DELIVERY', sourceId: 'd-2', sourceLineId: 'dl-2' },
      'u1',
      fakeTx
    );
    ledger.push(`issue15wh2 totalCost=${m(i2.totalCost)} layers=${i2.allocatedLayers.length} balQty=${i2.balance.quantity} balCost=${m(i2.balance.totalCost)}`);

    expect(ledger).toEqual([
      "receipt1 cost=100.00 balQty=10 balCost=100.00",
      "receipt2 balQty=30 balCost=400.00",
      "issue15 totalCost=175.00 layers=2 balQty=15 balCost=225.00",
      "transfer15 totalCost=225.00",
      "wh2 layers=1 15@15.00",
      "issue15wh2 totalCost=225.00 layers=1 balQty=0 balCost=0.00",
    ]);
  });
});

describe('Costing golden — perpetual moving average path', () => {
  let stores: ReturnType<typeof createInMemoryStores>;
  let service: InventoryValuationService;
  let fakeTx: any;

  beforeEach(() => {
    stores = createInMemoryStores();
    stores.profiles.set('prof-ma', { id: 'prof-ma', name: 'MA', costingMethod: 'PERPETUAL_MOVING_AVERAGE', isActive: true });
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

  it('produces the recorded fixed-point ledger across three receipts and two issues', async () => {
    const ledger: string[] = [];

    const r1 = await service.processReceipt(
      'comp-1',
      { warehouseId: 'wh-1', itemId: 'item-ma', qty: 10, unitCost: 10, sourceType: 'GRN', sourceId: 'g-1', sourceLineId: 'gl-1', effectiveDate: '2026-01-01T00:00:00Z' },
      'u1',
      fakeTx
    );
    ledger.push(`receipt10@10 balQty=${r1.balance.quantity} balCost=${m(r1.balance.totalCost)}`);

    const r2 = await service.processReceipt(
      'comp-1',
      { warehouseId: 'wh-1', itemId: 'item-ma', qty: 10, unitCost: 20, sourceType: 'GRN', sourceId: 'g-2', sourceLineId: 'gl-2', effectiveDate: '2026-01-02T00:00:00Z' },
      'u1',
      fakeTx
    );
    ledger.push(`receipt10@20 balQty=${r2.balance.quantity} balCost=${m(r2.balance.totalCost)}`);

    const i1 = await service.processIssue(
      'comp-1',
      { warehouseId: 'wh-1', itemId: 'item-ma', qty: 4, sourceType: 'SALES_DELIVERY', sourceId: 'd-1', sourceLineId: 'dl-1' },
      'u1',
      fakeTx
    );
    ledger.push(`issue4 totalCost=${m(i1.totalCost)} balQty=${i1.balance.quantity} balCost=${m(i1.balance.totalCost)}`);

    const r3 = await service.processReceipt(
      'comp-1',
      { warehouseId: 'wh-1', itemId: 'item-ma', qty: 6, unitCost: 30, sourceType: 'GRN', sourceId: 'g-3', sourceLineId: 'gl-3', effectiveDate: '2026-01-03T00:00:00Z' },
      'u1',
      fakeTx
    );
    ledger.push(`receipt6@30 balQty=${r3.balance.quantity} balCost=${m(r3.balance.totalCost)}`);

    const i2 = await service.processIssue(
      'comp-1',
      { warehouseId: 'wh-1', itemId: 'item-ma', qty: 22, sourceType: 'SALES_DELIVERY', sourceId: 'd-2', sourceLineId: 'dl-2' },
      'u1',
      fakeTx
    );
    ledger.push(`issue22 totalCost=${m(i2.totalCost)} balQty=${i2.balance.quantity} balCost=${m(i2.balance.totalCost)}`);

    ledger.push(`fifo layers created=${stores.layers.length}`);

    expect(ledger).toEqual([
      "receipt10@10 balQty=10 balCost=100.00",
      "receipt10@20 balQty=20 balCost=300.00",
      "issue4 totalCost=60.00 balQty=16 balCost=240.00",
      "receipt6@30 balQty=22 balCost=420.00",
      "issue22 totalCost=420.00 balQty=0 balCost=0.00",
      "fifo layers created=0",
    ]);
  });
});

describe('Costing golden — purchase price variance and purchase return', () => {
  let stores: ReturnType<typeof createInMemoryStores>;
  let service: InventoryValuationService;
  let fakeTx: any;

  beforeEach(() => {
    stores = createInMemoryStores();
    stores.profiles.set('prof-fifo', { id: 'prof-fifo', name: 'FIFO', costingMethod: 'FIFO', isActive: true });
    stores.assignments.set('comp-1::item-fifo', { profileId: 'prof-fifo', costingMethod: 'FIFO' });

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

  it('produces the recorded fixed-point ledger for PPV split and purchase return at updated cost', async () => {
    const ledger: string[] = [];

    await service.processReceipt(
      'comp-1',
      { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 100, unitCost: 100, sourceType: 'GRN', sourceId: 'grn-ppv', sourceLineId: 'grnl-ppv', effectiveDate: '2026-01-01T00:00:00Z' },
      'u1',
      fakeTx
    );
    await service.processIssue(
      'comp-1',
      { warehouseId: 'wh-1', itemId: 'item-fifo', qty: 40, sourceType: 'SALES_DELIVERY', sourceId: 'sd-ppv', sourceLineId: 'sdl-ppv' },
      'u1',
      fakeTx
    );
    await service.processTransfer(
      'comp-1',
      { sourceWarehouseId: 'wh-1', destWarehouseId: 'wh-2', itemId: 'item-fifo', qty: 20, sourceId: 'tr-ppv', sourceLineId: 'trl-ppv' },
      'u1',
      fakeTx
    );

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
    ledger.push(`ppv remaining=${fromMinorUnits(ppv.remainingAllocationUnits, COST_SCALE)} consumed=${fromMinorUnits(ppv.consumedAllocationUnits, COST_SCALE)}`);
    ledger.push(`wh1 cost=${m(stores.valBalances.get('comp-1::wh-1::item-fifo')!.totalCost / 100)}`);
    ledger.push(`wh2 cost=${m(stores.valBalances.get('comp-1::wh-2::item-fifo')!.totalCost / 100)}`);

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
    ledger.push(`return10 unitCost=${m(ret.unitCost)} totalCost=${m(ret.totalCost)}`);
    ledger.push(`wh1 after return cost=${m(stores.valBalances.get('comp-1::wh-1::item-fifo')!.totalCost / 100)} qty=${stores.valBalances.get('comp-1::wh-1::item-fifo')!.quantity}`);

    expect(ledger).toEqual([
      "ppv remaining=180.0000 consumed=120.0000",
      "wh1 cost=41.20",
      "wh2 cost=20.60",
      "return10 unitCost=103.00 totalCost=1030.00",
      "wh1 after return cost=30.90 qty=30",
    ]);
  });
});
