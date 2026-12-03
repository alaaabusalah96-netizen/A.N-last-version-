import { describe, it, expect } from 'vitest';
import { publishBlockReason, CHANGE_SUMMARY_REQUIRED } from '../glMappingPublishGuard.js';

// قاعدة 2026-12-03: كل حالة تعطيل لزر النشر لازم يكون ليها نص عربي مختلف،
// وملخص التغيير الفاضي مش سبب لتعطيل الزر.
describe('glMapping publish button — سبب التعطيل مكتوب دايماً', () => {
  it('no block when everything is fine (button stays enabled)', () => {
    expect(publishBlockReason({ canWrite: true, publishing: false, savingDraft: false })).toBeNull();
  });

  it('empty change summary is NOT a block reason — the button stays enabled and the click explains', () => {
    expect(publishBlockReason({ canWrite: true, publishing: false, savingDraft: false })).toBeNull();
    expect(CHANGE_SUMMARY_REQUIRED).toBe('اكتب ملخص التغيير قبل النشر');
    expect(/[\u0600-\u06FF]/.test(CHANGE_SUMMARY_REQUIRED)).toBe(true);
  });

  it('no write permission → distinct Arabic reason', () => {
    const r = publishBlockReason({ canWrite: false, publishing: false, savingDraft: false });
    expect(r).toBeTruthy();
    expect(/company\.settings\.write/.test(r!)).toBe(true);
    expect(/[\u0600-\u06FF]/.test(r!)).toBe(true);
  });

  it('while publishing → distinct Arabic reason', () => {
    const r = publishBlockReason({ canWrite: true, publishing: true, savingDraft: false });
    expect(r).toContain('جاري النشر');
  });

  it('while saving the draft → distinct Arabic reason', () => {
    const r = publishBlockReason({ canWrite: true, publishing: false, savingDraft: true });
    expect(r).toContain('حفظ المسودة');
  });

  it('the three reasons are all different strings', () => {
    const a = publishBlockReason({ canWrite: false, publishing: false, savingDraft: false });
    const b = publishBlockReason({ canWrite: true, publishing: true, savingDraft: false });
    const c = publishBlockReason({ canWrite: true, publishing: false, savingDraft: true });
    expect(new Set([a, b, c]).size).toBe(3);
  });
});
