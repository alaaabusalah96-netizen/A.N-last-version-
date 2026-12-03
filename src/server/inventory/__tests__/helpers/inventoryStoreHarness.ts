import { vi } from "vitest";
import {
  CostingMethod,
  CostLayer,
  ValuationBalance,
  ValuationMovement,
  CostAdjustmentRecord,
  CostAllocationRecord,
  MaSourceBalance,
  MaSourceEvent,
} from "../../inventoryValuationTypes.js";
import {
  parseExactUnits,
  mulExactUnits,
  divExactUnits,
  allocateProportionalUnits,
  fromMinorUnits,
  QTY_SCALE,
  COST_SCALE,
} from "../../../lib/numeric.js";

/**
 * Stateful in-memory valuation & stock store verifying Phase 1 core invariants
 * without relying on trivial stub return values.
 */
export function createInMemoryStores() {
  const assignments = new Map<string, { profileId: string; costingMethod: CostingMethod }>();
  const profiles = new Map<string, { id: string; name: string; costingMethod: CostingMethod; isActive: boolean }>();
  const valBalances = new Map<string, ValuationBalance>();
  const stockBalances = new Map<string, { companyId: string; warehouseId: string; itemId: string; qty: number }>();
  const layers: CostLayer[] = [];
  const movements: ValuationMovement[] = [];
  const allocations: CostAllocationRecord[] = [];
  const adjustments: CostAdjustmentRecord[] = [];
  const maSourceBalances: MaSourceBalance[] = [];
  const maSourceEvents: MaSourceEvent[] = [];
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;
  const key = (c: string, w: string, i: string) => `${c}::${w}::${i}`;

  const valuationRepo: any = {
    listProfiles: vi.fn(async () => Array.from(profiles.values())),
    findProfileById: vi.fn(async (_c: string, id: string) => profiles.get(id) || null),
    createProfile: vi.fn(async (companyId: string, input: any) => {
      const p = { id: nextId('prof'), companyId, name: input.name, costingMethod: input.costingMethod, isDefault: Boolean(input.isDefault), isActive: true, createdAt: new Date().toISOString() };
      profiles.set(p.id, p);
      return p;
    }),
    getItemAssignment: vi.fn(async (companyId: string, itemId: string) => {
      const a = assignments.get(`${companyId}::${itemId}`);
      if (!a) return null;
      return { companyId, itemId, profileId: a.profileId, costingMethod: a.costingMethod, assignedAt: new Date().toISOString() };
    }),
    hasFinancialMovementsForItem: vi.fn(async (companyId: string, itemId: string) => {
      return movements.some((m) => m.companyId === companyId && m.itemId === itemId)
        || layers.some((l) => l.companyId === companyId && l.itemId === itemId)
        || Array.from(valBalances.values()).some((b) => b.companyId === companyId && b.itemId === itemId && (b.quantity > 0 || b.totalCost > 0));
    }),
    assignItemProfile: vi.fn(async (companyId: string, itemId: string, profileId: string) => {
      const p = profiles.get(profileId)!;
      assignments.set(`${companyId}::${itemId}`, { profileId, costingMethod: p.costingMethod });
      return { companyId, itemId, profileId, costingMethod: p.costingMethod, assignedAt: new Date().toISOString() };
    }),
    lockValuationBalanceForUpdate: vi.fn(async (companyId: string, warehouseId: string, itemId: string) => {
      const k = key(companyId, warehouseId, itemId);
      if (!valBalances.has(k)) {
        valBalances.set(k, {
          companyId,
          warehouseId,
          itemId,
          quantity: 0,
          totalCost: 0,
          unitCost: 0,
          updatedAt: new Date().toISOString(),
        });
      }
      return { ...valBalances.get(k)! };
    }),
    setValuationBalanceExact: vi.fn(async (companyId: string, warehouseId: string, itemId: string, qty: string, totalCost: string, unitCost: string) => {
      const row: ValuationBalance = {
        companyId,
        warehouseId,
        itemId,
        quantity: Number(qty),
        totalCost: Number(totalCost),
        unitCost: Number(unitCost),
        updatedAt: new Date().toISOString(),
      };
      valBalances.set(key(companyId, warehouseId, itemId), row);
      return { ...row };
    }),
    createCostLayer: vi.fn(async (companyId: string, input: any) => {
      const layer: CostLayer = {
        id: nextId('layer'),
        companyId,
        warehouseId: input.warehouseId,
        itemId: input.itemId,
        originalQty: Number(input.originalQty),
        remainingQty: Number(input.originalQty),
        unitCost: Number(input.unitCost),
        totalCost: Number(input.totalCost),
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        sourceLineId: input.sourceLineId ?? null,
        originLayerId: input.originLayerId ?? null,
        originSourceType: input.originSourceType ?? input.sourceType,
        originSourceId: input.originSourceId ?? input.sourceId,
        originSourceLineId: input.originSourceLineId ?? input.sourceLineId ?? null,
        effectiveDate: input.effectiveDate || new Date(Date.now() + seq * 1000).toISOString(),
        isExhausted: false,
        createdAt: new Date().toISOString(),
      };
      layers.push(layer);
      return { ...layer };
    }),
    listActiveCostLayersForUpdate: vi.fn(async (companyId: string, warehouseId: string, itemId: string) => {
      return layers
        .filter((l) => l.companyId === companyId && l.warehouseId === warehouseId && l.itemId === itemId && !l.isExhausted && l.remainingQty > 0)
        .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.id.localeCompare(b.id))
        .map((l) => ({ ...l }));
    }),
    findLayersByOriginLineForUpdate: vi.fn(async (companyId: string, sourceId: string, sourceLineId: string) => {
      return layers
        .filter(
          (l) =>
            l.companyId === companyId &&
            ((l.sourceId === sourceId && l.sourceLineId === sourceLineId) ||
              (l.originSourceId === sourceId && l.originSourceLineId === sourceLineId))
        )
        .map((l) => ({ ...l }));
    }),
    updateCostLayerRemaining: vi.fn(async (companyId: string, layerId: string, remQty: string, totalCost: string, isExhausted: boolean) => {
      const l = layers.find((x) => x.companyId === companyId && x.id === layerId)!;
      l.remainingQty = Number(remQty);
      l.totalCost = Number(totalCost);
      l.isExhausted = isExhausted;
    }),
    updateCostLayerValuation: vi.fn(async (companyId: string, layerId: string, unitCost: string, totalCost: string) => {
      const l = layers.find((x) => x.companyId === companyId && x.id === layerId)!;
      l.unitCost = Number(unitCost);
      l.totalCost = Number(totalCost);
    }),
    findValuationMovementByIdempotency: vi.fn(async (companyId: string, warehouseId: string, itemId: string, movementType: string, sourceType: string, sourceId: string, sourceLineId?: string | null) => {
      return (
        movements.find(
          (m) =>
            m.companyId === companyId &&
            m.warehouseId === warehouseId &&
            m.itemId === itemId &&
            m.movementType === movementType &&
            m.sourceType === sourceType &&
            m.sourceId === sourceId &&
            (m.sourceLineId ?? null) === (sourceLineId ?? null)
        ) || null
      );
    }),
    createValuationMovement: vi.fn(async (companyId: string, input: any) => {
      const m: ValuationMovement = {
        id: nextId('mov'),
        companyId,
        warehouseId: input.warehouseId,
        itemId: input.itemId,
        movementType: input.movementType,
        qty: Number(input.qty),
        unitCost: Number(input.unitCost),
        totalCost: Number(input.totalCost),
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        sourceLineId: input.sourceLineId ?? null,
        journalEntryId: input.journalEntryId ?? null,
        reason: input.reason ?? null,
        costSource: input.costSource ?? null,
        costingMethod: input.costingMethod ?? null,
        referenceMovementId: input.referenceMovementId ?? null,
        notes: input.notes ?? null,
        createdBy: input.createdBy ?? null,
        createdAt: new Date().toISOString(),
      };
      movements.push(m);
      return { ...m };
    }),
    createCostAllocation: vi.fn(async (companyId: string, input: any) => {
      allocations.push({
        id: nextId('alloc'),
        companyId,
        valuationMovementId: input.valuationMovementId,
        costLayerId: input.costLayerId ?? null,
        allocatedQty: Number(input.allocatedQty),
        unitCost: Number(input.unitCost),
        allocatedCost: Number(input.allocatedCost),
        createdAt: new Date().toISOString(),
      });
    }),
    findCostAdjustmentsByInvoiceLine: vi.fn(async (companyId: string, invoiceLineId: string) =>
      adjustments.filter((a) => a.companyId === companyId && a.invoiceLineId === invoiceLineId)
    ),
    findCostAdjustmentsByGrnLine: vi.fn(async (companyId: string, grnLineId: string) =>
      adjustments.filter((a) => a.companyId === companyId && a.grnLineId === grnLineId && a.status === 'posted')
    ),
    createCostAdjustment: vi.fn(async (companyId: string, input: any) => {
      const a: CostAdjustmentRecord = {
        id: nextId('adj'),
        companyId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        sourceLineId: input.sourceLineId ?? null,
        grnId: input.grnId ?? null,
        grnLineId: input.grnLineId ?? null,
        invoiceId: input.invoiceId ?? null,
        invoiceLineId: input.invoiceLineId ?? null,
        costLayerId: input.costLayerId ?? null,
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        costingMethod: input.costingMethod ?? null,
        qtyBasis: Number(input.qtyBasis),
        originalUnitCost: Number(input.originalUnitCost),
        finalUnitCost: Number(input.finalUnitCost),
        unitVariance: Number(input.unitVariance),
        adjustmentAmount: Number(input.adjustmentAmount),
        remainingAllocation: Number(input.remainingAllocation),
        consumedAllocation: Number(input.consumedAllocation),
        status: input.status || 'posted',
        reason: input.reason ?? null,
        journalEntryId: input.journalEntryId ?? null,
        approvedBy: input.approvedBy ?? null,
        approvedAt: null,
        createdBy: input.createdBy ?? null,
        createdAt: new Date().toISOString(),
      };
      adjustments.push(a);
      return { ...a };
    }),
    upsertMaSourceBalance: vi.fn(async (companyId: string, input: any) => {
      const idx = maSourceBalances.findIndex(
        (b) =>
          b.companyId === companyId &&
          b.warehouseId === input.warehouseId &&
          b.itemId === input.itemId &&
          b.sourceType === input.sourceType &&
          b.sourceId === input.sourceId &&
          (b.sourceLineId ?? null) === (input.sourceLineId ?? null) &&
          b.originSourceType === input.originSourceType &&
          b.originSourceId === input.originSourceId &&
          (b.originSourceLineId ?? null) === (input.originSourceLineId ?? null)
      );
      const now = new Date().toISOString();
      if (idx >= 0) {
        const cur = maSourceBalances[idx];
        cur.grnId = cur.grnId ?? input.grnId ?? null;
        cur.grnLineId = cur.grnLineId ?? input.grnLineId ?? null;
        cur.receivedQty = Number(input.receivedQty);
        cur.remainingQty = Number(input.remainingQty);
        cur.consumedQty = Number(input.consumedQty);
        cur.originalValue = Number(input.originalValue);
        cur.remainingValue = Number(input.remainingValue);
        cur.consumedValue = Number(input.consumedValue);
        cur.updatedAt = now;
        return { ...cur };
      }
      const row: MaSourceBalance = {
        id: nextId('masb'),
        companyId,
        warehouseId: input.warehouseId,
        itemId: input.itemId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        sourceLineId: input.sourceLineId ?? null,
        originSourceType: input.originSourceType,
        originSourceId: input.originSourceId,
        originSourceLineId: input.originSourceLineId ?? null,
        grnId: input.grnId ?? null,
        grnLineId: input.grnLineId ?? null,
        receivedQty: Number(input.receivedQty),
        remainingQty: Number(input.remainingQty),
        consumedQty: Number(input.consumedQty),
        originalValue: Number(input.originalValue),
        remainingValue: Number(input.remainingValue),
        consumedValue: Number(input.consumedValue),
        createdAt: now,
        updatedAt: now,
      };
      maSourceBalances.push(row);
      return { ...row };
    }),
    listMaSourceBalancesForUpdate: vi.fn(async (companyId: string, warehouseId: string, itemId: string) =>
      maSourceBalances
        .filter((b) => b.companyId === companyId && b.warehouseId === warehouseId && b.itemId === itemId && b.remainingQty > 0)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        .map((b) => ({ ...b }))
    ),
    findMaSourceBalancesByGrnLineForUpdate: vi.fn(async (companyId: string, grnLineId: string) =>
      maSourceBalances
        .filter((b) => b.companyId === companyId && (b.grnLineId === grnLineId || b.originSourceLineId === grnLineId))
        .sort((a, b) => a.warehouseId.localeCompare(b.warehouseId) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        .map((b) => ({ ...b }))
    ),
    updateMaSourceBalanceQuantities: vi.fn(
      async (
        companyId: string,
        id: string,
        remainingQty: string | number,
        consumedQty: string | number,
        _tx: any,
        remainingValue?: string | number,
        consumedValue?: string | number
      ) => {
        const b = maSourceBalances.find((x) => x.companyId === companyId && x.id === id);
        if (!b) return;
        const rQty = Number(remainingQty);
        const cQty = Number(consumedQty);
        if (rQty < 0 || cQty < 0) throw new Error('CHECK_VIOLATION: negative qty in ma_source_balance');
        b.remainingQty = rQty;
        b.consumedQty = cQty;
        if (remainingValue !== undefined && consumedValue !== undefined) {
          const rVal = Number(remainingValue);
          const cVal = Number(consumedValue);
          if (rVal < 0 || cVal < 0) throw new Error('CHECK_VIOLATION: negative value in ma_source_balance');
          if (Math.abs(rVal + cVal - b.originalValue) > 0.0001) {
            throw new Error(`CHECK_VIOLATION: remaining_value(${rVal}) + consumed_value(${cVal}) !== original_value(${b.originalValue})`);
          }
          b.remainingValue = rVal;
          b.consumedValue = cVal;
        }
        b.updatedAt = new Date().toISOString();
      }
    ),
    createMaSourceEvent: vi.fn(async (companyId: string, input: any) => {
      const existing = maSourceEvents.find(
        (e) =>
          e.companyId === companyId &&
          e.eventType === input.eventType &&
          e.warehouseId === input.warehouseId &&
          e.itemId === input.itemId &&
          e.originSourceType === input.originSourceType &&
          e.originSourceId === input.originSourceId &&
          (e.originSourceLineId ?? null) === (input.originSourceLineId ?? null) &&
          e.sourceType === input.sourceType &&
          e.sourceId === input.sourceId &&
          (e.sourceLineId ?? null) === (input.sourceLineId ?? null)
      );
      if (existing) return { ...existing };
      const ev: MaSourceEvent = {
        id: nextId('mase'),
        companyId,
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        sourceLineId: input.sourceLineId ?? null,
        originSourceType: input.originSourceType,
        originSourceId: input.originSourceId,
        originSourceLineId: input.originSourceLineId ?? null,
        grnId: input.grnId ?? null,
        grnLineId: input.grnLineId ?? null,
        eventType: input.eventType,
        quantity: Number(input.quantity),
        valueDelta: Number(input.valueDelta),
        referenceMovementId: input.referenceMovementId ?? null,
        createdAt: new Date().toISOString(),
      };
      maSourceEvents.push(ev);
      return { ...ev };
    }),
  };

  valuationRepo.updateMaSourceBalanceQuantitiesBulk = vi.fn(async (companyId: string, rows: any[], ex: any) => {
    for (const r of rows) await valuationRepo.updateMaSourceBalanceQuantities(companyId, r.id, r.remainingQty, r.consumedQty, ex, r.remainingValue, r.consumedValue);
  });
  valuationRepo.createMaSourceEventsMulti = vi.fn(async (companyId: string, common: any, rows: any[], ex: any) => {
    for (const r of rows) await valuationRepo.createMaSourceEvent(companyId, { ...common, ...r }, ex);
  });

  const stockRepo: any = {
    ensureBalanceRow: vi.fn(async (companyId: string, warehouseId: string, itemId: string) => {
      const k = key(companyId, warehouseId, itemId);
      if (!stockBalances.has(k)) {
        stockBalances.set(k, { companyId, warehouseId, itemId, qty: 0 });
      }
    }),
    getBalanceForUpdate: vi.fn(async (companyId: string, warehouseId: string, itemId: string) => {
      const s = stockBalances.get(key(companyId, warehouseId, itemId));
      return s ? { ...s } : null;
    }),
    incrementBalance: vi.fn(async (companyId: string, warehouseId: string, itemId: string, qty: number) => {
      const k = key(companyId, warehouseId, itemId);
      const cur = stockBalances.get(k) || { companyId, warehouseId, itemId, qty: 0 };
      const sumUnits = parseExactUnits(cur.qty, QTY_SCALE) + parseExactUnits(qty, QTY_SCALE);
      const next = { ...cur, qty: Number(fromMinorUnits(sumUnits, QTY_SCALE)) };
      stockBalances.set(k, next);
      return { ...next };
    }),
    decrementBalance: vi.fn(async (companyId: string, warehouseId: string, itemId: string, qty: number) => {
      const k = key(companyId, warehouseId, itemId);
      const cur = stockBalances.get(k);
      if (!cur) return null;
      const curUnits = parseExactUnits(cur.qty, QTY_SCALE);
      const decUnits = parseExactUnits(qty, QTY_SCALE);
      if (curUnits < decUnits) return null;
      const next = { ...cur, qty: Number(fromMinorUnits(curUnits - decUnits, QTY_SCALE)) };
      stockBalances.set(k, next);
      return { ...next };
    }),
  };

  return { profiles, assignments, valBalances, stockBalances, layers, movements, allocations, adjustments, maSourceBalances, maSourceEvents, valuationRepo, stockRepo };
}
