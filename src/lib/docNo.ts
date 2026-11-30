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

const STATUS_CLS = {
  posted: 'bg-emerald-950/60 border border-emerald-800/80 text-emerald-300',
  draft: 'bg-amber-950/60 border border-amber-800/80 text-amber-300',
  cancelled: 'bg-rose-950/60 border border-rose-800/80 text-rose-300',
};

/** Arabic label and badge classes for a sales document status. A cancelled document is never shown as a draft. */
export function docStatusView(status: string | null | undefined, postedLabel = 'مرحّل'): { label: string; cls: string } {
  if (status === 'posted') return { label: postedLabel, cls: STATUS_CLS.posted };
  if (status === 'cancelled') return { label: 'ملغاة', cls: STATUS_CLS.cancelled };
  return { label: 'مسودة', cls: STATUS_CLS.draft };
}
