/** Document number for display. A document without a number yet is a draft; the internal id is never shown to users. */
export function docNo(no: string | null | undefined, draftLabel = 'مسودة'): string {
  const v = typeof no === 'string' ? no.trim() : '';
  return v || draftLabel;
}

const SOURCE_LABELS_AR: Record<string, string> = {
  GRN: 'استلام',
  SUPPLIER_INVOICE_PPV: 'فرق سعر فاتورة مورد',
  PURCHASE_RETURN: 'مرتجع مشتريات',
  SALES_DELIVERY: 'تسليم مبيعات',
  SALES_RETURN: 'مرتجع مبيعات',
  WAREHOUSE_TRANSFER: 'تحويل مخزني',
  OPENING_VALUATION: 'تقييم افتتاحي',
  MANUAL_RECEIPT: 'استلام يدوي',
};

/** Arabic text for a source document: its kind and, when it has one, its number. Never an id. */
export function sourceLabelAr(type: string | null | undefined, no?: string | null): string {
  const kind = (type && SOURCE_LABELS_AR[type]) || 'مستند آخر';
  const n = typeof no === 'string' ? no.trim() : '';
  return n ? `${kind} ${n}` : kind;
}
