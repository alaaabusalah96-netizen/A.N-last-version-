import { describe, it, expect, vi } from 'vitest';
import { InventoryValuationService } from '../inventoryValuationService.js';

const COMPANY = '11111111-1111-4111-8111-111111111111';
const INVOICE = '77777777-7777-4777-8777-777777777771';
const LINE = '77777777-7777-4777-8777-777777777772';
const ITEM = '66666666-6666-4666-8666-666666666666';
const WAREHOUSE = '33333333-3333-4333-8333-333333333333';
const GRN = '44444444-4444-4444-8444-444444444444';
const GRN_LINE = '44444444-4444-4444-8444-444444444445';

function buildService(opts: { method: 'FIFO' | 'PERPETUAL_MOVING_AVERAGE'; layerRemaining: string[]; onHand?: string }) {
  const repo: any = {
    getItemAssignment: vi.fn().mockResolvedValue({ itemId: ITEM, profileId: 'p1', costingMethod: opts.method }),
    findLayersByOriginLineForUpdate: vi.fn().mockResolvedValue(
      opts.layerRemaining.map((q, i) => ({
        id: `layer-${i}`,
        warehouseId: WAREHOUSE,
        itemId: ITEM,
        remainingQty: q,
        totalCost: '0.0000',
        isExhausted: q === '0.0000',
      }))
    ),
    getValuationBalance: vi.fn().mockResolvedValue(opts.onHand ? { quantity: opts.onHand, totalCost: '0.0000' } : null),
  };
  const svc = new InventoryValuationService(repo, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  const tx: any = {
    query: vi.fn().mockResolvedValue({
      rows: [
        { lineId: LINE, qty: '10.0000', unitCost: '100.0000', itemId: ITEM, grnLineId: GRN_LINE, grnId: GRN, warehouseId: WAREHOUSE },
      ],
    }),
  };
  return { svc, repo, tx };
}

describe('credit note price reduction: reading how much of the invoiced quantity is still on hand', () => {
  it('reads the remaining quantity from the receipt cost layers for a FIFO item', async () => {
    const { svc, tx } = buildService({ method: 'FIFO', layerRemaining: ['4.0000'] });
    const split = await svc.allocateCreditNotePriceReduction(COMPANY, INVOICE, 20000n, tx);
    // note 200.00 on a 1,000.00 line with 4 of 10 units left: 80.00 inventory, 120.00 COGS
    expect(split.inventoryAmount).toBe('80.00');
    expect(split.cogsAmount).toBe('120.00');
  });

  it('adds up several receipt layers of the same line', async () => {
    const { svc, tx } = buildService({ method: 'FIFO', layerRemaining: ['3.0000', '1.0000'] });
    const split = await svc.allocateCreditNotePriceReduction(COMPANY, INVOICE, 20000n, tx);
    expect(split.inventoryAmount).toBe('80.00');
    expect(split.cogsAmount).toBe('120.00');
  });

  it('uses the warehouse on-hand quantity for a pooled costing method', async () => {
    const { svc, repo, tx } = buildService({ method: 'PERPETUAL_MOVING_AVERAGE', layerRemaining: [], onHand: '4.0000' });
    const split = await svc.allocateCreditNotePriceReduction(COMPANY, INVOICE, 20000n, tx);
    expect(split.inventoryAmount).toBe('80.00');
    expect(split.cogsAmount).toBe('120.00');
    expect(repo.findLayersByOriginLineForUpdate).not.toHaveBeenCalled();
  });

  it('never claims more remaining quantity than was invoiced on the line', async () => {
    const { svc, tx } = buildService({ method: 'PERPETUAL_MOVING_AVERAGE', layerRemaining: [], onHand: '25.0000' });
    const split = await svc.allocateCreditNotePriceReduction(COMPANY, INVOICE, 20000n, tx);
    expect(split.inventoryAmount).toBe('200.00');
    expect(split.cogsAmount).toBe('0.00');
  });

  it('sends everything to COGS when nothing is left on hand', async () => {
    const { svc, tx } = buildService({ method: 'PERPETUAL_MOVING_AVERAGE', layerRemaining: [], onHand: '0.0000' });
    const split = await svc.allocateCreditNotePriceReduction(COMPANY, INVOICE, 20000n, tx);
    expect(split.inventoryAmount).toBe('0.00');
    expect(split.cogsAmount).toBe('200.00');
  });

  it('refuses an invoice with no lines instead of guessing a split', async () => {
    const { svc, tx } = buildService({ method: 'FIFO', layerRemaining: [] });
    tx.query = vi.fn().mockResolvedValue({ rows: [] });
    await expect(svc.allocateCreditNotePriceReduction(COMPANY, INVOICE, 20000n, tx)).rejects.toThrow();
  });
});
