import { describe, expect, it, vi } from 'vitest';
import { InventoryValuationService } from '../inventoryValuationService.js';

/**
 * 6: a supplier credit note that is a price reduction is split between inventory (goods still on hand)
 * and cost of sales. For a pooled costing method the "still on hand" quantity was read per invoice line
 * from the warehouse balance, so two lines of the same item each claimed the whole balance: 8 + 8 = 16
 * on hand when only 10 exist. That sent the whole reduction to inventory and none to cost of sales.
 * The quantity on hand must be read once per (item, warehouse) and shared across that item's lines.
 */
const COMP = '11111111-1111-4111-8111-111111111111';
const INV = '22222222-2222-4222-8222-222222222222';
const ITEM = '33333333-3333-4333-8333-333333333333';
const WH = '44444444-4444-4444-8444-444444444444';
const GRN = '55555555-5555-4555-8555-555555555555';
const GRN_LINE_1 = '66666666-6666-4666-8666-666666666666';
const GRN_LINE_2 = '77777777-7777-4777-8777-777777777777';

function invoiceLine(lineId: string, grnLineId: string) {
  return { lineId, qty: '8', unitCost: '10', itemId: ITEM, grnLineId, grnId: GRN, warehouseId: WH };
}

function makeService(opts: { method: string; onHand: string; layers?: any[] }) {
  const valuationRepo: any = {
    getItemAssignment: vi.fn(async () => ({ profileId: 'p1', costingMethod: opts.method })),
    getValuationBalance: vi.fn(async () => ({ quantity: opts.onHand, totalCost: '0' })),
    findLayersByOriginLineForUpdate: vi.fn(async () => opts.layers ?? []),
  };
  const service = new InventoryValuationService(
    valuationRepo,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any
  );
  return { service, valuationRepo };
}

function txWithRows(rows: any[]) {
  return {
    query: vi.fn(async (sql: string) => (/FROM purch_supplier_invoice_lines/i.test(sql) ? { rows } : { rows: [] })),
  } as any;
}

describe('prefetchCreditNoteSplitLines aggregates by item and warehouse', () => {
  it('shares the on-hand quantity across two lines of the same item instead of giving each the whole balance', async () => {
    const { service } = makeService({ method: 'PERPETUAL_MOVING_AVERAGE', onHand: '10.0000' });
    const lines = await service.prefetchCreditNoteSplitLines(
      COMP,
      INV,
      txWithRows([invoiceLine('L1', GRN_LINE_1), invoiceLine('L2', GRN_LINE_2)])
    );
    // remainingQtyUnits are QTY_SCALE (4 dp) minor units
    const totalRemaining = lines.reduce((sum, l) => sum + Number(l.remainingQtyUnits) / 10000, 0);
    expect(totalRemaining).toBe(10);
    expect(lines.map((l) => Number(l.remainingQtyUnits) / 10000)).toEqual([5, 5]);
  });

  it('reads the warehouse balance once per item and warehouse', async () => {
    const { service, valuationRepo } = makeService({ method: 'PERPETUAL_MOVING_AVERAGE', onHand: '10.0000' });
    await service.prefetchCreditNoteSplitLines(
      COMP,
      INV,
      txWithRows([invoiceLine('L1', GRN_LINE_1), invoiceLine('L2', GRN_LINE_2)])
    );
    expect(valuationRepo.getValuationBalance).toHaveBeenCalledTimes(1);
  });

  it('keeps every invoiced unit on hand when the balance covers the whole invoice', async () => {
    const { service } = makeService({ method: 'PERPETUAL_MOVING_AVERAGE', onHand: '20.0000' });
    const lines = await service.prefetchCreditNoteSplitLines(
      COMP,
      INV,
      txWithRows([invoiceLine('L1', GRN_LINE_1), invoiceLine('L2', GRN_LINE_2)])
    );
    expect(lines.map((l) => Number(l.remainingQtyUnits) / 10000)).toEqual([8, 8]);
  });

  it('shares the layers of one receipt line across invoice lines that point at it (FIFO)', async () => {
    const layers = [{ isExhausted: false, remainingQty: '10.0000' }];
    const { service } = makeService({ method: 'FIFO', onHand: '10.0000', layers });
    const lines = await service.prefetchCreditNoteSplitLines(
      COMP,
      INV,
      txWithRows([invoiceLine('L1', GRN_LINE_1), invoiceLine('L2', GRN_LINE_1)])
    );
    // remainingQtyUnits are QTY_SCALE (4 dp) minor units
    const totalRemaining = lines.reduce((sum, l) => sum + Number(l.remainingQtyUnits) / 10000, 0);
    expect(totalRemaining).toBe(10);
  });
});

describe('allocateCreditNotePriceReduction splits by the goods actually on hand', () => {
  it('sends 10 of 16 units to inventory and the rest to cost of sales', async () => {
    // 100.00 note, 16 units invoiced, 10 on hand: 100 x 10/16 = 62.50 to inventory, 37.50 to COGS.
    const { service } = makeService({ method: 'PERPETUAL_MOVING_AVERAGE', onHand: '10.0000' });
    const split = await service.allocateCreditNotePriceReduction(
      COMP,
      INV,
      10000n,
      txWithRows([invoiceLine('L1', GRN_LINE_1), invoiceLine('L2', GRN_LINE_2)])
    );
    expect(split.inventoryAmount).toBe('62.50');
    expect(split.cogsAmount).toBe('37.50');
  });
});
