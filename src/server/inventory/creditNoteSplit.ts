import { allocateProportionalUnits } from '../lib/numeric.js';

/**
 * Splits a supplier credit note that is a PRICE REDUCTION across the invoice lines it adjusts, and inside each
 * line between the quantity still on hand (inventory) and the quantity already consumed (cost of sales).
 *
 * This is the same idea the purchase-invoice posting already applies to a purchase price variance
 * (applyPurchasePriceVariance): the part of the reduction that belongs to goods still in stock must reduce
 * inventory, and the part that belongs to goods already sold must reduce cost of sales. Booking the whole
 * reduction to one account (what a single caller-supplied counter account does) overstates inventory.
 *
 * All amounts are MONEY_SCALE minor units and all quantities are QTY_SCALE minor units; the arithmetic is
 * integer-only so the two buckets always add back to the note amount exactly.
 */
export interface CreditNoteSplitLine {
  lineId: string;
  /** Value of the invoice line, used as the weight for spreading the note across lines. */
  lineAmountUnits: bigint;
  /** Invoiced quantity of the line. */
  invoicedQtyUnits: bigint;
  /** Part of that invoiced quantity still on hand (never more than the invoiced quantity). */
  remainingQtyUnits: bigint;
}

export interface CreditNoteSplitLineResult {
  lineId: string;
  amountUnits: bigint;
  inventoryUnits: bigint;
  cogsUnits: bigint;
}

export interface CreditNoteSplitResult {
  inventoryUnits: bigint;
  cogsUnits: bigint;
  perLine: CreditNoteSplitLineResult[];
}

export function splitCreditNoteAmount(noteAmountUnits: bigint, lines: CreditNoteSplitLine[]): CreditNoteSplitResult {
  if (noteAmountUnits <= 0n) {
    throw new Error('مبلغ الإشعار يجب أن يكون أكبر من الصفر');
  }
  if (lines.length === 0) {
    throw new Error('الإشعار يحتاج سطر فاتورة واحدًا على الأقل ليُوزّع عليه');
  }

  const lineShares = allocateProportionalUnits(
    noteAmountUnits,
    lines.map((l) => l.lineAmountUnits)
  );

  const perLine: CreditNoteSplitLineResult[] = lines.map((line, index) => {
    const amountUnits = lineShares[index];
    const invoiced = line.invoicedQtyUnits > 0n ? line.invoicedQtyUnits : 0n;
    let remaining = line.remainingQtyUnits > 0n ? line.remainingQtyUnits : 0n;
    if (remaining > invoiced) remaining = invoiced;

    let inventoryUnits = 0n;
    let cogsUnits = 0n;
    if (invoiced <= 0n || remaining >= invoiced) {
      // Nothing was consumed from this line (or the line carries no quantity at all): the whole share stays
      // in inventory.
      inventoryUnits = amountUnits;
    } else if (remaining === 0n) {
      // The whole invoiced quantity is already consumed: the whole share goes to cost of sales.
      cogsUnits = amountUnits;
    } else {
      const [inv, cogs] = allocateProportionalUnits(amountUnits, [remaining, invoiced - remaining]);
      inventoryUnits = inv;
      cogsUnits = cogs;
    }

    return { lineId: line.lineId, amountUnits, inventoryUnits, cogsUnits };
  });

  const inventoryUnits = perLine.reduce((s, l) => s + l.inventoryUnits, 0n);
  const cogsUnits = perLine.reduce((s, l) => s + l.cogsUnits, 0n);

  return { inventoryUnits, cogsUnits, perLine };
}
