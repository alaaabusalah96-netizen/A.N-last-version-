import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * بند 5د: حقول المال والكمية في فواتير المبيعات والمشتريات لازم تعدّي على parseNumericInput،
 * مش على parseFloat(value) || 0 — التاني بيحوّل رقم عربي-هندي (المتصفح بيرميه فالقيمة تبقى "")
 * لصفر صامت، والصفر في السعر/التكلفة بيتقبل على الخادم وبيترحّل للدفاتر.
 */
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

describe('5د — wiring حقول المال والكمية على parseNumericInput', () => {
  it('SalesWorkspace بيستخدم parseNumericInput في بنود الفاتورة والتسليم', () => {
    const src = read('../SalesWorkspace.tsx');
    expect(src.includes("from '../../lib/numberInput.js'")).toBe(true);
    expect(src.includes('parseNumericInput(e.target.value)')).toBe(true);
    // كل معالجات الصفر الصامت في الكمية/السعر/الخصم/الضريبة اتشالت
    expect(src.includes('updated[idx].qty = parseFloat(e.target.value) || 0')).toBe(false);
    expect(src.includes('updated[idx].unitPrice = parseFloat(e.target.value) || 0')).toBe(false);
    expect(src.includes('updated[idx].discountRate = parseFloat(e.target.value) || 0')).toBe(false);
    expect(src.includes('updated[idx].taxRate = parseFloat(e.target.value) || 0')).toBe(false);
    // الحقول بقت نصية بلوحة مفاتيح عشرية، مش type=number اللي بيرمي العربي-هندي
    expect((src.match(/inputMode="decimal"/g) || []).length).toBeGreaterThanOrEqual(5);
  });

  it('PurchasingWorkspace بيستخدم parseNumericInput في كمية/تكلفة بنود الاستلام والمرتجع', () => {
    const src = read('../../purchasing/PurchasingWorkspace.tsx');
    expect(src.includes("from '../../lib/numberInput.js'")).toBe(true);
    expect(src.includes('parseNumericInput(e.target.value)')).toBe(true);
    expect(src.includes('const val = parseFloat(e.target.value) || 0')).toBe(false);
    expect((src.match(/inputMode="decimal"/g) || []).length).toBeGreaterThanOrEqual(3);
  });
});
