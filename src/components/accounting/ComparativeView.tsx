import React from 'react';

const BASIS: Record<string, string> = {
  previous_calendar_months: 'نفس عدد الأشهر الكاملة السابقة مباشرة',
  same_length_before: 'نفس عدد الأيام السابقة مباشرة',
  one_year_before: 'نفس اليوم قبل سنة',
  custom: 'فترة حددها المستخدم',
};

function Section({ title, sec }: { title: string; sec: any }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="font-bold text-slate-200">{title}</div>
      <table className="w-full text-right text-sm"><thead><tr className="text-slate-400"><th>الحساب</th><th>الحالي</th><th>السابق</th><th>الفرق</th></tr></thead>
        <tbody>
          {sec.rows.length === 0 && <tr><td colSpan={4} className="py-2 text-center text-slate-400">لا توجد أرصدة</td></tr>}
          {sec.rows.map((r: any) => <tr key={r.accountId} className="border-t border-slate-800 text-slate-200"><td>{r.accountCode} {r.accountNameAr}</td><td className="font-mono">{r.current}</td><td className="font-mono">{r.prior}</td><td className="font-mono">{r.change}</td></tr>)}
          <tr className="border-t border-slate-700 font-bold text-white"><td>الإجمالي</td><td className="font-mono">{sec.totalCurrent}</td><td className="font-mono">{sec.totalPrior}</td><td className="font-mono">{sec.totalChange}</td></tr>
        </tbody></table>
    </div>
  );
}

/** Side-by-side current and prior period for the income statement or balance sheet. Figures come from the same reports as the single-period views. */
export function ComparativeView({ kind, data }: { kind: 'income' | 'balance'; data: any }) {
  if (!data) return null;
  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-col gap-4" data-testid="comparative">
      <div className="text-slate-300 text-sm">
        {kind === 'income'
          ? <>الفترة الحالية {data.current.fromDate} إلى {data.current.toDate} مقابل {data.prior.fromDate} إلى {data.prior.toDate} ({BASIS[data.priorBasis] || ''})</>
          : <>الميزانية في {data.asOfDate} مقابل {data.priorAsOfDate} ({BASIS[data.priorBasis] || ''})</>}
      </div>
      {kind === 'income' ? (
        <>
          <Section title="الإيرادات" sec={data.revenue} />
          <Section title="المصروفات" sec={data.expenses} />
          <div className="flex justify-between font-bold text-white border-t border-slate-700 pt-2"><span>صافي الدخل</span><span className="font-mono">{data.netIncome.current} / {data.netIncome.prior} / {data.netIncome.change}</span></div>
        </>
      ) : (
        <>
          <Section title="الأصول" sec={data.assets} />
          <Section title="الالتزامات" sec={data.liabilities} />
          <Section title="حقوق الملكية" sec={data.equity} />
        </>
      )}
    </div>
  );
}
