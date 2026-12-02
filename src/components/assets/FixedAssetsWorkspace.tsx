import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/apiClient.js';
import { AccountOption, usableAccounts } from '../../lib/accountRules.js';

interface Company { id: string; code: string; nameAr: string }
interface AssetClass { id: string; code: string; nameAr: string; assetAccountId: string; accumDeprAccountId: string; deprExpenseAccountId: string; isActive: boolean }
interface Asset { id: string; assetNo: string; nameAr: string; classCode: string; inServiceDate: string; cost: number; salvageValue: number; usefulLifeMonths: number; method: string; decliningRate: number | null; rateBasis: string; startConvention: string; status: string; accumulated: number; parentAssetId?: string | null; impaired?: number }
interface Review { id: string; effectiveMonth: string; reason: string; openingAccumulated: number; remainingLifeMonths: number; salvageValue: number; method: string; decliningRate: number | null; rateBasis: string; prevRemainingLifeMonths: number | null; prevSalvageValue: number | null; prevMethod: string | null }
interface Disposal { id: string; assetNo: string; assetNameAr: string; disposalDate: string; disposalType: string; proceeds: number; carryingAmount: number; gainLoss: number }
interface HSnap { life: number; salvage: number; method: string; rate: number | null; basis: string | null }
interface HRev { id: string; effectiveMonth: string; reason: string; createdAt: string; createdByName: string | null; source: string; old: HSnap; new: HSnap; changes: string[] }
interface History { original: HSnap; revisions: HRev[] }
interface PartRep { id: string; assetNo: string; assetNameAr: string; newPartAssetNo: string; replacementDate: string; costRemoved: number; accumulatedRemoved: number; carryingRemoved: number; proceeds: number; gainLoss: number; replacementCost: number; allocation: string }
interface Component { id: string; parentAssetNo: string; componentAssetNo: string; componentNameAr: string; carvedCost: number; parentCostBefore: number; reclassJournalId: string | null }
interface Impairment { id: string; assetNo: string; assetNameAr: string; testDate: string; carryingBefore: number; recoverableAmount: number; loss: number; basis: string }
interface Run { id: string; periodEnd: string; journalEntryId: string; totalAmount: number }
interface PreviewLine { assetId: string; assetNo: string; amount: number; accumulatedAfter: number }

const METHOD_AR: Record<string, string> = { straight_line: 'القسط الثابت', declining_balance: 'القسط المتناقص' };
const BASIS_AR: Record<string, string> = { annual_effective: 'سنوي فعلي', nominal_monthly: 'شهري (المعدل ÷ 12)' };
const DISP_AR: Record<string, string> = { sale: 'بيع', scrap: 'إتلاف', donation: 'إهداء' };
const CONV_AR: Record<string, string> = { in_service_month: 'من شهر بدء الاستخدام', following_month: 'من الشهر التالي', daily_prorata: 'بالأيام في الشهر الأول' };
const snapText = (v: HSnap) => `${v.life} شهر، خردة ${v.salvage.toFixed(2)}، ${METHOD_AR[v.method] || 'غير محددة'}${v.rate != null ? `، معدل ${v.rate} (${BASIS_AR[v.basis || ''] || '-'})` : ''}`;
const inp = 'bg-slate-950 border border-slate-700 rounded px-2 py-1 text-slate-200';

async function call(path: string, init?: RequestInit) {
  const res = await apiFetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || data?.message || 'تعذر تنفيذ الطلب');
  return data;
}

