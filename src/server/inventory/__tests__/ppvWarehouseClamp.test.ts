import { describe, it, expect, vi } from 'vitest';
import { InventoryValuationService } from '../inventoryValuationService.js';

/**
 * Reproduces the FIFO clamp branch of applyPurchasePriceVariance: the negative price variance is larger than
 * the warehouse's total valuation balance, so part of it cannot reduce the warehouse total at all.
 *
 * Case: GRN 100 units @ 100 (layer total 10,000.00), warehouse total balance 1,000.00, supplier invoice at 50
 * => price variance -5,000.00. The warehouse can only absorb -1,000.00, so the remaining -4,000.00 belongs to
 * goods already consumed (COGS). Remaining + consumed must still add back to the real variance.
 */
const COMPANY = '11111111-1111-4111-8111-111111111111';
const GRN = '44444444-4444-4444-8444-444444444444';
const GRN_LINE = '44444444-4444-4444-8444-444444444445';
const INVOICE = '77777777-7777-4777-8777-777777777771';
const INVOICE_LINE = '77777777-7777-4777-8777-777777777772';
const ITEM = '66666666-6666-4666-8666-666666666666';
const WAREHOUSE = '33333333-3333-4333-8333-333333333333';
const LAYER = '99999999-9999-4999-8999-999999999999';

function buildService() {
  const layer = {
    id: LAYER,
    companyId: COMPANY,
    warehouseId: WAREHOUSE,
    itemId: ITEM,
    originalQty: '100.0000',
    remainingQty: '100.0000',
    unitCost: '100.0000',
    totalCost: '10000.0000',
    sourceType: 'GRN',
    sourceId: GRN,
    sourceLineId: GRN_LINE,
    originLayerId: null,
    originSourceType: 'GRN',
    originSourceId: GRN,
    originSourceLineId: GRN_LINE,
    effectiveDate: '2026-12-01',
    isExhausted: false,
    createdAt: '2026-12-01',
  };
  const repo: any = {
    getItemAssignment: vi.fn().mockResolvedValue({ itemId: ITEM, profileId: 'profile-1', costingMethod: 'FIFO' }),
    getItemCostingMethod: vi.fn().mockResolvedValue({ method: 'FIFO', profileId: 'profile-1' }),
    findCostAdjustmentsByInvoiceLine: vi.fn().mockResolvedValue([]),
    findLayersByOriginLineForUpdate: vi.fn().mockResolvedValue([layer]),
    updateCostLayerValuation: vi.fn().mockResolvedValue(undefined),
    lockValuationBalanceForUpdate: vi.fn().mockResolvedValue({ quantity: '10.0000', totalCost: '1000.0000' }),
    setValuationBalanceExact: vi.fn().mockResolvedValue(undefined),
    createCostAdjustment: vi.fn(async (_c: string, input: any) => ({
      id: `adj-${input.costLayerId || 'x'}`,
      remainingAllocation: input.remainingAllocation,
      consumedAllocation: input.consumedAllocation,
      adjustmentAmount: input.adjustmentAmount,
    })),
    createMaSourceEvent: vi.fn().mockResolvedValue(undefined),
  };
  const svc = new InventoryValuationService(repo, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  return { svc, repo };
}

describe('applyPurchasePriceVariance: negative variance larger than the warehouse balance', () => {
  it('splits the variance exactly between remaining inventory and consumed COGS', async () => {
    const { svc } = buildService();
    const result = await svc.applyPurchasePriceVariance(
      COMPANY,
      {
        grnId: GRN,
        grnLineId: GRN_LINE,
        invoiceId: INVOICE,
        invoiceLineId: INVOICE_LINE,
        warehouseId: WAREHOUSE,
        itemId: ITEM,
        invoicedQty: 100,
        grnUnitCost: 100,
        invoiceUnitCost: 50,
      } as any,
      { query: vi.fn() } as any
    );

    // The real variance is -5,000.00: -1,000.00 can reduce inventory, the other -4,000.00 is COGS.
    expect(result.totalVarianceMoneyUnits).toBe(-500000n);
    expect(result.remainingMoneyUnits).toBe(-100000n);
    expect(result.consumedMoneyUnits).toBe(-400000n);
    // The two buckets must always add back to the variance they split.
    expect(result.remainingMoneyUnits + result.consumedMoneyUnits).toBe(result.totalVarianceMoneyUnits);
  });
});
