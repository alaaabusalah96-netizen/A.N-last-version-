import React, { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/apiClient.js';

// Optional branch picker for new documents. Empty means "follow the warehouse / source document".
export function BranchSelect({ companyId, value, onChange }: { companyId: string; value: string; onChange: (v: string) => void }) {
  const [branches, setBranches] = useState<{ id: string; code: string; nameAr: string }[]>([]);
  useEffect(() => {
    if (!companyId) { setBranches([]); return; }
    let live = true;
    apiFetch(`/api/accounting/journals/org-units?companyId=${encodeURIComponent(companyId)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!live) return;
        const list = (d?.units || d?.orgUnits || []) as Array<{ id: string; code: string; nameAr: string; unitType?: string; isActive?: boolean }>;
        setBranches(list.filter((u) => u.isActive !== false && u.unitType !== 'cost_center'));
      })
      .catch(() => { if (live) setBranches([]); });
    return () => { live = false; };
  }, [companyId]);
  useEffect(() => { onChange(''); }, [companyId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-300">
      <span className="text-slate-400 whitespace-nowrap">فرع المستندات الجديدة</span>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="bg-transparent text-white focus:outline-none cursor-pointer" data-testid="doc-branch-select">
        <option value="" className="bg-slate-900 text-white">حسب المستودع / المستند الأصل</option>
        {branches.map((b) => (
          <option key={b.id} value={b.id} className="bg-slate-900 text-white">{b.nameAr} ({b.code})</option>
        ))}
      </select>
    </div>
  );
}

// Labeled branch field for a document form. Empty means "use the page branch / follow the warehouse or source document".
export function BranchField({ companyId, value, onChange, emptyLabel }: { companyId: string; value: string; onChange: (v: string) => void; emptyLabel?: string }) {
  const [branches, setBranches] = useState<{ id: string; code: string; nameAr: string }[]>([]);
  useEffect(() => {
    if (!companyId) { setBranches([]); return; }
    let live = true;
    apiFetch(`/api/accounting/journals/org-units?companyId=${encodeURIComponent(companyId)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!live) return;
        const list = (d?.units || d?.orgUnits || []) as Array<{ id: string; code: string; nameAr: string; unitType?: string; isActive?: boolean }>;
        setBranches(list.filter((u) => u.isActive !== false && u.unitType !== 'cost_center'));
      })
      .catch(() => { if (live) setBranches([]); });
    return () => { live = false; };
  }, [companyId]);
  return (
    <div>
      <label className="block text-xs font-semibold text-slate-300 mb-1">الوحدة التنظيمية (الفرع)</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid="doc-branch-field"
        className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none cursor-pointer"
      >
        <option value="">{emptyLabel || 'حسب الفرع المحدد أعلى الصفحة / المستند الأصل'}</option>
        {branches.map((b) => (
          <option key={b.id} value={b.id}>{b.nameAr} ({b.code})</option>
        ))}
      </select>
    </div>
  );
}
