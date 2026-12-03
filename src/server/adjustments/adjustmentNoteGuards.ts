/**
 * Pure guards for invoice adjustment notes.
 * Egyptian e-invoice naming is the reverse of the English one: an INCREASE note is "إشعار إضافة",
 * a DECREASE note is "إشعار خصم". The system stores the direction and the party, never an English Debit/Credit name.
 * Sources: ETA e-invoice guide 2023 p30 and p33, decree 286/2021 art 43, decree 66/2017.
 */
export type AdjustmentDirection = 'increase' | 'decrease';
export type AdjustmentPartyType = 'customer' | 'supplier';

export interface AdjustmentNoteInput {
  direction: AdjustmentDirection;
  partyType: AdjustmentPartyType;
  partyId: string;
  originalInvoiceId: string;
  netAmount: number;
  taxAmount: number;
  reason: string;
  noteDate: string;
}

export interface OriginalInvoiceInfo {
  id: string;
  partyId: string;
  partyType: AdjustmentPartyType;
  status: string;
  total: number;
  alreadyAdjustedDown: number;
  alreadyAdjustedUp: number;
}

export type GuardResult = { ok: true } | { ok: false; code: string; message: string };

export function adjustmentNoteLabelAr(direction: AdjustmentDirection): string {
  return direction === 'increase' ? 'إشعار إضافة' : 'إشعار خصم';
}

const fail = (code: string, message: string): GuardResult => ({ ok: false, code, message });
const round2 = (n: number) => Math.round(n * 100) / 100;

export function validateAdjustmentNote(input: AdjustmentNoteInput, invoice: OriginalInvoiceInfo | null): GuardResult {
  if (!input.originalInvoiceId || !invoice || invoice.id !== input.originalInvoiceId) {
    return fail('NO_ORIGINAL_INVOICE', 'لا يمكن إصدار إشعار بدون فاتورة أصلية صحيحة');
  }
  if (invoice.status === 'cancelled') {
    return fail('INVOICE_CANCELLED', 'لا يمكن إصدار إشعار على فاتورة ملغاة');
  }
  if (invoice.partyId !== input.partyId || invoice.partyType !== input.partyType) {
    return fail('PARTY_MISMATCH', 'طرف الإشعار يجب أن يطابق طرف الفاتورة الأصلية');
  }
  if (!input.reason || input.reason.trim().length === 0) {
    return fail('REASON_REQUIRED', 'سبب الإشعار مطلوب');
  }
  const total = round2(input.netAmount + input.taxAmount);
  if (!(input.netAmount >= 0) || !(input.taxAmount >= 0) || !(total > 0)) {
    return fail('AMOUNT_INVALID', 'قيمة الإشعار يجب أن تكون أكبر من صفر');
  }
  const used = input.direction === 'decrease' ? invoice.alreadyAdjustedDown : invoice.alreadyAdjustedUp;
  if (round2(used + total) > round2(invoice.total)) {
    return fail('EXCEEDS_INVOICE', 'قيمة الإشعار تتجاوز المتبقي القابل للتعديل في الفاتورة الأصلية');
  }
  return { ok: true };
}