/** الأصول الثابتة والإهلاك (IAS 16 / EAS 10). كل القيم (العمر، الخردة، الطريقة، الاصطلاح) يدخلها المستخدم، ولا توجد قيم افتراضية. */
export function FixedAssetsWorkspace({ permissions }: { userRole?: string; permissions: string[] }) {
  const canWrite = permissions.includes('assets:write');
  const canDepr = permissions.includes('assets:depreciate');
  const [companies, setCompanies] = useState<Company[]>([]);
  const [companyId, setCompanyId] = useState('');
  const [classes, setClasses] = useState<AssetClass[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [cf, setCf] = useState({ code: '', nameAr: '', assetAccountId: '', accumDeprAccountId: '', deprExpenseAccountId: '' });
  const [af, setAf] = useState({ assetNo: '', nameAr: '', classId: '', acquisitionDate: '', inServiceDate: '', cost: '', salvageValue: '0', usefulLifeMonths: '', method: '', decliningRate: '', rateBasis: '', startConvention: '' });
  const [rf, setRf] = useState({ assetId: '', effectiveMonth: '', reason: '', remainingLifeMonths: '', salvageValue: '0', method: '', decliningRate: '', rateBasis: '' });
  const [df, setDf] = useState({ assetId: '', disposalDate: '', disposalType: '', proceeds: '0', proceedsAccountId: '', gainLossAccountId: '', note: '' });
  const [disposals, setDisposals] = useState<Disposal[]>([]);
  const kf0 = { parentId: '', assetNo: '', nameAr: '', cost: '', classId: '', usefulLifeMonths: '', salvageValue: '0', method: '', decliningRate: '', rateBasis: '', startConvention: '', note: '' };
  const [kf, setKf] = useState(kf0);
  const mf0 = { assetId: '', testDate: '', recoverableAmount: '', basis: '', lossAccountId: '', gainAccountId: '', effectiveMonth: '', remainingLifeMonths: '', salvageValue: '0', method: '', decliningRate: '', rateBasis: '' };
  const [mf, setMf] = useState(mf0);
  const pf0 = { assetId: '', replacementDate: '', removedCost: '', costBasis: '', accumulatedRemoved: '', proceeds: '0', proceedsAccountId: '', gainLossAccountId: '', newAssetNo: '', newNameAr: '', newCost: '', newClassId: '', newLife: '', newSalvage: '0', newMethod: '', newDecliningRate: '', newRateBasis: '', newConvention: '', note: '' };
  const [pf, setPf] = useState(pf0);
  const [partReps, setPartReps] = useState<PartRep[]>([]);
  const [impairments, setImpairments] = useState<Impairment[]>([]);
  const [reversals, setReversals] = useState<Array<{ id: string; assetNo: string; assetNameAr: string; testDate: string; carryingBefore: number; recoverableAmount: number; capCarrying: number; amount: number; basis: string }>>([]);
  const [components, setComponents] = useState<Component[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [history, setHistory] = useState<History | null>(null);
  const [periodEnd, setPeriodEnd] = useState('');
  const [preview, setPreview] = useState<{ total: number; alreadyPosted: boolean; lines: PreviewLine[] } | null>(null);

  useEffect(() => {
    void (async () => {
      try { const d = await call('/api/companies'); const l: Company[] = d.companies || []; setCompanies(l); if (l[0]) setCompanyId(l[0].id); } catch { /* shown by empty state */ }
    })();
  }, []);

  const load = useCallback(async () => {
    if (!companyId) return;
    const q = `companyId=${encodeURIComponent(companyId)}`;
    setErr('');
    try {
      const [c, a, r, ac, dp, cp, ip, pr, rv] = await Promise.all([call(`/api/fixed-assets/classes?${q}`), call(`/api/fixed-assets?${q}`), call(`/api/fixed-assets/runs?${q}`),
        call(`/api/accounting/accounts?${q}`).catch(() => ({ accounts: [] })), call(`/api/fixed-assets/disposals?${q}`).catch(() => ({ disposals: [] })), call(`/api/fixed-assets/components?${q}`).catch(() => ({ components: [] })), call(`/api/fixed-assets/impairments?${q}`).catch(() => ({ impairments: [] })), call(`/api/fixed-assets/part-replacements?${q}`).catch(() => ({ replacements: [] })), call(`/api/fixed-assets/impairment-reversals?${q}`).catch(() => ({ reversals: [] }))]);
      setDisposals(dp.disposals || []); setComponents(cp.components || []); setImpairments(ip.impairments || []); setPartReps(pr.replacements || []); setReversals(rv.reversals || []);
      setClasses(c.classes || []); setAssets(a.assets || []); setRuns(r.runs || []); setAccounts(ac.accounts || []);
    } catch (e) { setErr(e instanceof Error ? e.message : 'تعذر التحميل'); }
  }, [companyId]);
  useEffect(() => { setPreview(null); void load(); }, [load]);

  const guard = async (fn: () => Promise<void>) => { setBusy(true); setErr(''); setMsg(''); try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : 'تعذر التنفيذ'); } setBusy(false); };
  const optAcc = (types: string[]) => usableAccounts(accounts, { field: 'x', labelAr: 'x', allowedTypes: types, requirePostable: true } as any);

  const saveClass = () => guard(async () => {
    await call('/api/fixed-assets/classes', { method: 'POST', body: JSON.stringify({ companyId, ...cf }) });
    setMsg('تم إنشاء فئة الأصول'); setCf({ code: '', nameAr: '', assetAccountId: '', accumDeprAccountId: '', deprExpenseAccountId: '' }); await load();
  });
  const saveAsset = () => guard(async () => {
    const body: any = { companyId, assetNo: af.assetNo, nameAr: af.nameAr, classId: af.classId, acquisitionDate: af.acquisitionDate, inServiceDate: af.inServiceDate,
      cost: af.cost.trim(), salvageValue: af.salvageValue.trim() || '0', usefulLifeMonths: af.usefulLifeMonths === '' ? undefined : Number(af.usefulLifeMonths), startConvention: af.startConvention || undefined };
    if (af.method) body.method = af.method;
    if (af.method === 'declining_balance') { body.decliningRate = af.decliningRate.trim(); body.rateBasis = af.rateBasis || undefined; }
    await call('/api/fixed-assets', { method: 'POST', body: JSON.stringify(body) });
    setMsg('تم تسجيل الأصل'); await load();
  });
  const loadReviews = useCallback(async (assetId: string) => {
    if (!assetId) { setReviews([]); setHistory(null); return; }
    try { const d = await call(`/api/fixed-assets/${assetId}/reviews?companyId=${encodeURIComponent(companyId)}`); setReviews(d.reviews || []); } catch { setReviews([]); }
    try { const h = await call(`/api/fixed-assets/${assetId}/history?companyId=${encodeURIComponent(companyId)}`); setHistory(h.history || null); } catch { setHistory(null); }
  }, [companyId]);
  useEffect(() => { void loadReviews(rf.assetId); }, [rf.assetId, loadReviews]);
  const saveReview = () => guard(async () => {
    const body: any = { companyId, effectiveMonth: rf.effectiveMonth, reason: rf.reason, remainingLifeMonths: rf.remainingLifeMonths === '' ? undefined : Number(rf.remainingLifeMonths), salvageValue: rf.salvageValue.trim() || '0', method: rf.method || undefined };
    if (rf.method === 'declining_balance') { body.decliningRate = rf.decliningRate.trim(); body.rateBasis = rf.rateBasis || undefined; }
    await call(`/api/fixed-assets/${rf.assetId}/reviews`, { method: 'POST', body: JSON.stringify(body) });
    setMsg('تم تسجيل المراجعة وستسري من الشهر المحدد'); await loadReviews(rf.assetId); await load();
  });
  const saveDisposal = () => guard(async () => {
    const body: any = { companyId, disposalDate: df.disposalDate, disposalType: df.disposalType || undefined, proceeds: df.proceeds.trim() || '0', note: df.note || undefined };
    if (df.proceedsAccountId) body.proceedsAccountId = df.proceedsAccountId;
    if (df.gainLossAccountId) body.gainLossAccountId = df.gainLossAccountId;
    const d = await call(`/api/fixed-assets/${df.assetId}/dispose`, { method: 'POST', body: JSON.stringify(body) });
    const gl = d.disposal.gainLoss;
    setMsg(`تم استبعاد الأصل. القيمة الدفترية ${d.disposal.carryingAmount.toFixed(2)}، ${gl > 0 ? `ربح ${gl.toFixed(2)}` : gl < 0 ? `خسارة ${(-gl).toFixed(2)}` : 'بدون ربح أو خسارة'}`);
    setDf({ assetId: '', disposalDate: '', disposalType: '', proceeds: '0', proceedsAccountId: '', gainLossAccountId: '', note: '' }); await load();
  });
  const saveComponent = () => guard(async () => {
    const body: any = { companyId, assetNo: kf.assetNo, nameAr: kf.nameAr, cost: kf.cost.trim(), salvageValue: kf.salvageValue.trim() || '0', usefulLifeMonths: kf.usefulLifeMonths === '' ? undefined : Number(kf.usefulLifeMonths), startConvention: kf.startConvention || undefined, note: kf.note || undefined };
    if (kf.classId) body.classId = kf.classId;
    if (kf.method) body.method = kf.method;
    if (kf.method === 'declining_balance') { body.decliningRate = kf.decliningRate.trim(); body.rateBasis = kf.rateBasis || undefined; }
    const d = await call(`/api/fixed-assets/${kf.parentId}/components`, { method: 'POST', body: JSON.stringify(body) });
    setMsg(`تم فصل المكوّن ${d.component.componentAssetNo}. تكلفة الأصل الرئيسي بعد الفصل ${d.component.parentCostAfter.toFixed(2)}${d.component.reclassJournalId ? ' وسُجّل قيد نقل التكلفة إلى حساب فئة المكوّن' : ''}`);
    setKf(kf0); await load();
  });
  const savePartReplacement = () => guard(async () => {
    const newPart: any = { assetNo: pf.newAssetNo, nameAr: pf.newNameAr, cost: pf.newCost.trim(), salvageValue: pf.newSalvage.trim() || '0', usefulLifeMonths: pf.newLife === '' ? undefined : Number(pf.newLife), startConvention: pf.newConvention || undefined };
    if (pf.newClassId) newPart.classId = pf.newClassId;
    if (pf.newMethod) newPart.method = pf.newMethod;
    if (pf.newMethod === 'declining_balance') { newPart.decliningRate = pf.newDecliningRate.trim(); newPart.rateBasis = pf.newRateBasis || undefined; }
    const body: any = { companyId, replacementDate: pf.replacementDate, removedCost: pf.removedCost.trim(), costBasis: pf.costBasis, proceeds: pf.proceeds.trim() || '0', note: pf.note || undefined, newPart };
    if (pf.accumulatedRemoved.trim()) body.accumulatedRemoved = pf.accumulatedRemoved.trim();
    if (pf.proceedsAccountId) body.proceedsAccountId = pf.proceedsAccountId;
    if (pf.gainLossAccountId) body.gainLossAccountId = pf.gainLossAccountId;
    const d = await call(`/api/fixed-assets/${pf.assetId}/replace-part`, { method: 'POST', body: JSON.stringify(body) });
    const r = d.replacement; const gl = r.gainLoss;
    setMsg(`تم استبدال الجزء. القيمة الدفترية للجزء القديم ${r.carryingRemoved.toFixed(2)}، ${gl > 0 ? `ربح ${gl.toFixed(2)}` : gl < 0 ? `خسارة ${(-gl).toFixed(2)}` : 'بلا ربح ولا خسارة'}. تكلفة الأصل بعد الاستبدال ${r.parentCostAfter.toFixed(2)} والجزء الجديد ${r.newPartAssetNo}`);
    setPf(pf0); await load();
  });
  const saveImpairment = () => guard(async () => {
    const body: any = { companyId, testDate: mf.testDate, recoverableAmount: mf.recoverableAmount.trim(), basis: mf.basis, lossAccountId: mf.lossAccountId || undefined, effectiveMonth: mf.effectiveMonth,
      remainingLifeMonths: mf.remainingLifeMonths === '' ? undefined : Number(mf.remainingLifeMonths), salvageValue: mf.salvageValue.trim() || '0', method: mf.method || undefined };
    if (mf.method === 'declining_balance') { body.decliningRate = mf.decliningRate.trim(); body.rateBasis = mf.rateBasis || undefined; }
    const d = await call(`/api/fixed-assets/${mf.assetId}/impairment`, { method: 'POST', body: JSON.stringify(body) });
    setMsg(`تم تسجيل خسارة الاضمحلال ${d.impairment.loss.toFixed(2)} من قيمة دفترية ${d.impairment.carryingBefore.toFixed(2)}، وسيُحسب الإهلاك على القيمة الجديدة من الشهر المحدد`);
    setMf(mf0); await load();
  });
  const saveReversal = () => guard(async () => {
    const body: any = { companyId, testDate: mf.testDate, recoverableAmount: mf.recoverableAmount.trim(), basis: mf.basis, gainAccountId: mf.gainAccountId || undefined, effectiveMonth: mf.effectiveMonth,
      remainingLifeMonths: mf.remainingLifeMonths === '' ? undefined : Number(mf.remainingLifeMonths), salvageValue: mf.salvageValue.trim() || '0', method: mf.method || undefined };
    if (mf.method === 'declining_balance') { body.decliningRate = mf.decliningRate.trim(); body.rateBasis = mf.rateBasis || undefined; }
    const d = await call(`/api/fixed-assets/${mf.assetId}/impairment-reversal`, { method: 'POST', body: JSON.stringify(body) });
    setMsg(`تم رد خسارة اضمحلال ${d.reversal.amount.toFixed(2)} إلى الإيراد` + (d.reversal.capped ? ` (توقف الرد عند الحد الأقصى ${d.reversal.capCarrying.toFixed(2)}، وهي القيمة الدفترية التي كانت ستكون لو لم يحدث اضمحلال)` : '') + '، وسيُحسب الإهلاك على القيمة الجديدة من الشهر المحدد');
    setMf(mf0); await load();
  });
  const doPreview = () => guard(async () => { const d = await call(`/api/fixed-assets/depreciation/preview?companyId=${encodeURIComponent(companyId)}&periodEnd=${encodeURIComponent(periodEnd)}`); setPreview(d.preview); });
  const doRun = () => guard(async () => {
    const d = await call('/api/fixed-assets/depreciation/run', { method: 'POST', body: JSON.stringify({ companyId, periodEnd }) });
    setMsg(`تم ترحيل إهلاك ${periodEnd} بإجمالي ${d.result.total.toFixed(2)}`); setPreview(null); await load();
  });

  return (
    <div className="space-y-4 text-xs" data-testid="fixed-assets-workspace" dir="rtl">
      <div className="flex items-center gap-2">
        <label className="text-slate-300">الشركة</label>
        <select aria-label="الشركة" value={companyId} onChange={(e) => setCompanyId(e.target.value)} className={inp}>
          {companies.map((c) => <option key={c.id} value={c.id}>{c.nameAr}</option>)}
        </select>
      </div>
      {msg && <div className="text-emerald-300" data-testid="fa-msg">{msg}</div>}
      {err && <div className="text-red-300" data-testid="fa-err">{err}</div>}

      <section className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-2">
        <div className="text-slate-200 font-bold">فئات الأصول (حسابات الأصل ومجمع الإهلاك ومصروف الإهلاك)</div>
        <table className="w-full text-right"><thead><tr className="text-slate-400"><th>الكود</th><th>الاسم</th><th>الحالة</th></tr></thead>
          <tbody>
            {classes.length === 0 && <tr><td colSpan={3} className="py-3 text-center text-slate-400">لا توجد فئات. أنشئ فئة أولاً</td></tr>}
            {classes.map((c) => <tr key={c.id} className="border-t border-slate-800 text-slate-200"><td>{c.code}</td><td>{c.nameAr}</td><td>{c.isActive ? 'نشطة' : 'موقوفة'}</td></tr>)}
          </tbody></table>
        {canWrite && (
          <div className="grid grid-cols-1 md:grid-cols-6 gap-2 items-end">
            <input aria-label="كود الفئة" placeholder="كود الفئة" value={cf.code} onChange={(e) => setCf({ ...cf, code: e.target.value })} className={inp} />
            <input aria-label="اسم الفئة" placeholder="اسم الفئة" value={cf.nameAr} onChange={(e) => setCf({ ...cf, nameAr: e.target.value })} className={inp} />
            <select aria-label="حساب الأصل" value={cf.assetAccountId} onChange={(e) => setCf({ ...cf, assetAccountId: e.target.value })} className={inp}><option value="">حساب الأصل</option>{optAcc(['asset']).map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameAr}</option>)}</select>
            <select aria-label="حساب مجمع الإهلاك" value={cf.accumDeprAccountId} onChange={(e) => setCf({ ...cf, accumDeprAccountId: e.target.value })} className={inp}><option value="">مجمع الإهلاك</option>{optAcc(['asset', 'liability']).map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameAr}</option>)}</select>
            <select aria-label="حساب مصروف الإهلاك" value={cf.deprExpenseAccountId} onChange={(e) => setCf({ ...cf, deprExpenseAccountId: e.target.value })} className={inp}><option value="">مصروف الإهلاك</option>{optAcc(['expense']).map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameAr}</option>)}</select>
            <button type="button" disabled={busy} onClick={() => void saveClass()} className="bg-indigo-600 hover:bg-indigo-500 text-white rounded px-3 py-1 font-bold disabled:opacity-50">إنشاء فئة</button>
          </div>
        )}
      </section>

      <section className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-2">
        <div className="text-slate-200 font-bold">سجل الأصول الثابتة</div>
        <table className="w-full text-right"><thead><tr className="text-slate-400"><th>الرقم</th><th>الاسم</th><th>الفئة</th><th>التكلفة</th><th>الخردة</th><th>العمر (شهر)</th><th>الطريقة</th><th>البداية</th><th>مجمع الإهلاك</th><th>القيمة الدفترية</th><th>الحالة</th></tr></thead>
          <tbody>
            {assets.length === 0 && <tr><td colSpan={11} className="py-3 text-center text-slate-400">لا توجد أصول مسجلة</td></tr>}
            {assets.map((a) => (
              <tr key={a.id} className="border-t border-slate-800 text-slate-200">
                <td>{a.assetNo}</td><td>{a.nameAr}</td><td>{a.classCode}</td><td>{a.cost.toFixed(2)}</td><td>{a.salvageValue.toFixed(2)}</td><td>{a.usefulLifeMonths}</td>
                <td>{METHOD_AR[a.method] || 'غير محددة'}{a.decliningRate ? ` ${(a.decliningRate * 100).toFixed(2)}% ${BASIS_AR[a.rateBasis] || ''}` : ''}</td><td>{CONV_AR[a.startConvention] || 'غير محدد'}</td>
                <td>{a.accumulated.toFixed(2)}</td><td>{(a.cost - a.accumulated).toFixed(2)}</td><td>{a.status === 'active' ? 'نشط' : a.status === 'disposed' ? 'مستبعد' : 'مهلك بالكامل'}</td>
              </tr>))}
          </tbody></table>
        {canWrite && (
          <div className="grid grid-cols-1 md:grid-cols-6 gap-2 items-end">
            <input aria-label="رقم الأصل" placeholder="رقم الأصل" value={af.assetNo} onChange={(e) => setAf({ ...af, assetNo: e.target.value })} className={inp} />
            <input aria-label="اسم الأصل" placeholder="اسم الأصل" value={af.nameAr} onChange={(e) => setAf({ ...af, nameAr: e.target.value })} className={inp} />
            <select aria-label="فئة الأصل" value={af.classId} onChange={(e) => setAf({ ...af, classId: e.target.value })} className={inp}><option value="">الفئة</option>{classes.filter((c) => c.isActive).map((c) => <option key={c.id} value={c.id}>{c.code} {c.nameAr}</option>)}</select>
            <input aria-label="تاريخ الاقتناء" type="date" value={af.acquisitionDate} onChange={(e) => setAf({ ...af, acquisitionDate: e.target.value })} className={inp} />
            <input aria-label="تاريخ بدء الاستخدام" type="date" value={af.inServiceDate} onChange={(e) => setAf({ ...af, inServiceDate: e.target.value })} className={inp} />
            <input aria-label="التكلفة" inputMode="decimal" placeholder="التكلفة" value={af.cost} onChange={(e) => setAf({ ...af, cost: e.target.value })} className={inp} />
            <input aria-label="القيمة التخريدية" inputMode="decimal" placeholder="القيمة التخريدية" value={af.salvageValue} onChange={(e) => setAf({ ...af, salvageValue: e.target.value })} className={inp} />
            <input aria-label="العمر بالأشهر" inputMode="numeric" placeholder="العمر بالأشهر" value={af.usefulLifeMonths} onChange={(e) => setAf({ ...af, usefulLifeMonths: e.target.value })} className={inp} />
            <select aria-label="طريقة الإهلاك" value={af.method} onChange={(e) => setAf({ ...af, method: e.target.value })} className={inp}><option value="">حسب اختيار الشركة</option><option value="straight_line">القسط الثابت</option><option value="declining_balance">القسط المتناقص</option></select>
            {af.method === 'declining_balance' && <input aria-label="المعدل المتناقص" inputMode="decimal" placeholder="المعدل السنوي (0.2 = 20%)" value={af.decliningRate} onChange={(e) => setAf({ ...af, decliningRate: e.target.value })} className={inp} />}
            {af.method === 'declining_balance' && <select aria-label="أساس المعدل" value={af.rateBasis} onChange={(e) => setAf({ ...af, rateBasis: e.target.value })} className={inp}><option value="">أساس المعدل (إلزامي)</option><option value="annual_effective">سنوي فعلي: القيمة الدفترية تنخفض بالمعدل كاملاً في 12 شهراً</option><option value="nominal_monthly">شهري: المعدل ÷ 12 كل شهر</option></select>}
            <select aria-label="اصطلاح بداية الإهلاك" value={af.startConvention} onChange={(e) => setAf({ ...af, startConvention: e.target.value })} className={inp}><option value="">اصطلاح البداية (إلزامي)</option><option value="in_service_month">من شهر بدء الاستخدام</option><option value="following_month">من الشهر التالي</option><option value="daily_prorata">بالأيام في الشهر الأول</option></select>
            <button type="button" disabled={busy} onClick={() => void saveAsset()} className="bg-indigo-600 hover:bg-indigo-500 text-white rounded px-3 py-1 font-bold disabled:opacity-50">تسجيل أصل</button>
          </div>
        )}
        <div className="text-slate-400">بداية الإهلاك عندما يصبح الأصل جاهزاً للاستخدام. العمر والخردة والطريقة والاصطلاح تدخلها الشركة، ولا توجد قيم افتراضية.</div>
      </section>

      <section className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-2" data-testid="fa-review">
        <div className="text-slate-200 font-bold">مراجعة العمر والخردة والطريقة (تسري من شهر قادم ولا تعدّل الماضي)</div>
        <select aria-label="أصل المراجعة" value={rf.assetId} onChange={(e) => setRf({ ...rf, assetId: e.target.value })} className={inp}><option value="">اختر الأصل</option>{assets.filter((a) => a.status === 'active').map((a) => <option key={a.id} value={a.id}>{a.assetNo} {a.nameAr}</option>)}</select>
        {rf.assetId && (
          <table className="w-full text-right"><thead><tr className="text-slate-400"><th>تسري من</th><th>السبب</th><th>العمر المتبقي</th><th>الخردة</th><th>الطريقة</th><th>القيمة السابقة</th></tr></thead>
            <tbody>
              {reviews.length === 0 && <tr><td colSpan={6} className="py-3 text-center text-slate-400">لا توجد مراجعات لهذا الأصل</td></tr>}
              {reviews.map((v) => <tr key={v.id} className="border-t border-slate-800 text-slate-200"><td>{v.effectiveMonth.slice(0, 7)}</td><td>{v.reason}</td><td>{v.remainingLifeMonths}</td><td>{v.salvageValue.toFixed(2)}</td><td>{METHOD_AR[v.method] || 'غير محددة'}</td><td>{v.prevRemainingLifeMonths ?? '-'} شهر / {v.prevSalvageValue != null ? v.prevSalvageValue.toFixed(2) : '-'} / {v.prevMethod ? METHOD_AR[v.prevMethod] : '-'}</td></tr>)}
            </tbody></table>)}
        {rf.assetId && history && (
          <div className="space-y-1" data-testid="fa-history">
            <div className="text-slate-300 font-bold">تاريخ تقديرات الأصل (القديم والجديد لكل مراجعة)</div>
            <table className="w-full text-right"><thead><tr className="text-slate-400"><th>تسري من</th><th>السبب</th><th>المصدر</th><th>التقدير قبل</th><th>التقدير بعد</th><th>بواسطة وتاريخ التسجيل</th></tr></thead>
              <tbody>
                <tr className="border-t border-slate-800 text-slate-200"><td>عند الإنشاء</td><td>التقدير الأصلي</td><td>-</td><td>-</td><td>{snapText(history.original)}</td><td>-</td></tr>
                {history.revisions.map((v) => <tr key={v.id} className="border-t border-slate-800 text-slate-200"><td>{v.effectiveMonth.slice(0, 7)}</td><td>{v.reason}</td><td>{v.source === 'impairment' ? 'خسارة اضمحلال' : 'مراجعة'}</td><td>{snapText(v.old)}</td><td>{snapText(v.new)}</td><td>{v.createdByName || '-'} {String(v.createdAt).slice(0, 10)}</td></tr>)}
              </tbody></table>
          </div>)}
        {canWrite && rf.assetId && (
          <div className="grid grid-cols-1 md:grid-cols-6 gap-2 items-end">
            <input aria-label="أول شهر تسري منه المراجعة" type="date" value={rf.effectiveMonth} onChange={(e) => setRf({ ...rf, effectiveMonth: e.target.value })} className={inp} />
            <input aria-label="سبب المراجعة" placeholder="سبب المراجعة" value={rf.reason} onChange={(e) => setRf({ ...rf, reason: e.target.value })} className={inp} />
            <input aria-label="العمر المتبقي بالأشهر" inputMode="numeric" placeholder="العمر المتبقي بالأشهر" value={rf.remainingLifeMonths} onChange={(e) => setRf({ ...rf, remainingLifeMonths: e.target.value })} className={inp} />
            <input aria-label="القيمة التخريدية الجديدة" inputMode="decimal" placeholder="القيمة التخريدية" value={rf.salvageValue} onChange={(e) => setRf({ ...rf, salvageValue: e.target.value })} className={inp} />
            <select aria-label="طريقة الإهلاك الجديدة" value={rf.method} onChange={(e) => setRf({ ...rf, method: e.target.value })} className={inp}><option value="">اختر الطريقة</option><option value="straight_line">القسط الثابت</option><option value="declining_balance">القسط المتناقص</option></select>
            {rf.method === 'declining_balance' && <input aria-label="المعدل المتناقص الجديد" inputMode="decimal" placeholder="المعدل السنوي (0.2 = 20%)" value={rf.decliningRate} onChange={(e) => setRf({ ...rf, decliningRate: e.target.value })} className={inp} />}
            {rf.method === 'declining_balance' && <select aria-label="أساس المعدل الجديد" value={rf.rateBasis} onChange={(e) => setRf({ ...rf, rateBasis: e.target.value })} className={inp}><option value="">أساس المعدل (إلزامي)</option><option value="annual_effective">سنوي فعلي</option><option value="nominal_monthly">شهري: المعدل ÷ 12</option></select>}
            <button type="button" disabled={busy} onClick={() => void saveReview()} className="bg-indigo-600 hover:bg-indigo-500 text-white rounded px-3 py-1 font-bold disabled:opacity-50">تسجيل المراجعة</button>
          </div>
        )}
      </section>

      <section className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-2" data-testid="fa-disposal">
        <div className="text-slate-200 font-bold">استبعاد أو بيع أصل (يُحتسب الإهلاك حتى نهاية شهر الاستبعاد، والربح أو الخسارة في قائمة الدخل)</div>
        <table className="w-full text-right"><thead><tr className="text-slate-400"><th>الأصل</th><th>التاريخ</th><th>النوع</th><th>قيمة البيع</th><th>القيمة الدفترية</th><th>الربح أو الخسارة</th></tr></thead>
          <tbody>
            {disposals.length === 0 && <tr><td colSpan={6} className="py-3 text-center text-slate-400">لا توجد استبعادات</td></tr>}
            {disposals.map((d) => <tr key={d.id} className="border-t border-slate-800 text-slate-200"><td>{d.assetNo} {d.assetNameAr}</td><td>{d.disposalDate}</td><td>{DISP_AR[d.disposalType] || 'غير محدد'}</td><td>{d.proceeds.toFixed(2)}</td><td>{d.carryingAmount.toFixed(2)}</td><td>{d.gainLoss > 0 ? `ربح ${d.gainLoss.toFixed(2)}` : d.gainLoss < 0 ? `خسارة ${(-d.gainLoss).toFixed(2)}` : 'لا شيء'}</td></tr>)}
          </tbody></table>
        {canWrite && (
          <div className="grid grid-cols-1 md:grid-cols-6 gap-2 items-end">
            <select aria-label="الأصل المستبعد" value={df.assetId} onChange={(e) => setDf({ ...df, assetId: e.target.value })} className={inp}><option value="">اختر الأصل</option>{assets.filter((a) => a.status !== 'disposed').map((a) => <option key={a.id} value={a.id}>{a.assetNo} {a.nameAr}</option>)}</select>
            <input aria-label="تاريخ الاستبعاد" type="date" value={df.disposalDate} onChange={(e) => setDf({ ...df, disposalDate: e.target.value })} className={inp} />
            <select aria-label="نوع الاستبعاد" value={df.disposalType} onChange={(e) => setDf({ ...df, disposalType: e.target.value })} className={inp}><option value="">نوع الاستبعاد</option><option value="sale">بيع</option><option value="scrap">إتلاف</option><option value="donation">إهداء</option></select>
            <input aria-label="قيمة البيع" inputMode="decimal" placeholder="قيمة البيع" value={df.proceeds} onChange={(e) => setDf({ ...df, proceeds: e.target.value })} className={inp} />
            <select aria-label="حساب استلام قيمة البيع" value={df.proceedsAccountId} onChange={(e) => setDf({ ...df, proceedsAccountId: e.target.value })} className={inp}><option value="">حساب استلام القيمة (نقدية أو بنك أو مدينون)</option>{optAcc(['asset']).map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameAr}</option>)}</select>
            <select aria-label="حساب ربح أو خسارة الاستبعاد" value={df.gainLossAccountId} onChange={(e) => setDf({ ...df, gainLossAccountId: e.target.value })} className={inp}><option value="">حساب الربح أو الخسارة</option>{optAcc(['revenue', 'expense']).map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameAr}</option>)}</select>
            <input aria-label="ملاحظة الاستبعاد" placeholder="ملاحظة" value={df.note} onChange={(e) => setDf({ ...df, note: e.target.value })} className={inp} />
            <button type="button" disabled={busy} onClick={() => void saveDisposal()} className="bg-indigo-600 hover:bg-indigo-500 text-white rounded px-3 py-1 font-bold disabled:opacity-50">تسجيل الاستبعاد</button>
          </div>
        )}
      </section>

      <section className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-2" data-testid="fa-part-replacement">
        <div className="text-slate-200 font-bold">استبدال جزء من أصل بدأ إهلاكه (يُستبعد الجزء القديم ويُسجل ربحه أو خسارته، ويُضاف الجزء الجديد كأصل مستقل)</div>
        <table className="w-full text-right"><thead><tr className="text-slate-400"><th>الأصل</th><th>التاريخ</th><th>تكلفة الجزء القديم</th><th>حصته من مجمع الإهلاك</th><th>الربح أو الخسارة</th><th>الجزء الجديد</th></tr></thead>
          <tbody>
            {partReps.length === 0 && <tr><td colSpan={6} className="py-3 text-center text-slate-400">لا توجد عمليات استبدال</td></tr>}
            {partReps.map((x) => <tr key={x.id} className="border-t border-slate-800 text-slate-200"><td>{x.assetNo} {x.assetNameAr}</td><td>{x.replacementDate}</td><td>{x.costRemoved.toFixed(2)}</td><td>{x.accumulatedRemoved.toFixed(2)}{x.allocation === 'manual' ? ' (مدخلة يدوياً)' : ' (بالتناسب)'}</td><td>{x.gainLoss > 0 ? `ربح ${x.gainLoss.toFixed(2)}` : x.gainLoss < 0 ? `خسارة ${(-x.gainLoss).toFixed(2)}` : '0.00'}</td><td>{x.newPartAssetNo} ({x.replacementCost.toFixed(2)})</td></tr>)}
          </tbody></table>
        {canWrite && (
          <div className="grid grid-cols-1 md:grid-cols-6 gap-2 items-end">
            <select aria-label="الأصل الذي يُستبدل جزء منه" value={pf.assetId} onChange={(e) => setPf({ ...pf, assetId: e.target.value })} className={inp}><option value="">اختر الأصل</option>{assets.filter((a) => a.status === 'active' && !a.parentAssetId && a.accumulated > 0 && !((a.impaired ?? 0) > 0)).map((a) => <option key={a.id} value={a.id}>{a.assetNo} {a.nameAr}</option>)}</select>
            <input aria-label="تاريخ الاستبدال" type="date" value={pf.replacementDate} onChange={(e) => setPf({ ...pf, replacementDate: e.target.value })} className={inp} />
            <input aria-label="تكلفة الجزء القديم" inputMode="decimal" placeholder="تكلفة الجزء القديم الأصلية" value={pf.removedCost} onChange={(e) => setPf({ ...pf, removedCost: e.target.value })} className={inp} />
            <input aria-label="أساس تكلفة الجزء القديم" placeholder="من أين جاءت التكلفة (فاتورة أو تقدير وسببه)" value={pf.costBasis} onChange={(e) => setPf({ ...pf, costBasis: e.target.value })} className={inp} />
            <input aria-label="حصة الجزء القديم من مجمع الإهلاك" inputMode="decimal" placeholder="حصته من المجمع (اتركه فارغاً للتوزيع بالتناسب)" value={pf.accumulatedRemoved} onChange={(e) => setPf({ ...pf, accumulatedRemoved: e.target.value })} className={inp} />
            <input aria-label="قيمة بيع الجزء القديم" inputMode="decimal" placeholder="قيمة بيع الجزء القديم" value={pf.proceeds} onChange={(e) => setPf({ ...pf, proceeds: e.target.value })} className={inp} />
            <select aria-label="حساب استلام قيمة بيع الجزء القديم" value={pf.proceedsAccountId} onChange={(e) => setPf({ ...pf, proceedsAccountId: e.target.value })} className={inp}><option value="">حساب استلام القيمة (إن بيع الجزء)</option>{optAcc(['asset']).map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameAr}</option>)}</select>
            <select aria-label="حساب ربح أو خسارة الاستبدال" value={pf.gainLossAccountId} onChange={(e) => setPf({ ...pf, gainLossAccountId: e.target.value })} className={inp}><option value="">حساب الربح أو الخسارة</option>{optAcc(['revenue', 'expense']).map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameAr}</option>)}</select>
            <input aria-label="رقم الجزء الجديد" placeholder="رقم الجزء الجديد" value={pf.newAssetNo} onChange={(e) => setPf({ ...pf, newAssetNo: e.target.value })} className={inp} />
            <input aria-label="اسم الجزء الجديد" placeholder="اسم الجزء الجديد" value={pf.newNameAr} onChange={(e) => setPf({ ...pf, newNameAr: e.target.value })} className={inp} />
            <input aria-label="تكلفة الجزء الجديد" inputMode="decimal" placeholder="تكلفة الجزء الجديد" value={pf.newCost} onChange={(e) => setPf({ ...pf, newCost: e.target.value })} className={inp} />
            <select aria-label="فئة الجزء الجديد" value={pf.newClassId} onChange={(e) => setPf({ ...pf, newClassId: e.target.value })} className={inp}><option value="">نفس فئة الأصل</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.nameAr}</option>)}</select>
            <input aria-label="عمر الجزء الجديد بالأشهر" inputMode="numeric" placeholder="العمر بالأشهر" value={pf.newLife} onChange={(e) => setPf({ ...pf, newLife: e.target.value })} className={inp} />
            <input aria-label="القيمة التخريدية للجزء الجديد" inputMode="decimal" placeholder="القيمة التخريدية" value={pf.newSalvage} onChange={(e) => setPf({ ...pf, newSalvage: e.target.value })} className={inp} />
            <select aria-label="طريقة إهلاك الجزء الجديد" value={pf.newMethod} onChange={(e) => setPf({ ...pf, newMethod: e.target.value })} className={inp}><option value="">حسب اختيار الشركة</option><option value="straight_line">القسط الثابت</option><option value="declining_balance">القسط المتناقص</option></select>
            {pf.newMethod === 'declining_balance' && <input aria-label="المعدل المتناقص للجزء الجديد" inputMode="decimal" placeholder="المعدل السنوي (0.2 = 20%)" value={pf.newDecliningRate} onChange={(e) => setPf({ ...pf, newDecliningRate: e.target.value })} className={inp} />}
            {pf.newMethod === 'declining_balance' && <select aria-label="أساس معدل الجزء الجديد" value={pf.newRateBasis} onChange={(e) => setPf({ ...pf, newRateBasis: e.target.value })} className={inp}><option value="">أساس المعدل (إلزامي)</option><option value="annual_effective">سنوي فعلي</option><option value="nominal_monthly">شهري (المعدل ÷ 12)</option></select>}
            <select aria-label="بدء إهلاك الجزء الجديد" value={pf.newConvention} onChange={(e) => setPf({ ...pf, newConvention: e.target.value })} className={inp}><option value="">متى يبدأ الإهلاك؟</option>{Object.entries(CONV_AR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <input aria-label="ملاحظة الاستبدال" placeholder="ملاحظة" value={pf.note} onChange={(e) => setPf({ ...pf, note: e.target.value })} className={inp} />
            <button type="button" disabled={busy} onClick={() => void savePartReplacement()} className="bg-indigo-600 hover:bg-indigo-500 text-white rounded px-3 py-1 font-bold disabled:opacity-50">استبدال الجزء</button>
          </div>
        )}
      </section>
      <section className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-2" data-testid="fa-components">
        <div className="text-slate-200 font-bold">مكونات الأصل (جزء مهم بعمر مختلف يُهلك منفصلاً: يُفصل قبل أول ترحيل إهلاك للأصل)</div>
        <table className="w-full text-right"><thead><tr className="text-slate-400"><th>الأصل الرئيسي</th><th>المكوّن</th><th>التكلفة المفصولة</th><th>تكلفة الأصل الرئيسي قبل الفصل</th><th>نقل بين حسابات</th></tr></thead>
          <tbody>
            {components.length === 0 && <tr><td colSpan={5} className="py-3 text-center text-slate-400">لا توجد مكونات</td></tr>}
            {components.map((k) => <tr key={k.id} className="border-t border-slate-800 text-slate-200"><td>{k.parentAssetNo}</td><td>{k.componentAssetNo} {k.componentNameAr}</td><td>{k.carvedCost.toFixed(2)}</td><td>{k.parentCostBefore.toFixed(2)}</td><td>{k.reclassJournalId ? 'تم بقيد' : 'لا حاجة'}</td></tr>)}
          </tbody></table>
        {canWrite && (
          <div className="grid grid-cols-1 md:grid-cols-6 gap-2 items-end">
            <select aria-label="الأصل الرئيسي للمكوّن" value={kf.parentId} onChange={(e) => setKf({ ...kf, parentId: e.target.value })} className={inp}><option value="">اختر الأصل الرئيسي</option>{assets.filter((a) => a.status === 'active' && !a.parentAssetId && a.accumulated === 0).map((a) => <option key={a.id} value={a.id}>{a.assetNo} {a.nameAr}</option>)}</select>
            <input aria-label="رقم المكوّن" placeholder="رقم المكوّن" value={kf.assetNo} onChange={(e) => setKf({ ...kf, assetNo: e.target.value })} className={inp} />
            <input aria-label="اسم المكوّن" placeholder="اسم المكوّن" value={kf.nameAr} onChange={(e) => setKf({ ...kf, nameAr: e.target.value })} className={inp} />
            <input aria-label="تكلفة المكوّن" inputMode="decimal" placeholder="التكلفة المفصولة" value={kf.cost} onChange={(e) => setKf({ ...kf, cost: e.target.value })} className={inp} />
            <select aria-label="فئة المكوّن" value={kf.classId} onChange={(e) => setKf({ ...kf, classId: e.target.value })} className={inp}><option value="">نفس فئة الأصل الرئيسي</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.code} {c.nameAr}</option>)}</select>
            <input aria-label="عمر المكوّن بالأشهر" inputMode="numeric" placeholder="العمر بالأشهر" value={kf.usefulLifeMonths} onChange={(e) => setKf({ ...kf, usefulLifeMonths: e.target.value })} className={inp} />
            <input aria-label="القيمة التخريدية للمكوّن" inputMode="decimal" placeholder="القيمة التخريدية" value={kf.salvageValue} onChange={(e) => setKf({ ...kf, salvageValue: e.target.value })} className={inp} />
            <select aria-label="طريقة إهلاك المكوّن" value={kf.method} onChange={(e) => setKf({ ...kf, method: e.target.value })} className={inp}><option value="">حسب اختيار الشركة</option><option value="straight_line">القسط الثابت</option><option value="declining_balance">القسط المتناقص</option></select>
            {kf.method === 'declining_balance' && <input aria-label="المعدل المتناقص للمكوّن" inputMode="decimal" placeholder="المعدل السنوي (0.2 = 20%)" value={kf.decliningRate} onChange={(e) => setKf({ ...kf, decliningRate: e.target.value })} className={inp} />}
            {kf.method === 'declining_balance' && <select aria-label="أساس معدل المكوّن" value={kf.rateBasis} onChange={(e) => setKf({ ...kf, rateBasis: e.target.value })} className={inp}><option value="">أساس المعدل (إلزامي)</option><option value="annual_effective">سنوي فعلي</option><option value="nominal_monthly">شهري (المعدل ÷ 12)</option></select>}
            <select aria-label="بدء إهلاك المكوّن" value={kf.startConvention} onChange={(e) => setKf({ ...kf, startConvention: e.target.value })} className={inp}><option value="">متى يبدأ الإهلاك؟</option>{Object.entries(CONV_AR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <input aria-label="ملاحظة المكوّن" placeholder="ملاحظة" value={kf.note} onChange={(e) => setKf({ ...kf, note: e.target.value })} className={inp} />
            <button type="button" disabled={busy} onClick={() => void saveComponent()} className="bg-indigo-600 hover:bg-indigo-500 text-white rounded px-3 py-1 font-bold disabled:opacity-50">فصل المكوّن</button>
          </div>
        )}
      </section>

      <section className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-2" data-testid="fa-impairment">
        <div className="text-slate-200 font-bold">اضمحلال قيمة أصل (تُدخل المبلغ القابل للاسترداد من تقييمك. لرد خسارة سابقة اكتب في أساس التقدير التقدير الذي تغيّر، واختر حساب إيراد الرد، ثم اضغط رد خسارة اضمحلال. الرد يتوقف تلقائياً عند القيمة التي كانت ستكون بلا اضمحلال، ولا يُرد اضمحلال الشهرة)</div>
        <table className="w-full text-right"><thead><tr className="text-slate-400"><th>الأصل</th><th>تاريخ الاختبار</th><th>القيمة الدفترية قبل</th><th>المبلغ القابل للاسترداد</th><th>الخسارة</th><th>الأساس</th></tr></thead>
          <tbody>
            {impairments.length === 0 && <tr><td colSpan={6} className="py-3 text-center text-slate-400">لا توجد خسائر اضمحلال</td></tr>}
            {impairments.map((i) => <tr key={i.id} className="border-t border-slate-800 text-slate-200"><td>{i.assetNo} {i.assetNameAr}</td><td>{i.testDate}</td><td>{i.carryingBefore.toFixed(2)}</td><td>{i.recoverableAmount.toFixed(2)}</td><td>{i.loss.toFixed(2)}</td><td>{i.basis}</td></tr>)}
          </tbody></table>
        <div className="text-slate-300 font-bold pt-2">ردود خسائر الاضمحلال</div>
        <table className="w-full text-right" data-testid="fa-reversals"><thead><tr className="text-slate-400"><th>الأصل</th><th>التاريخ</th><th>القيمة الدفترية قبل</th><th>الحد الأقصى للرد</th><th>المردود</th><th>الأساس</th></tr></thead>
          <tbody>
            {reversals.length === 0 && <tr><td colSpan={6} className="py-3 text-center text-slate-400">لا توجد ردود اضمحلال</td></tr>}
            {reversals.map((v) => <tr key={v.id} className="border-t border-slate-800 text-slate-200"><td>{v.assetNo} {v.assetNameAr}</td><td>{v.testDate}</td><td>{v.carryingBefore.toFixed(2)}</td><td>{v.capCarrying.toFixed(2)}</td><td>{v.amount.toFixed(2)}</td><td>{v.basis}</td></tr>)}
          </tbody></table>
        {canWrite && (
          <div className="grid grid-cols-1 md:grid-cols-6 gap-2 items-end">
            <select aria-label="الأصل المضمحل" value={mf.assetId} onChange={(e) => setMf({ ...mf, assetId: e.target.value })} className={inp}><option value="">اختر الأصل</option>{assets.filter((a) => a.status === 'active').map((a) => <option key={a.id} value={a.id}>{a.assetNo} {a.nameAr}</option>)}</select>
            <input aria-label="تاريخ اختبار الاضمحلال" type="date" value={mf.testDate} onChange={(e) => setMf({ ...mf, testDate: e.target.value })} className={inp} />
            <input aria-label="المبلغ القابل للاسترداد" inputMode="decimal" placeholder="المبلغ القابل للاسترداد" value={mf.recoverableAmount} onChange={(e) => setMf({ ...mf, recoverableAmount: e.target.value })} className={inp} />
            <input aria-label="أساس التقدير" placeholder="أساس التقدير (قيمة عادلة ناقص تكاليف البيع أو قيمة استخدام، مع المرجع)" value={mf.basis} onChange={(e) => setMf({ ...mf, basis: e.target.value })} className={inp} />
            <select aria-label="حساب مصروف خسارة الاضمحلال" value={mf.lossAccountId} onChange={(e) => setMf({ ...mf, lossAccountId: e.target.value })} className={inp}><option value="">حساب مصروف خسارة الاضمحلال</option>{optAcc(['expense']).map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameAr}</option>)}</select>
            <input aria-label="أول شهر للإهلاك بعد الاضمحلال" type="date" value={mf.effectiveMonth} onChange={(e) => setMf({ ...mf, effectiveMonth: e.target.value })} className={inp} />
            <input aria-label="العمر المتبقي بعد الاضمحلال بالأشهر" inputMode="numeric" placeholder="العمر المتبقي بالأشهر" value={mf.remainingLifeMonths} onChange={(e) => setMf({ ...mf, remainingLifeMonths: e.target.value })} className={inp} />
            <input aria-label="القيمة التخريدية بعد الاضمحلال" inputMode="decimal" placeholder="القيمة التخريدية" value={mf.salvageValue} onChange={(e) => setMf({ ...mf, salvageValue: e.target.value })} className={inp} />
            <select aria-label="طريقة الإهلاك بعد الاضمحلال" value={mf.method} onChange={(e) => setMf({ ...mf, method: e.target.value })} className={inp}><option value="">اختر الطريقة</option><option value="straight_line">القسط الثابت</option><option value="declining_balance">القسط المتناقص</option></select>
            {mf.method === 'declining_balance' && <input aria-label="المعدل المتناقص بعد الاضمحلال" inputMode="decimal" placeholder="المعدل السنوي (0.2 = 20%)" value={mf.decliningRate} onChange={(e) => setMf({ ...mf, decliningRate: e.target.value })} className={inp} />}
            {mf.method === 'declining_balance' && <select aria-label="أساس معدل ما بعد الاضمحلال" value={mf.rateBasis} onChange={(e) => setMf({ ...mf, rateBasis: e.target.value })} className={inp}><option value="">أساس المعدل (إلزامي)</option><option value="annual_effective">سنوي فعلي</option><option value="nominal_monthly">شهري (المعدل ÷ 12)</option></select>}
            <select aria-label="حساب إيراد رد الاضمحلال" value={mf.gainAccountId} onChange={(e) => setMf({ ...mf, gainAccountId: e.target.value })} className={inp}><option value="">حساب إيراد رد الاضمحلال (للرد فقط)</option>{optAcc(['revenue']).map((a) => <option key={a.id} value={a.id}>{a.code} {a.nameAr}</option>)}</select>
            <button type="button" disabled={busy} onClick={() => void saveReversal()} className="bg-amber-600 hover:bg-amber-500 text-white rounded px-3 py-1 font-bold disabled:opacity-50">رد خسارة اضمحلال</button>
            <button type="button" disabled={busy} onClick={() => void saveImpairment()} className="bg-indigo-600 hover:bg-indigo-500 text-white rounded px-3 py-1 font-bold disabled:opacity-50">تسجيل الاضمحلال</button>
          </div>
        )}
      </section>

      <section className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-2">
        <div className="text-slate-200 font-bold">ترحيل إهلاك شهر</div>
        <div className="flex gap-2 items-center">
          <input aria-label="نهاية الشهر" type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} className={inp} />
          <button type="button" disabled={busy || !periodEnd} onClick={() => void doPreview()} className="bg-slate-700 hover:bg-slate-600 text-white rounded px-3 py-1 font-bold disabled:opacity-50">معاينة</button>
          {canDepr && <button type="button" disabled={busy || !periodEnd || !preview || preview.lines.length === 0 || preview.alreadyPosted} onClick={() => void doRun()} className="bg-emerald-600 hover:bg-emerald-500 text-white rounded px-3 py-1 font-bold disabled:opacity-50">ترحيل قيد الإهلاك</button>}
        </div>
        {preview && (
          <div data-testid="fa-preview">
            <div className="text-slate-300">الإجمالي {preview.total.toFixed(2)} {preview.alreadyPosted ? '(مرحَّل من قبل)' : ''}</div>
            <table className="w-full text-right"><thead><tr className="text-slate-400"><th>الأصل</th><th>إهلاك الشهر</th><th>المجمع بعد الشهر</th></tr></thead>
              <tbody>{preview.lines.map((l) => <tr key={l.assetId} className="border-t border-slate-800 text-slate-200"><td>{l.assetNo}</td><td>{l.amount.toFixed(2)}</td><td>{l.accumulatedAfter.toFixed(2)}</td></tr>)}</tbody></table>
          </div>
        )}
        <table className="w-full text-right"><thead><tr className="text-slate-400"><th>نهاية الشهر</th><th>الإجمالي</th></tr></thead>
          <tbody>
            {runs.length === 0 && <tr><td colSpan={2} className="py-3 text-center text-slate-400">لم يُرحَّل أي إهلاك بعد</td></tr>}
            {runs.map((r) => <tr key={r.id} className="border-t border-slate-800 text-slate-200"><td>{r.periodEnd}</td><td>{r.totalAmount.toFixed(2)}</td></tr>)}
          </tbody></table>
      </section>
    </div>
  );
}
