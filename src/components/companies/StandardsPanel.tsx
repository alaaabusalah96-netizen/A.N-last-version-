import React, { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../../lib/apiClient.js';

interface Props { companyId: string; canWrite: boolean; isPlatformAdmin: boolean }
interface Framework { code: string; nameAr: string; nameEn: string; kind: string; countryCode: string | null }
interface Profile { id: string; frameworkCode: string; countryCode: string; validFrom: string; note: string | null }
interface ElKey { standardRef: string; labelAr: string; values: Record<string, string> }
interface Election { id: string; electionKey: string; electionValue: string; validFrom: string; standardRef: string; note: string | null }
interface Policy { id: string; policyKey: string; frameworkCode: string; countryCode: string | null; standardRef: string; version: number; validFrom: string | null; validTo: string | null; status: string; sourceReference: string | null; sourceVerified: boolean; value?: { title?: string | null; verificationStatus?: string | null; legalInForceDate?: string | null; legalInForceSource?: string | null } }

const VERIF_AR: Record<string, string> = { OPENED: 'تم فتح المصدر الرسمي', OFFICIAL_URL_EXCERPT_ONLY: 'رابط رسمي (مقتطف فقط)', SECONDARY_ONLY: 'مصدر ثانوي فقط', NOT_VERIFIED: 'غير موثق' };
const STATUS_AR: Record<string, string> = { DRAFT: 'مسودة (لا تُطبَّق)', ACTIVE: 'ساري', SUPERSEDED: 'مُستبدَل', RETIRED: 'ملغى' };

async function call(path: string, method = 'GET', body?: unknown) {
  const res = await apiFetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || 'تعذر تنفيذ العملية');
  return data;
}

