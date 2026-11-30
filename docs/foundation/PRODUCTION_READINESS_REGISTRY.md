# سجل الجاهزية للإنتاج (Production Readiness Registry)

مصدر الحقيقة الوحيد لحالة كل محور. الكود والاختبارات هما الحكم، وأي تقرير خارجي رأي وليس بيانات.
آخر مراجعة: 2026-11-30، على commit 9f22c5a (CI #349 أخضر). حالة CI الفعلية تؤخذ من GitHub Actions وليس من أي وثيقة.

## مفتاح الحالة
- DONE: موجود في الكود ومغطى باختبار وتم تجربته حياً بواجهة المستخدم من قبل شخصية (persona). حالياً: الخزينة والعهد فقط.
- CODE: موجود في الكود ومغطى باختبار، لم يُجرَّب حياً بعد.
- PARTIAL: بعض المطلوب فقط.
- MISSING: غير موجود.
- UNVERIFIED: لم يتحقق منه بعد.

## المحاور
| المحور | الحالة | الدليل (ملف / اختبار) | الفجوة |
| :--- | :--- | :--- | :--- |
| قيود اليومية والعكس | CODE | accounting/journalService.ts (reverse)، verifyP05AccountingCore | لا يوجد |
| الفترات والإقفال الشهري والسنوي | CODE | periodService.ts، yearCloseService.ts، verifyYearClose1 | الإقفال السنوي بحساب 4200 لم يُجرَّب حياً |
| العملات المتعددة | PARTIAL | currencyCode في الأنواع | لا أسعار صرف ولا إعادة تقييم |
| المبيعات (تسليم، فاتورة، مرتجع، تحصيل) | CODE | sales/*، verifySalesCycle1، salesCycle.test | لا عرض سعر ولا أمر بيع ولا خصم بند ولا كشف حساب عميل |
| أعمار الديون AR | CODE | arAgingService.ts | إعادة الجلب بعد التحصيل لم تُجرَّب حياً |
| المشتريات (استلام جزئي، مرتجع، دفع) | CODE | purchasing/*، verifyPurchPriceExceptionDbGuards1 | تجربة حية جزئية |
| المخزون (متوسط، FIFO، جرد، NRV) | CODE | inventory/stockService.ts، nrvService.ts، e2e/nrv.spec | لا serial، الدفعات (batch) غير مؤكدة |
| البنوك (حسابات، كشف، مطابقة) | CODE | banking/*، migration 046، financeExt.test | لا تحويلات ولا شيكات، استيراد CSV غير متحقق منه |
| الضرائب | PARTIAL | taxRate/taxAmount على بند الفاتورة | لا محرك ضرائب قابل للتهيئة، لا فاتورة إلكترونية |
| الموافقات | CODE | approvals/approvalService.ts، verifyApprovalEngine1 | مستخدمة في الحوافظ فقط |
| الخزينة والعهد | DONE | cash/*، verifyCustodyVouchers1، تجربة حية على LAB-PK2 | تسوية نهائية بعد حوافظ لم تُجرَّب حياً |
| الأصول الثابتة | CODE | assets/depreciation.ts، e2e/assets.spec | غير مجرب حياً في هذه المراجعة |
| الأسطول | CODE | fleet/* (6 خدمات)، verifyFleetCustody1 | غير مجرب حياً في هذه المراجعة |
| التقارير (ميزانية، دخل، ميزان، أستاذ) | CODE | accounting/reportsService.ts | لا قائمة تدفقات نقدية |
| الوحدات التنظيمية وصلاحيات النطاق | CODE | org/*، verifyP1cOrgUnits1 | صلاحية على مستوى المخزن/المستند غير متحقق منها |
| الأمان (CSRF، rate limit، SCRAM، RLS) | CODE | security/*، verifyP0SecurityFix1b | لا فحص أمني خارجي |
| سجل التدقيق | CODE | audit/auditService.ts | لا |
| النسخ الاحتياطي والاستعادة | PARTIAL | verifyBackupRestore1، docs/ops/BACKUP.md | الاختبار يُنفَّذ في CI فقط (يحتاج pg client 16) |
| المراقبة | PARTIAL | ops/opsAlerts.ts، /api/health | لا metrics ولا تنبيه خارجي |
| اختبار الحمل | MISSING | docs/ops/PERF-BASELINE.md وثيقة فقط | لا سكربت حمل |
| النشر | PARTIAL | render.yaml (trial مجاني، autoDeploy=false) | لا بيئة إنتاج |
| معالج الإعداد الأول | MISSING | لا يوجد | لا |
| استيراد البيانات الجماعي | MISSING | لا يوجد | لا |
| الموارد البشرية والرواتب | MISSING | لا يوجد | خارج النطاق الحالي |

## ملاحظات منهجية
- 139 من 221 سكربت تحقق تقرأ ملفات المصدر (فحص static)، فلا تُحسب دليل تشغيل حي.
- سكربتات verifyBackupRestore1 وverifyCashCustodyUi1 وverifySidebarLayout1 تتخطى محلياً (BLOCKED) وتعمل في CI.
- كل بند ينتقل إلى DONE فقط بعد تجربة شخصية (persona) عبر الواجهة.
