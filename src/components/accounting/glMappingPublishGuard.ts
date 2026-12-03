/**
 * سبب تعطيل زر «نشر» في شاشة الربط المحاسبي — وكل سبب ليه نص عربي مختلف.
 *
 * قاعدة ثابتة (2026-12-03): ممنوع زر معطّل من غير سبب مكتوب جنبه.
 * وملخص التغيير مش سبب لتعطيل الزر: الزر شغّال، والضغط بيطلّع الرسالة.
 */
export const CHANGE_SUMMARY_REQUIRED = 'اكتب ملخص التغيير قبل النشر';

export interface PublishBlockInput {
  canWrite: boolean;
  publishing: boolean;
  savingDraft: boolean;
}

export function publishBlockReason(input: PublishBlockInput): string | null {
  if (!input.canWrite) {
    return 'مفيش صلاحية تعديل إعدادات الشركة (company.settings.write) — النشر محتاج صلاحية كتابة';
  }
  if (input.publishing) {
    return 'جاري النشر... استنى لحد ما يخلص';
  }
  if (input.savingDraft) {
    return 'جاري حفظ المسودة... استنى لحظة قبل النشر';
  }
  return null;
}
