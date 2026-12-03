export interface GrnCostLine {
  qty?: string | number;
  unitCost?: string | number | null;
}

/**
 * A goods receipt that is not tied to a purchase order has no price to inherit, so the user must type
 * the unit cost on every line: posting refuses a zero cost (the inventory value would be wrong).
 * When the receipt comes from a PO the cost is read from the PO line and is not asked for again.
 */
export function grnLineCostProblem(lines: GrnCostLine[], hasPo: boolean): string | null {
  if (hasPo) return null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]?.unitCost;
    const value = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(value) || value <= 0) {
      return `البند رقم ${i + 1}: تكلفة الوحدة مطلوبة عند الاستلام بدون أمر شراء ويجب أن تكون أكبر من صفر.`;
    }
  }
  return null;
}