/** Accounting standards: the company's framework and country by effective date, and the versioned policy catalog. */
export function StandardsPanel({ companyId, canWrite, isPlatformAdmin }: Props) {
  const [fws, setFws] = useState<Framework[]>([]);
  const [current, setCurrent] = useState<Profile | null>(null);
  const [history, setHistory] = useState<Profile[]>([]);
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [total, setTotal] = useState(0);
  const [elKeys, setElKeys] = useState<Record<string, ElKey>>({});
  const [elections, setElections] = useState<Election[]>([]);
  const [el, setEl] = useState({ key: '', value: '', from: '', note: '' });
  const PAGE = 20;
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [fw, setFw] = useState('');
  const [country, setCountry] = useState('EG');
  const [from, setFrom] = useState('');
  const [pNote, setPNote] = useState('');
  const [pol, setPol] = useState({ policyKey: '', frameworkCode: '', countryCode: '', standardRef: '', validFrom: '', sourceReference: '', verified: false });
  const inputCls = 'px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500';
  const btnCls = 'px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold disabled:opacity-50';
  const q = encodeURIComponent(companyId);

  // The profile and the framework list load first. The catalog is paged (20 rows at a time) so the screen does not wait for all rows.
  const loadProfile = useCallback(async () => {
    if (!companyId) return;
    setError(null);
    try {
      const [f, p] = await Promise.all([call('/api/standards/frameworks'), call(`/api/standards/profile?companyId=${q}`)]);
      setFws(f.frameworks || []); setCurrent(p.current); setHistory(p.history || []);
    } catch (e: any) { setError(e.message); }
  }, [companyId, q]);
  const loadCatalog = useCallback(async (offset: number) => {
    try {
      const l = await call(`/api/standards/policies?limit=${PAGE}&offset=${offset}`);
      setPolicies((prev) => (offset === 0 ? (l.policies || []) : [...prev, ...(l.policies || [])])); setTotal(l.total ?? (l.policies || []).length);
    } catch (e: any) { setError(e.message); }
  }, []);
  const loadElections = useCallback(async () => {
    if (!companyId) return;
    try { const r = await call(`/api/standards/elections?companyId=${q}`); setElKeys(r.keys || {}); setElections(r.elections || []); } catch (e: any) { setError(e.message); }
  }, [companyId, q]);
  const load = useCallback(async () => { await Promise.all([loadProfile(), loadCatalog(0), loadElections()]); }, [loadProfile, loadCatalog, loadElections]);
  useEffect(() => { load(); }, [load]);

  const saveProfile = async () => {
    setError(null); setNote(null);
    try {
      const r = await call('/api/standards/profile', 'PUT', { companyId, frameworkCode: fw, countryCode: country, validFrom: from, note: pNote });
      // The saved row comes back in the response: update the screen from it without another round trip to the server.
      const next = [r.profile, ...history.filter((h) => h.id !== r.profile.id)].sort((a, b) => (a.validFrom < b.validFrom ? 1 : -1));
      const todayIso = new Date().toISOString().slice(0, 10);
      setHistory(next); setCurrent(next.find((h) => h.validFrom <= todayIso) || null);
      setNote('تم حفظ الإطار المحاسبي. السجل السابق يبقى كما هو.'); setFrom(''); setPNote('');
    } catch (e: any) { setError(e.message); }
  };
  const saveElection = async () => {
    setError(null); setNote(null);
    try {
      const r = await call('/api/standards/elections', 'PUT', { companyId, electionKey: el.key, electionValue: el.value, validFrom: el.from, note: el.note });
      setElections((prev) => [r.election, ...prev].sort((a, b) => (a.electionKey === b.electionKey ? (a.validFrom < b.validFrom ? 1 : -1) : a.electionKey < b.electionKey ? -1 : 1)));
      setNote('تم حفظ الاختيار المحاسبي. السجل السابق يبقى كما هو.'); setEl({ key: '', value: '', from: '', note: '' });
    } catch (e: any) { setError(e.message); }
  };
  const savePolicy = async () => {
    setError(null); setNote(null);
    try {
      await call('/api/standards/policies', 'POST', {
        policyKey: pol.policyKey, frameworkCode: pol.frameworkCode, countryCode: pol.countryCode || null, standardRef: pol.standardRef, validFrom: pol.validFrom,
        sourceReference: pol.sourceReference || null, sourceVerified: pol.verified, status: pol.verified && pol.sourceReference ? 'ACTIVE' : 'DRAFT',
      });
      setNote('تم إضافة إصدار السياسة.'); await loadCatalog(0);
    } catch (e: any) { setError(e.message); }
  };

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-6 shadow-xl flex flex-col gap-4" dir="rtl" data-testid="standards-panel">
      <h3 className="text-lg font-bold text-white">المعايير المحاسبية</h3>
      <p className="text-xs text-slate-400">الإطار المحاسبي ودولة الشركة بتاريخ سريان. السجلات تُضاف ولا تُعدَّل. السياسة المسودة لا تؤثر على أي قيد.</p>
      {error && <div className="text-xs text-red-400" data-testid="std-error">{error}</div>}
      {note && <div className="text-xs text-emerald-400" data-testid="std-note">{note}</div>}
      <div className="text-sm text-slate-200" data-testid="std-current">
        {current ? `الإطار الحالي: ${current.frameworkCode} (${current.countryCode}) منذ ${current.validFrom}` : 'لم يُحدَّد إطار محاسبي لهذه الشركة بعد'}
      </div>
      {canWrite && (
        <div className="flex flex-wrap gap-2 items-end">
          <select value={fw} onChange={(e) => setFw(e.target.value)} className={inputCls} data-testid="std-fw">
            <option value="">الإطار</option>
            {fws.map((f) => <option key={f.code} value={f.code}>{f.nameAr} ({f.code})</option>)}
          </select>
          <input value={country} onChange={(e) => setCountry(e.target.value.toUpperCase())} maxLength={2} placeholder="EG" className={inputCls + ' w-16'} data-testid="std-country" />
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} data-testid="std-from" />
          <input value={pNote} onChange={(e) => setPNote(e.target.value)} placeholder="ملاحظة" className={inputCls} />
          <button onClick={saveProfile} disabled={!fw || !country || !from} className={btnCls} data-testid="std-save-profile">حفظ</button>
        </div>
      )}
      <table className="w-full text-xs text-slate-300" data-testid="std-history">
        <thead><tr className="text-slate-500"><th className="text-right">من تاريخ</th><th className="text-right">الإطار</th><th className="text-right">الدولة</th><th className="text-right">ملاحظة</th></tr></thead>
        <tbody>{history.map((h) => <tr key={h.id} data-testid="std-history-row"><td>{h.validFrom}</td><td>{h.frameworkCode}</td><td>{h.countryCode}</td><td>{h.note || ''}</td></tr>)}</tbody>
      </table>
      <h4 className="text-sm font-bold text-white">اختيارات المعالجة المحاسبية (حيث يسمح المعيار بأكثر من معالجة)</h4>
      <p className="text-xs text-slate-400">الاختيار للشركة بتاريخ سريان. بدون اختيار يستمر النظام على سلوكه الحالي.</p>
      {canWrite && (
        <div className="flex flex-wrap gap-2 items-end" data-testid="std-election-form">
          <select value={el.key} onChange={(e) => setEl({ ...el, key: e.target.value, value: '' })} className={inputCls} data-testid="std-el-key">
            <option value="">الاختيار</option>
            {Object.entries(elKeys).map(([k, d]) => <option key={k} value={k}>{d.labelAr} ({d.standardRef})</option>)}
          </select>
          <select value={el.value} onChange={(e) => setEl({ ...el, value: e.target.value })} className={inputCls} data-testid="std-el-value">
            <option value="">القيمة</option>
            {Object.entries(elKeys[el.key]?.values || {}).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <input type="date" value={el.from} onChange={(e) => setEl({ ...el, from: e.target.value })} className={inputCls} data-testid="std-el-from" />
          <input value={el.note} onChange={(e) => setEl({ ...el, note: e.target.value })} placeholder="ملاحظة" className={inputCls} />
          <button onClick={saveElection} disabled={!el.key || !el.value || !el.from} className={btnCls} data-testid="std-el-save">حفظ الاختيار</button>
        </div>
      )}
      <table className="w-full text-xs text-slate-300" data-testid="std-elections">
        <thead><tr className="text-slate-500"><th className="text-right">من تاريخ</th><th className="text-right">الاختيار</th><th className="text-right">القيمة</th><th className="text-right">المعيار</th><th className="text-right">ملاحظة</th></tr></thead>
        <tbody>
          {elections.length === 0 && <tr><td colSpan={5} className="text-slate-500">لم تُسجَّل اختيارات بعد</td></tr>}
          {elections.map((x) => <tr key={x.id} data-testid="std-election-row"><td>{x.validFrom}</td><td>{elKeys[x.electionKey]?.labelAr || x.electionKey}</td><td>{elKeys[x.electionKey]?.values[x.electionValue] || x.electionValue}</td><td>{x.standardRef}</td><td>{x.note || ''}</td></tr>)}
        </tbody>
      </table>
      <h4 className="text-sm font-bold text-white">كتالوج السياسات (إصدارات بتواريخ سريان)</h4>
      <table className="w-full text-xs text-slate-300" data-testid="std-policies">
        <thead><tr className="text-slate-500"><th className="text-right">المفتاح</th><th className="text-right">المعيار</th><th className="text-right">الإطار</th><th className="text-right">إصدار</th><th className="text-right">من</th><th className="text-right">إلى</th><th className="text-right">الحالة</th><th className="text-right">حالة التوثيق</th><th className="text-right">المصدر</th></tr></thead>
        <tbody>
          {policies.length === 0 && <tr><td colSpan={9} className="text-slate-500">لا توجد سياسات مسجلة بعد</td></tr>}
          {policies.map((p) => (
            <tr key={p.id} data-testid="std-policy-row"><td>{p.policyKey}</td><td>{p.value?.title || p.standardRef}</td><td>{p.frameworkCode}{p.countryCode ? ` / ${p.countryCode}` : ''}</td><td>{p.version}</td><td>{p.validFrom || 'غير محدد'}{p.value?.legalInForceDate && <div className="text-amber-300" data-testid="std-legal-date">تاريخ النفاذ القانوني (ليس تاريخ تطبيق المعيار): {p.value.legalInForceDate}{p.value.legalInForceSource ? ` — ${p.value.legalInForceSource}` : ''}</div>}</td><td>{p.validTo || '-'}</td><td data-testid="std-policy-status">{STATUS_AR[p.status] || p.status}</td><td data-testid="std-policy-verif">{VERIF_AR[p.value?.verificationStatus || ''] || (p.sourceVerified ? 'موثق' : 'غير موثق')}</td><td>{p.sourceReference ? <a href={p.sourceReference} target="_blank" rel="noreferrer" className="text-indigo-300 underline">رابط</a> : '-'}</td></tr>
          ))}
        </tbody>
      </table>
      <div className="text-xs text-slate-400 flex items-center gap-3" data-testid="std-policy-count">
        <span>المعروض {policies.length} من {total}</span>
        {policies.length < total && <button onClick={() => loadCatalog(policies.length)} className={btnCls} data-testid="std-policy-more">عرض المزيد</button>}
      </div>
      {isPlatformAdmin && (
        <div className="flex flex-wrap gap-2 items-end" data-testid="std-policy-form">
          <input value={pol.policyKey} onChange={(e) => setPol({ ...pol, policyKey: e.target.value })} placeholder="مفتاح السياسة" className={inputCls} data-testid="std-pol-key" />
          <select value={pol.frameworkCode} onChange={(e) => setPol({ ...pol, frameworkCode: e.target.value })} className={inputCls} data-testid="std-pol-fw">
            <option value="">الإطار</option>{fws.map((f) => <option key={f.code} value={f.code}>{f.code}</option>)}
          </select>
          <input value={pol.countryCode} onChange={(e) => setPol({ ...pol, countryCode: e.target.value.toUpperCase() })} maxLength={2} placeholder="دولة (اختياري)" className={inputCls + ' w-24'} />
          <input value={pol.standardRef} onChange={(e) => setPol({ ...pol, standardRef: e.target.value })} placeholder="المعيار مثل IAS 2" className={inputCls} data-testid="std-pol-ref" />
          <input type="date" value={pol.validFrom} onChange={(e) => setPol({ ...pol, validFrom: e.target.value })} className={inputCls} data-testid="std-pol-from" />
          <input value={pol.sourceReference} onChange={(e) => setPol({ ...pol, sourceReference: e.target.value })} placeholder="مرجع المصدر الرسمي" className={inputCls} />
          <label className="text-xs text-slate-300 flex items-center gap-1"><input type="checkbox" checked={pol.verified} onChange={(e) => setPol({ ...pol, verified: e.target.checked })} />تمت مراجعة المصدر</label>
          <button onClick={savePolicy} disabled={!pol.policyKey || !pol.frameworkCode || !pol.standardRef || !pol.validFrom} className={btnCls} data-testid="std-pol-save">إضافة إصدار</button>
        </div>
      )}
    </div>
  );
}
