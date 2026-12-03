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
  /** Net (pre-tax) total of the original document, when the document carries a tax detail. */
  netTotal?: number;
  /** Tax total of the original document; null when the document stores no tax detail at all. */
  taxTotal?: number | null;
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
  // The note's tax is not a free figure: it has to follow the tax the original document actually
  // carried, otherwise the adjustment moves VAT that was never invoiced (or omits VAT that was).
  if (invoice.taxTotal !== null && invoice.taxTotal !== undefined) {
    const invoiceNet = Number(invoice.netTotal ?? 0);
    const invoiceTax = Number(invoice.taxTotal ?? 0);
    if (invoiceTax <= 0 || invoiceNet <= 0) {
      if (round2(input.taxAmount) !== 0) {
        return fail(
          'TAX_NOT_ON_ORIGINAL',
          `الفاتورة الأصلية بدون ضريبة، فلا يمكن أن يحمل الإشعار ضريبة (${round2(input.taxAmount).toFixed(2)}). اجعل ضريبة الإشعار صفرًا`
        );
      }
    } else {
      const rate = invoiceTax / invoiceNet;
      const expected = round2(input.netAmount * rate);
      if (Math.abs(round2(input.taxAmount) - expected) > 0.02) {
        return fail(
          'TAX_MISMATCH',
          `ضريبة الإشعار (${round2(input.taxAmount).toFixed(2)}) لا تطابق نسبة ضريبة الفاتورة الأصلية `
            + `(${round2(invoiceTax).toFixed(2)} على ${round2(invoiceNet).toFixed(2)}): `
            + `المتوقع ${expected.toFixed(2)}. صحّح قيمة الضريبة قبل الحفظ`
        );
      }
    }
  }
  const used = input.direction === 'decrease' ? invoice.alreadyAdjustedDown : invoice.alreadyAdjustedUp;
  if (round2(used + total) > round2(invoice.total)) {
    return fail('EXCEEDS_INVOICE', 'قيمة الإشعار تتجاوز المتبقي القابل للتعديل في الفاتورة الأصلية');
  }
  return { ok: true };
}
