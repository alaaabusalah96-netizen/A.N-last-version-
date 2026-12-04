import { ModalError } from './ModalError.js';
import { normalizeNumericInput } from '../../lib/numberInput.js';
import { validateCustodyRequest } from './custodyRequestValidation.js';
import React, { useState, useEffect, useCallback } from 'react';
import {
  Wallet,
  Landmark,
  Receipt,
  Users,
  Plus,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  X,
  Building2,
  Edit3,
  Power,
  Eye,
  FileText,
  ArrowLeftRight,
} from 'lucide-react';
import { apiFetch } from '../../lib/apiClient.js';
import { docNo } from '../../lib/docNo.js';
import { CustodyStatementPanel } from './CustodyStatementPanel.js';
import { CustodyShortageAgeingPanel } from './CustodyShortageAgeingPanel.js';
import { CustodyLimitPanel } from './CustodyLimitPanel.js';
import { AccountOption, usableAccounts } from '../../lib/accountRules.js';
import { getLocalTodayDateString } from '../../lib/calendarDate.js';
import { resolveCompanySelection, readStoredCompanyId, isCompanyConfirmed, writeStoredCompanyId } from '../../lib/companySelection.js';

interface Company {
  id: string;
  code: string;
  nameAr: string;
}

interface CashRegister {
  id: string;
  companyId: string;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  glAccountId: string;
  glAccountCode?: string | null;
  glAccountNameAr?: string | null;
  openingBalance: number;
  isActive: boolean;
  memo?: string | null;
  createdAt: string;
}

interface RegisterBalance {
  registerId: string;
  openingBalance: number;
  totalIn: number;
  totalOut: number;
  currentBalance: number;
}

type CustodyStatus = 'pending' | 'approved' | 'rejected' | 'open' | 'settled' | 'cancelled';

interface CustodyRecord {
  id: string;
  companyId: string;
  custodyNo: string | null;
  employeeUserId: string;
  employeeUsername?: string | null;
  registerId: string;
  orgUnitId?: string | null;
  registerCode?: string | null;
  registerNameAr?: string | null;
  amount: number;
  purpose: string;
  status: CustodyStatus;
  requestDate: string;
  requestedBy: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  rejectedBy: string | null;
  rejectedAt: string | null;
  rejectReason: string | null;
  disbursedBy: string | null;
  disbursedAt: string | null;
  settledBy: string | null;
  settledAt: string | null;
  disburseJournalEntryId: string | null;
  disburseJournalEntryNo?: string | null;
  settleJournalEntryId: string | null;
  settleJournalEntryNo?: string | null;
  settledExpenseTotal: number | null;
  settledCashReturn: number | null;
  memo: string | null;
  createdAt: string;
}

interface CustodyMovement {
  id: string;
  custodyId: string;
  registerId: string;
  movementType: 'disburse' | 'topup' | 'settle_expense' | 'settle_return' | 'reverse' | 'shortage_repay';
  direction: 'out' | 'in' | 'none';
  amount: number;
  expenseAccountId: string | null;
  expenseAccountCode?: string | null;
  expenseAccountNameAr?: string | null;
  journalEntryId: string | null;
  journalEntryNo?: string | null;
  memo: string | null;
  createdBy: string | null;
  createdAt: string;
}

interface CustodyEmployeeOption {
  userId: string;
  username: string;
  role: string;
  roleId?: string | null;
}

interface OpenCustodyEmployeeSummary {
  employeeUserId: string;
  employeeUsername: string;
  openCount: number;
  totalAmount: number;
}

type VoucherKind = 'receipt' | 'payment';
type VoucherStatus = 'draft' | 'posted' | 'cancelled';

interface CashVoucherItem {
  id: string;
  companyId: string;
  kind: VoucherKind;
  voucherNo: string | null;
  registerId: string;
  registerCode?: string | null;
  registerNameAr?: string | null;
  voucherDate: string;
  amount: number;
  contraAccountId: string;
  linesCount?: number;
  contraAccountCode?: string | null;
  contraAccountNameAr?: string | null;
  status: VoucherStatus;
  memo: string | null;
  reference: string | null;
  journalEntryId: string | null;
  journalEntryNo?: string | null;
  createdAt: string;
}

interface RegisterMovementReportRow {
  id: string;
  sourceType: string;
  movementLabelAr: string;
  movementDate: string;
  inAmount: number;
  outAmount: number;
  reference: string;
  actorUsername: string;
  journalEntryId: string | null;
  journalEntryNo: string;
  memo: string | null;
}

interface RegisterMovementReportData {
  registerId: string;
  registerCode: string;
  registerNameAr: string;
  openingBalance: number;
  totalIn: number;
  totalOut: number;
  closingBalance: number;
  rows: RegisterMovementReportRow[];
}

interface EmployeeCustodyMovementItem {
  id: string;
  custodyId: string;
  custodyNo: string;
  custodyStatus: string;
  registerCode: string;
  registerNameAr: string;
  movementType: string;
  movementLabelAr: string;
  direction: string;
  amount: number;
  expenseAccountCode: string | null;
  expenseAccountNameAr: string | null;
  journalEntryNo: string;
  memo: string | null;
  createdAt: string;
}

export interface CashCustodyWorkspaceProps {
  userRole: string;
  permissions: string[];
}

const MAX_VOUCHER_LINES = 100;

// مجموع المبالغ المُدخلة للعرض فقط (الخادم يحسب المبلغ المعتمد)
function sumEnteredLines(lines: Array<{ amount: string }>): string {
  let cents = 0;
  for (const l of lines) cents += Math.round((Number(l.amount) || 0) * 100);
  return (cents / 100).toFixed(2);
}

type CashTabKey = 'registers' | 'custodies' | 'open_balances' | 'vouchers' | 'register_movements';

const TABS: Array<{
  key: CashTabKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'registers', label: 'الصناديق', icon: Landmark },
  { key: 'custodies', label: 'العهد', icon: Receipt },
  { key: 'open_balances', label: 'أرصدة العهد المفتوحة', icon: Users },
  { key: 'vouchers', label: 'سندات', icon: FileText },
  { key: 'register_movements', label: 'حركة صندوق', icon: ArrowLeftRight },
];

const VOUCHER_STATUS_LABELS: Record<VoucherStatus, string> = {
  draft: 'مسودة',
  posted: 'مرحّل',
  cancelled: 'ملغى',
};

const VOUCHER_STATUS_STYLES: Record<VoucherStatus, string> = {
  draft: 'text-amber-300',
  posted: 'text-emerald-300',
  cancelled: 'text-slate-400',
};

const CUSTODY_STATUS_LABELS: Record<CustodyStatus, string> = {
  pending: 'قيد الانتظار',
  approved: 'معتمدة',
  rejected: 'مرفوضة',
  open: 'مفتوحة',
  settled: 'مسوّاة',
  cancelled: 'ملغاة',
};

const CUSTODY_STATUS_STYLES: Record<CustodyStatus, string> = {
  pending: 'text-amber-300',
  approved: 'text-sky-300',
  rejected: 'text-rose-300',
  open: 'text-indigo-300',
  settled: 'text-emerald-300',
  cancelled: 'text-slate-400',
};

const MOVEMENT_TYPE_LABELS: Record<CustodyMovement['movementType'], string> = {
  disburse: 'صرف عهدة',
  topup: 'تعزيز عهدة',
  shortage_repay: 'سداد عجز عهدة',
  settle_expense: 'تسوية مصروف',
  settle_return: 'مرتجع نقدي',
  reverse: 'عكس حركة',
};

const DIRECTION_LABELS: Record<CustodyMovement['direction'], string> = {
  out: 'منصرف (out)',
  in: 'وارد (in)',
  none: 'قيد مصروف (none)',
};

function toCents(val: number | string): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

export function CashCustodyWorkspace({ userRole, permissions }: CashCustodyWorkspaceProps) {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
  // Persist the choice so a remount or reload keeps the same company instead of guessing one.
  useEffect(() => {
    if (isCompanyConfirmed(companies, selectedCompanyId)) writeStoredCompanyId(selectedCompanyId, undefined, 'an.cash.selectedCompanyId');
  }, [companies, selectedCompanyId]);
  const [activeTab, setActiveTab] = useState<CashTabKey>('registers');

  const [registers, setRegisters] = useState<CashRegister[]>([]);
  const [balancesByRegisterId, setBalancesByRegisterId] = useState<Record<string, RegisterBalance>>({});
  const [custodies, setCustodies] = useState<CustodyRecord[]>([]);
  const [employees, setEmployees] = useState<CustodyEmployeeOption[]>([]);
  const [openSummary, setOpenSummary] = useState<OpenCustodyEmployeeSummary[]>([]);
  const [accounts, setAccounts] = useState<AccountOption[]>([]);

  // Custody list filters
  const [filterStatus, setFilterStatus] = useState<string>('');
  const [filterEmployeeId, setFilterEmployeeId] = useState<string>('');
  const [filterRegisterId, setFilterRegisterId] = useState<string>('');
  const [filterFrom, setFilterFrom] = useState<string>('');
  const [filterTo, setFilterTo] = useState<string>('');

  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Register Modals
  const [showCreateRegisterModal, setShowCreateRegisterModal] = useState(false);
  const [regCode, setRegCode] = useState('');
  const [regNameAr, setRegNameAr] = useState('');
  const [regNameEn, setRegNameEn] = useState('');
  const [regGlAccountId, setRegGlAccountId] = useState('');
  const [regOpeningBalance, setRegOpeningBalance] = useState('0');
  const [regMemo, setRegMemo] = useState('');

  const [editingRegister, setEditingRegister] = useState<CashRegister | null>(null);
  const [editRegNameAr, setEditRegNameAr] = useState('');
  const [editRegNameEn, setEditRegNameEn] = useState('');
  const [editRegMemo, setEditRegMemo] = useState('');
  const [editRegIsActive, setEditRegIsActive] = useState(true);

  // Request Custody Modal
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [reqEmployeeUserId, setReqEmployeeUserId] = useState('');
  const [reqRegisterId, setReqRegisterId] = useState('');
  const [reqOrgUnitId, setReqOrgUnitId] = useState('');
  const [orgUnits, setOrgUnits] = useState<{ id: string; code: string; nameAr: string }[]>([]);
  useEffect(() => {
    let alive = true;
    setOrgUnits([]);
    if (!selectedCompanyId) return;
    (async () => {
      try {
        const r = await apiFetch(`/api/cash/org-units?companyId=${encodeURIComponent(selectedCompanyId)}`);
        if (!r.ok) return;
        const d = await r.json().catch(() => ({}));
        if (alive) setOrgUnits(((d.units || d.orgUnits || []) as any[]).filter((u) => u.isActive !== false));
      } catch { /* units are optional for display */ }
    })();
    return () => { alive = false; };
  }, [selectedCompanyId]);
  const unitLabel = (id?: string | null) => { const u = orgUnits.find((x) => x.id === id); return u ? `${u.nameAr} (${u.code})` : ''; };
  const [reqAmount, setReqAmount] = useState('');
  const [reqPurpose, setReqPurpose] = useState('');
  const [reqDate, setReqDate] = useState(() => getLocalTodayDateString());
  const [reqMemo, setReqMemo] = useState('');

  // Reject Modal
  const [rejectTarget, setRejectTarget] = useState<CustodyRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // Settle Modal
  const [settleTarget, setSettleTarget] = useState<CustodyRecord | null>(null);
  const [settleLines, setSettleLines] = useState<Array<{ expenseAccountId: string; amount: string; memo: string }>>([
    { expenseAccountId: '', amount: '', memo: '' },
  ]);
  const [settleCashReturn, setSettleCashReturn] = useState('0');
  const [settleMemo, setSettleMemo] = useState('');

  // Detail & Movements Drawer/Modal
  const [detailCustody, setDetailCustody] = useState<CustodyRecord | null>(null);
  const [detailMovements, setDetailMovements] = useState<CustodyMovement[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Vouchers state (سندات قبض / سندات صرف)
  const [voucherKindToggle, setVoucherKindToggle] = useState<VoucherKind>('receipt');
  const [receiptVouchers, setReceiptVouchers] = useState<CashVoucherItem[]>([]);
  const [paymentVouchers, setPaymentVouchers] = useState<CashVoucherItem[]>([]);
  const [voucherInlineError, setVoucherInlineError] = useState<string | null>(null);

  const [showCreateVoucherModal, setShowCreateVoucherModal] = useState(false);
  const [vchKind, setVchKind] = useState<VoucherKind>('receipt');
  const [vchDate, setVchDate] = useState(() => getLocalTodayDateString());
  const [vchRegisterId, setVchRegisterId] = useState('');
  const [vchLines, setVchLines] = useState<Array<{ accountId: string; amount: string; memo: string }>>([{ accountId: '', amount: '', memo: '' }]);
  const [vchReference, setVchReference] = useState('');
  const [vchMemo, setVchMemo] = useState('');
  const [vchModalError, setVchModalError] = useState<string | null>(null);

  // Register Movements Report state (حركة صندوق)
  const [movRegisterId, setMovRegisterId] = useState('');
  const [movFrom, setMovFrom] = useState('');
  const [movTo, setMovTo] = useState('');
  const [movReport, setMovReport] = useState<RegisterMovementReportData | null>(null);
  const [loadingMovReport, setLoadingMovReport] = useState(false);

  // Employee Custody Detail Modal (تفصيل الموظف)
  const [empDetailTarget, setEmpDetailTarget] = useState<OpenCustodyEmployeeSummary | null>(null);
  const [empDetailRows, setEmpDetailRows] = useState<EmployeeCustodyMovementItem[]>([]);
  const [loadingEmpDetail, setLoadingEmpDetail] = useState(false);

  // WP-6: fail-open للعرض فقط عند غياب القائمة؛ الحكم النهائي للخادم
  const can = useCallback(
    (perm: string): boolean => {
      if (userRole === 'platform_admin') return true;
      if (permissions.length === 0) return true;
      return permissions.includes(perm);
    },
    [userRole, permissions]
  );

  // Load companies on mount (PurchasingWorkspace pattern)
  useEffect(() => {
    let mounted = true;
    async function loadCompanies() {
      try {
        const res = await apiFetch('/api/companies');
        if (!res.ok) return;
        const data = await res.json();
        if (!mounted) return;
        const list: Company[] = data.companies || [];
        setCompanies(list);
        // Restore the company the user picked earlier; never guess one (a guessed company means wrong-tenant writes).
        setSelectedCompanyId((prev) => prev || resolveCompanySelection(list, readStoredCompanyId(undefined, 'an.cash.selectedCompanyId')));
      } catch {
        // handled cleanly
      }
    }
    loadCompanies();
    return () => {
      mounted = false;
    };
  }, []);

  const loadData = useCallback(async () => {
    if (!selectedCompanyId) return;
    setLoading(true);
    setError(null);

    try {
      const custodyParams = new URLSearchParams({ companyId: selectedCompanyId });
      if (filterStatus) custodyParams.set('status', filterStatus);
      if (filterEmployeeId) custodyParams.set('employeeUserId', filterEmployeeId);
      if (filterRegisterId) custodyParams.set('registerId', filterRegisterId);
      if (filterFrom) custodyParams.set('from', filterFrom);
      if (filterTo) custodyParams.set('to', filterTo);

      const reqs: Promise<Response>[] = [
        apiFetch(`/api/cash/registers?companyId=${encodeURIComponent(selectedCompanyId)}`),
        apiFetch(`/api/cash/custodies?${custodyParams.toString()}`),
        apiFetch(`/api/cash/reports/open-custodies?companyId=${encodeURIComponent(selectedCompanyId)}`),
        apiFetch(`/api/cash/accounts?companyId=${encodeURIComponent(selectedCompanyId)}`),
        apiFetch(`/api/cash/receipt-vouchers?companyId=${encodeURIComponent(selectedCompanyId)}`),
        apiFetch(`/api/cash/payment-vouchers?companyId=${encodeURIComponent(selectedCompanyId)}`),
      ];

      if (can('custody:request')) {
        reqs.push(apiFetch(`/api/cash/custodies/employees?companyId=${encodeURIComponent(selectedCompanyId)}`));
      }

      const [regRes, cusRes, openRes, accRes, rcvRes, payRes, empRes] = await Promise.all(reqs);

      if (!regRes.ok) {
        const errBody = await regRes.json().catch(() => ({}));
        throw new Error(errBody.message || errBody.error || 'تعذر تحميل قائمة الصناديق');
      }

      const regBody = await regRes.json();
      const loadedRegisters: CashRegister[] = regBody.registers || [];
      setRegisters(loadedRegisters);
      if (loadedRegisters.length > 0 && !movRegisterId) {
        setMovRegisterId(loadedRegisters[0].id);
      }

      // Fetch balances directly from server API per register (never calculated client-side)
      const balancePairs = await Promise.all(
        loadedRegisters.map(async (r) => {
          try {
            const bRes = await apiFetch(
              `/api/cash/registers/${r.id}/balance?companyId=${encodeURIComponent(selectedCompanyId)}`
            );
            if (!bRes.ok) return null;
            const bData = await bRes.json();
            return [r.id, bData.balance as RegisterBalance] as const;
          } catch {
            return null;
          }
        })
      );
      const nextBalances: Record<string, RegisterBalance> = {};
      for (const pair of balancePairs) {
        if (pair && pair[1]) {
          nextBalances[pair[0]] = pair[1];
        }
      }
      setBalancesByRegisterId(nextBalances);

      if (cusRes.ok) {
        const cusBody = await cusRes.json();
        setCustodies(cusBody.custodies || []);
      } else {
        const errBody = await cusRes.json().catch(() => ({}));
        throw new Error(errBody.message || errBody.error || 'تعذر تحميل قائمة العهد');
      }

      if (openRes.ok) {
        const openBody = await openRes.json();
        setOpenSummary(openBody.summary || []);
      }

      if (accRes.ok) {
        const accBody = await accRes.json();
        setAccounts(accBody.accounts || []);
      }

      if (rcvRes.ok) {
        const rcvBody = await rcvRes.json();
        setReceiptVouchers(rcvBody.vouchers || []);
      }

      if (payRes.ok) {
        const payBody = await payRes.json();
        setPaymentVouchers(payBody.vouchers || []);
      }

      if (empRes && empRes.ok) {
        const empBody = await empRes.json();
        setEmployees(empBody.employees || []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطأ أثناء تحميل بيانات الخزينة والعهد');
    } finally {
      setLoading(false);
    }
  }, [selectedCompanyId, filterStatus, filterEmployeeId, filterRegisterId, filterFrom, filterTo, can, movRegisterId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleCreateRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!can('cash:write')) return;
    setActionLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch('/api/cash/registers', {
        method: 'POST',
        body: JSON.stringify({
          companyId: selectedCompanyId,
          code: regCode.trim(),
          nameAr: regNameAr.trim(),
          nameEn: regNameEn.trim() || undefined,
          glAccountId: regGlAccountId,
          openingBalance: Number(regOpeningBalance || 0),
          memo: regMemo.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'تعذر إنشاء الصندوق');

      setSuccess(`تم إنشاء الصندوق (${data.register?.nameAr || regNameAr}) بنجاح`);
      setShowCreateRegisterModal(false);
      setRegCode('');
      setRegNameAr('');
      setRegNameEn('');
      setRegGlAccountId('');
      setRegOpeningBalance('0');
      setRegMemo('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء إنشاء الصندوق');
    } finally {
      setActionLoading(false);
    }
  };

  const handleOpenEditRegister = (reg: CashRegister) => {
    setEditingRegister(reg);
    setEditRegNameAr(reg.nameAr);
    setEditRegNameEn(reg.nameEn || '');
    setEditRegMemo(reg.memo || '');
    setEditRegIsActive(reg.isActive);
  };

  const handleUpdateRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRegister || !can('cash:write')) return;
    setActionLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch(`/api/cash/registers/${editingRegister.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          companyId: selectedCompanyId,
          nameAr: editRegNameAr.trim(),
          nameEn: editRegNameEn.trim() || null,
          memo: editRegMemo.trim() || null,
          isActive: editRegIsActive,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'تعذر تعديل الصندوق');

      setSuccess(`تم تحديث الصندوق (${data.register?.nameAr || editRegNameAr}) بنجاح`);
      setEditingRegister(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء تعديل الصندوق');
    } finally {
      setActionLoading(false);
    }
  };

  const handleDeactivateRegister = async (reg: CashRegister) => {
    if (!can('cash:write')) return;
    setActionLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch(`/api/cash/registers/${reg.id}/deactivate`, {
        method: 'POST',
        body: JSON.stringify({ companyId: selectedCompanyId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'تعذر تعطيل الصندوق');

      setSuccess(`تم تعطيل الصندوق (${reg.nameAr}) بنجاح`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء تعطيل الصندوق');
    } finally {
      setActionLoading(false);
    }
  };

  const handleRequestCustody = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!can('custody:request')) return;
    const requestProblem = validateCustodyRequest({
      employeeUserId: reqEmployeeUserId,
      registerId: reqRegisterId,
      amount: reqAmount,
      purpose: reqPurpose,
    });
    if (requestProblem) {
      setSuccess(null);
      setError(requestProblem);
      return;
    }
    setActionLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch('/api/cash/custodies', {
        method: 'POST',
        body: JSON.stringify({
          companyId: selectedCompanyId,
          employeeUserId: reqEmployeeUserId,
          registerId: reqRegisterId,
          orgUnitId: reqOrgUnitId || undefined,
          amount: Number(reqAmount),
          purpose: reqPurpose.trim(),
          requestDate: reqDate || undefined,
          memo: reqMemo.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'تعذر تقديم طلب العهدة');

      setSuccess(`تم تسجيل طلب العهدة (${data.custody?.custodyNo || ''}) بنجاح`);
      setShowRequestModal(false);
      setReqEmployeeUserId('');
      setReqRegisterId('');
      setReqOrgUnitId('');
      setReqAmount('');
      setReqPurpose('');
      setReqMemo('');
      setActiveTab('custodies');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء تقديم طلب العهدة');
    } finally {
      setActionLoading(false);
    }
  };

  const handleCustodyAction = async (
    custody: CustodyRecord,
    action: 'approve' | 'disburse' | 'cancel',
    extraBody?: Record<string, unknown>
  ) => {
    setActionLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch(`/api/cash/custodies/${custody.id}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ companyId: selectedCompanyId, ...(extraBody || {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'تعذر تنفيذ العملية على العهدة');

      const label = data.custody?.custodyNo || docNo(custody.custodyNo);
      const verb = action === 'approve' ? 'اعتماد' : action === 'disburse' ? 'صرف' : 'إلغاء';
      setSuccess(`تم ${verb} العهدة (${label}) بنجاح`);
      await loadData();
      if (detailCustody?.id === custody.id && data.custody) {
        setDetailCustody(data.custody);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء تحديث العهدة');
    } finally {
      setActionLoading(false);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setActionLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch(`/api/cash/custodies/${rejectTarget.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({
          companyId: selectedCompanyId,
          reason: rejectReason.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'تعذر رفض العهدة');

      setSuccess(`تم رفض العهدة (${rejectTarget.custodyNo || ''}) بنجاح`);
      setRejectTarget(null);
      setRejectReason('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء رفض العهدة');
    } finally {
      setActionLoading(false);
    }
  };

  const openSettleModal = (custody: CustodyRecord) => {
    setSettleTarget(custody);
    setSettleLines([{ expenseAccountId: '', amount: '', memo: '' }]);
    setSettleCashReturn('0');
    setSettleMemo('');
  };

  // Display counter only (in integer cents, no Array.reduce used). Authoritative enforcement stays on the server.
  let settleAllocatedCents = toCents(settleCashReturn || '0');
  for (const line of settleLines) {
    settleAllocatedCents += toCents(line.amount || '0');
  }
  const settleTargetCents = settleTarget ? toCents(settleTarget.amount) : 0;
  const settleDiffCents = settleTargetCents - settleAllocatedCents;

  const handleSettleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settleTarget || !can('custody:settle')) return;
    setActionLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const payloadLines = settleLines
        .filter((l) => l.expenseAccountId !== '' || Number(l.amount) > 0)
        .map((l) => ({
          expenseAccountId: l.expenseAccountId,
          amount: Number(l.amount || 0),
          memo: l.memo.trim() || undefined,
        }));

      const res = await apiFetch(`/api/cash/custodies/${settleTarget.id}/settle`, {
        method: 'POST',
        body: JSON.stringify({
          companyId: selectedCompanyId,
          lines: payloadLines,
          cashReturn: Number(settleCashReturn || 0),
          memo: settleMemo.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'تعذر تسوية العهدة');

      setSuccess(`تمت تسوية العهدة (${data.custody?.custodyNo || settleTarget.custodyNo || ''}) بنجاح`);
      setSettleTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء تسوية العهدة');
    } finally {
      setActionLoading(false);
    }
  };

  const openCustodyDetail = async (custody: CustodyRecord) => {
    setDetailCustody(custody);
    setDetailMovements([]);
    setLoadingDetail(true);
    try {
      const [detailRes, movRes] = await Promise.all([
        apiFetch(`/api/cash/custodies/${custody.id}?companyId=${encodeURIComponent(selectedCompanyId)}`),
        apiFetch(`/api/cash/custodies/${custody.id}/movements?companyId=${encodeURIComponent(selectedCompanyId)}`),
      ]);
      if (detailRes.ok) {
        const d = await detailRes.json();
        if (d.custody) setDetailCustody(d.custody);
      }
      if (movRes.ok) {
        const m = await movRes.json();
        setDetailMovements(m.movements || []);
      }
    } catch {
      // keep drawer open with current summary
    } finally {
      setLoadingDetail(false);
    }
  };

  const registerGlOptions = usableAccounts(accounts, 'cash_register_gl_account');
  const expenseAccountOptions = usableAccounts(accounts, 'custody_expense_account');
  const selectedVoucherRegister = registers.find((r) => r.id === vchRegisterId);
  const voucherContraOptions = usableAccounts(
    accounts,
    vchKind === 'receipt' ? 'voucher_receipt_contra_account' : 'voucher_payment_contra_account'
  ).filter((a) => !selectedVoucherRegister || a.id !== selectedVoucherRegister.glAccountId);

  const loadRegisterMovements = useCallback(async () => {
    if (!selectedCompanyId || !movRegisterId) {
      setMovReport(null);
      return;
    }
    setLoadingMovReport(true);
    try {
      const qs = new URLSearchParams({
        companyId: selectedCompanyId,
        registerId: movRegisterId,
      });
      if (movFrom) qs.set('from', movFrom);
      if (movTo) qs.set('to', movTo);
      const res = await apiFetch(`/api/cash/reports/register-movements?${qs.toString()}`);
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.message || errBody.error || 'تعذر تحميل تقرير حركة الصندوق');
      }
      const data = await res.json();
      setMovReport(data.report || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل تقرير حركة الصندوق');
    } finally {
      setLoadingMovReport(false);
    }
  }, [selectedCompanyId, movRegisterId, movFrom, movTo]);

  useEffect(() => {
    if (activeTab === 'register_movements') {
      loadRegisterMovements();
    }
  }, [activeTab, loadRegisterMovements]);

  const openNewVoucherModal = () => {
    setVchKind(voucherKindToggle);
    setVchDate(getLocalTodayDateString());
    setVchRegisterId(registers.find((r) => r.isActive)?.id || '');
    setVchLines([{ accountId: '', amount: '', memo: '' }]);
    setVchReference('');
    setVchMemo('');
    setVchModalError(null);
    setShowCreateVoucherModal(true);
  };

  const handleCreateVoucher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!can('cash:write')) return;
    setActionLoading(true);
    setVchModalError(null);
    setVoucherInlineError(null);
    setError(null);
    setSuccess(null);
    try {
      const endpoint = vchKind === 'receipt' ? '/api/cash/receipt-vouchers' : '/api/cash/payment-vouchers';
      const res = await apiFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          companyId: selectedCompanyId,
          registerId: vchRegisterId,
          voucherDate: vchDate || undefined,
          lines: vchLines.map((l) => ({ accountId: l.accountId, amount: Number(l.amount), memo: l.memo.trim() || undefined })),
          reference: vchReference.trim() || undefined,
          memo: vchMemo.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'تعذر حفظ مسودة السند');

      setShowCreateVoucherModal(false);
      setVoucherKindToggle(vchKind);
      setSuccess(`تم حفظ مسودة ${vchKind === 'receipt' ? 'سند القبض' : 'سند الصرف'} بنجاح`);
      await loadData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'حدث خطأ أثناء حفظ السند';
      setVchModalError(msg);
      setError(msg);
    } finally {
      setActionLoading(false);
    }
  };

  const handleVoucherAction = async (voucher: CashVoucherItem, action: 'post' | 'cancel') => {
    if (!can('cash:write')) return;
    setActionLoading(true);
    setVoucherInlineError(null);
    setError(null);
    setSuccess(null);
    try {
      const base = voucher.kind === 'receipt' ? '/api/cash/receipt-vouchers' : '/api/cash/payment-vouchers';
      const res = await apiFetch(`${base}/${voucher.id}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ companyId: selectedCompanyId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'تعذر تنفيذ العملية على السند');

      const vNo = data.voucher?.voucherNo || voucher.voucherNo || '';
      setSuccess(
        action === 'post'
          ? `تم ترحيل السند (${vNo}) وإنشاء القيد المحاسبي (${data.voucher?.journalEntryNo || ''}) بنجاح`
          : `تم إلغاء مسودة السند بنجاح`
      );
      await loadData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'حدث خطأ أثناء تنفيذ العملية على السند';
      setVoucherInlineError(msg);
      setError(msg);
    } finally {
      setActionLoading(false);
    }
  };

  const openEmployeeDetailModal = async (summaryRow: OpenCustodyEmployeeSummary) => {
    setEmpDetailTarget(summaryRow);
    setEmpDetailRows([]);
    setLoadingEmpDetail(true);
    try {
      const res = await apiFetch(
        `/api/cash/reports/custody-by-employee?companyId=${encodeURIComponent(selectedCompanyId)}&employeeUserId=${encodeURIComponent(summaryRow.employeeUserId)}`
      );
      if (res.ok) {
        const data = await res.json();
        setEmpDetailRows(data.movements || []);
      }
    } catch {
      // keep modal open cleanly
    } finally {
      setLoadingEmpDetail(false);
    }
  };

  const displayedVouchers = voucherKindToggle === 'receipt' ? receiptVouchers : paymentVouchers;

  return (
    <div className="flex flex-col gap-6" dir="rtl">
      {/* Header & Company Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-slate-900/90 border border-slate-800 rounded-2xl p-6 shadow-xl">
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shrink-0">
            <Wallet className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-white">الخزينة والعهد النقدية</h3>
            <p className="text-xs text-slate-400">إدارة الصناديق ودورة العهد من الطلب حتى التسوية المحاسبية</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-300">
            <Building2 className="w-4 h-4 text-slate-400" />
            <select
              aria-label="اختيار الشركة"
              value={selectedCompanyId}
              onChange={(e) => setSelectedCompanyId(e.target.value)}
              className="bg-transparent text-white focus:outline-none font-medium cursor-pointer"
            >
              <option value="" className="bg-slate-900 text-white">اختر الشركة</option>
              {companies.map((c) => (
                <option key={c.id} value={c.id} className="bg-slate-900 text-white">
                  {c.nameAr} ({c.code})
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="p-2.5 bg-slate-950 border border-slate-800 hover:border-slate-700 rounded-xl text-slate-300 hover:text-white transition cursor-pointer"
            title="تحديث البيانات"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          {can('cash:write') && (
            <button
              type="button"
              onClick={() => setShowCreateRegisterModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-indigo-600/20 transition cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>صندوق جديد</span>
            </button>
          )}

          {can('custody:request') && (
            <button
              type="button"
              onClick={() => setShowRequestModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-emerald-600/20 transition cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>طلب عهدة</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Alerts */}
      {error && (
        <div role="alert" className="p-4 bg-red-950/40 border border-red-800/60 rounded-xl text-red-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}
      {success && (
        <div role="status" className="p-4 bg-emerald-950/40 border border-emerald-800/60 rounded-xl text-emerald-300 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          <span>{success}</span>
        </div>
      )}

      {/* Extensible Tab Bar (never hidden by permissions) */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-2" role="tablist">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.key)}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
                isActive
                  ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
                  : 'bg-slate-900 text-slate-400 hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab 1: Cash Registers */}
      {activeTab === 'registers' && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                  <th className="py-3.5 px-4">الكود</th>
                  <th className="py-3.5 px-4">الاسم</th>
                  <th className="py-3.5 px-4">حساب النقدية</th>
                  <th className="py-3.5 px-4">الرصيد الحالي</th>
                  <th className="py-3.5 px-4">الحالة</th>
                  <th className="py-3.5 px-4 text-center">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-200">
                {loading && registers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-slate-400">
                      جاري تحميل الصناديق...
                    </td>
                  </tr>
                ) : registers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-slate-400">
                      لا توجد صناديق بعد
                    </td>
                  </tr>
                ) : (
                  registers.map((reg) => {
                    const bal = balancesByRegisterId[reg.id];
                    const linkedAcc = accounts.find((a) => a.id === reg.glAccountId);
                    const glDisplay = reg.glAccountCode
                      ? `${reg.glAccountCode} - ${reg.glAccountNameAr || ''}`
                      : linkedAcc
                      ? `${linkedAcc.code} - ${linkedAcc.nameAr}`
                      : reg.glAccountId;
                    return (
                      <tr key={reg.id} className="hover:bg-slate-800/30 transition">
                        <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-indigo-300">{reg.code}</td>
                        <td className="py-3.5 px-4 font-medium text-white">{reg.nameAr}</td>
                        <td className="py-3.5 px-4 text-slate-300">{glDisplay}</td>
                        <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-emerald-300">
                          {bal ? bal.currentBalance.toFixed(2) : Number(reg.openingBalance).toFixed(2)}
                        </td>
                        <td className="py-3.5 px-4">
                          <span className={reg.isActive ? 'text-emerald-400 font-semibold' : 'text-slate-400'}>
                            {reg.isActive ? 'نشط' : 'معطّل'}
                          </span>
                        </td>
                        <td className="py-3.5 px-4 text-center">
                          {can('cash:write') && (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleOpenEditRegister(reg)}
                                disabled={actionLoading}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-[11px] font-semibold transition cursor-pointer whitespace-nowrap shrink-0"
                              >
                                <Edit3 className="w-3 h-3" />
                                <span>تعديل</span>
                              </button>
                              {reg.isActive && (
                                <button
                                  type="button"
                                  onClick={() => handleDeactivateRegister(reg)}
                                  disabled={actionLoading}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-rose-900/60 hover:bg-rose-800 text-rose-200 rounded-lg text-[11px] font-semibold transition cursor-pointer whitespace-nowrap shrink-0"
                                >
                                  <Power className="w-3 h-3" />
                                  <span>تعطيل</span>
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: Custodies */}
      {activeTab === 'custodies' && (
        <div className="flex flex-col gap-4">
          {/* Filter Bar */}
          <div
            data-testid="custody-filter-bar"
            className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3"
          >
            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">الحالة</label>
              <select
                aria-label="تصفية حسب الحالة"
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
              >
                <option value="">كل الحالات</option>
                <option value="pending">قيد الانتظار</option>
                <option value="approved">معتمدة</option>
                <option value="open">مفتوحة</option>
                <option value="settled">مسوّاة</option>
                <option value="rejected">مرفوضة</option>
                <option value="cancelled">ملغاة</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">الموظف</label>
              <select
                aria-label="تصفية حسب الموظف"
                value={filterEmployeeId}
                onChange={(e) => setFilterEmployeeId(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
              >
                <option value="">كل الموظفين</option>
                {employees.map((emp) => (
                  <option key={emp.userId} value={emp.userId}>
                    {emp.username}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">الصندوق</label>
              <select
                aria-label="تصفية حسب الصندوق"
                value={filterRegisterId}
                onChange={(e) => setFilterRegisterId(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
              >
                <option value="">كل الصناديق</option>
                {registers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.nameAr} ({r.code})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">من تاريخ</label>
              <input
                aria-label="من تاريخ"
                type="date"
                value={filterFrom}
                onChange={(e) => setFilterFrom(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">إلى تاريخ</label>
              <input
                aria-label="إلى تاريخ"
                type="date"
                value={filterTo}
                onChange={(e) => setFilterTo(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          {/* Custodies Table */}
          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead>
                  <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                    <th className="py-3.5 px-4">رقم العهدة</th>
                    <th className="py-3.5 px-4">الموظف</th>
                    <th className="py-3.5 px-4">الصندوق</th>
                    <th className="py-3.5 px-4">الوحدة التنظيمية</th>
                    <th className="py-3.5 px-4">المبلغ</th>
                    <th className="py-3.5 px-4">الحالة</th>
                    <th className="py-3.5 px-4">تاريخ الطلب</th>
                    <th className="py-3.5 px-4 text-center">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-slate-200">
                  {loading && custodies.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-slate-400">
                        جاري تحميل العهد...
                      </td>
                    </tr>
                  ) : custodies.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-slate-400">
                        لا توجد عهد مطابقة للبحث حالياً
                      </td>
                    </tr>
                  ) : (
                    custodies.map((c) => (
                      <tr
                        key={c.id}
                        data-custody-status={c.status}
                        onClick={() => openCustodyDetail(c)}
                        className="hover:bg-slate-800/40 transition cursor-pointer"
                      >
                        <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-indigo-300">
                          <span className="inline-flex items-center gap-1.5">
                            <Eye className="w-3.5 h-3.5 text-slate-400" />
                            <span>{docNo(c.custodyNo)}</span>
                          </span>
                        </td>
                        <td className="py-3.5 px-4 font-medium text-white">{c.employeeUsername || c.employeeUserId}</td>
                        <td className="py-3.5 px-4 text-slate-300">
                          {c.registerCode ? `${c.registerCode} · ${c.registerNameAr || ''}` : c.registerNameAr || c.registerId}
                        </td>
                        <td className="py-3.5 px-4 text-slate-300" data-testid="custody-unit-label">
                          {c.orgUnitId && unitLabel(c.orgUnitId) ? unitLabel(c.orgUnitId) : 'مستوى الشركة'}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-emerald-300">
                          {Number(c.amount).toFixed(2)}
                        </td>
                        <td className={`py-3.5 px-4 font-semibold ${CUSTODY_STATUS_STYLES[c.status]}`}>
                          {CUSTODY_STATUS_LABELS[c.status] || c.status}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-400">{c.requestDate}</td>
                        <td className="py-3.5 px-4 text-center" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center justify-center gap-1.5">
                            {c.status === 'pending' && can('custody:approve') && (
                              <>
                                <button
                                  type="button"
                                  disabled={actionLoading}
                                  onClick={() => handleCustodyAction(c, 'approve')}
                                  className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[11px] font-bold transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                                >
                                  اعتماد
                                </button>
                                <button
                                  type="button"
                                  disabled={actionLoading}
                                  onClick={() => {
                                    setRejectTarget(c);
                                    setRejectReason('');
                                  }}
                                  className="px-2.5 py-1 bg-rose-700 hover:bg-rose-600 text-white rounded-lg text-[11px] font-bold transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                                >
                                  رفض
                                </button>
                              </>
                            )}
                            {c.status === 'pending' && can('custody:request') && (
                              <button
                                type="button"
                                disabled={actionLoading}
                                onClick={() => handleCustodyAction(c, 'cancel')}
                                className="px-2.5 py-1 bg-slate-700 hover:bg-slate-600 text-white rounded-lg text-[11px] font-bold transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                              >
                                إلغاء
                              </button>
                            )}
                            {c.status === 'approved' && can('custody:disburse') && (
                              <button
                                type="button"
                                disabled={actionLoading}
                                onClick={() => handleCustodyAction(c, 'disburse')}
                                className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[11px] font-bold transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                              >
                                صرف
                              </button>
                            )}
                            {c.status === 'approved' && can('custody:approve') && (
                              <button
                                type="button"
                                disabled={actionLoading}
                                onClick={() => handleCustodyAction(c, 'cancel')}
                                className="px-2.5 py-1 bg-slate-700 hover:bg-slate-600 text-white rounded-lg text-[11px] font-bold transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                              >
                                إلغاء
                              </button>
                            )}
                            {c.status === 'open' && can('custody:settle') && (
                              <button
                                type="button"
                                disabled={actionLoading}
                                onClick={() => openSettleModal(c)}
                                className="px-2.5 py-1 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-[11px] font-bold transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                              >
                                تسوية
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: Open Custody Balances by Employee */}
      {activeTab === 'open_balances' && (
        <>
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                  <th className="py-3.5 px-4">الموظف</th>
                  <th className="py-3.5 px-4">عدد العهد</th>
                  <th className="py-3.5 px-4">إجمالي المبلغ</th>
                  <th className="py-3.5 px-4 text-center">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-200">
                {loading && openSummary.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-12 text-center text-slate-400">
                      جاري تحميل أرصدة العهد المفتوحة...
                    </td>
                  </tr>
                ) : openSummary.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-12 text-center text-slate-400">
                      لا توجد عهد مفتوحة على الموظفين حالياً
                    </td>
                  </tr>
                ) : (
                  openSummary.map((row) => (
                    <tr key={row.employeeUserId} className="hover:bg-slate-800/30 transition">
                      <td className="py-3.5 px-4 font-medium text-white">
                        {row.employeeUsername || row.employeeUserId}
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-indigo-300 font-bold">{row.openCount}</td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-emerald-300 font-bold">
                        {Number(row.totalAmount).toFixed(2)}
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        <button
                          type="button"
                          onClick={() => openEmployeeDetailModal(row)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-indigo-300 rounded-lg text-[11px] font-bold transition cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <Eye className="w-3 h-3" />
                          <span>تفصيل الموظف</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
        <CustodyShortageAgeingPanel companyId={selectedCompanyId} />
        <CustodyLimitPanel companyId={selectedCompanyId} employees={employees} canEdit={can('company:settings:write')} />
        </>
      )}

      {/* Tab 4: Receipt & Payment Vouchers (سندات) */}
      {activeTab === 'vouchers' && (
        <div data-testid="vouchers-section" className="flex flex-col gap-4">
          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2" role="group" aria-label="نوع السندات">
              <button
                type="button"
                onClick={() => {
                  setVoucherKindToggle('receipt');
                  setVoucherInlineError(null);
                }}
                aria-pressed={voucherKindToggle === 'receipt'}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
                  voucherKindToggle === 'receipt'
                    ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/20'
                    : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                }`}
              >
                سندات قبض
              </button>
              <button
                type="button"
                onClick={() => {
                  setVoucherKindToggle('payment');
                  setVoucherInlineError(null);
                }}
                aria-pressed={voucherKindToggle === 'payment'}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
                  voucherKindToggle === 'payment'
                    ? 'bg-amber-600 text-white shadow-lg shadow-amber-600/20'
                    : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'
                }`}
              >
                سندات صرف
              </button>
              <span data-testid="vouchers-heading" className="text-xs font-bold text-slate-300 mr-2">
                {voucherKindToggle === 'receipt' ? 'سجل سندات القبض النقدية' : 'سجل سندات الصرف النقدية'}
              </span>
            </div>

            {can('cash:write') && (
              <button
                type="button"
                onClick={openNewVoucherModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-indigo-600/20 transition cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>سند جديد</span>
              </button>
            )}
          </div>

          {voucherInlineError && (
            <div
              role="alert"
              data-testid="vouchers-inline-error"
              className="p-3.5 bg-red-950/50 border border-red-700/70 rounded-xl text-red-200 text-xs flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
              <span>{voucherInlineError}</span>
            </div>
          )}

          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
            <div className="overflow-x-auto">
              <table data-testid="vouchers-table" className="w-full text-right text-xs">
                <thead>
                  <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                    <th className="py-3.5 px-4">رقم السند</th>
                    <th className="py-3.5 px-4">التاريخ</th>
                    <th className="py-3.5 px-4">النوع</th>
                    <th className="py-3.5 px-4">الصندوق</th>
                    <th className="py-3.5 px-4">الطرف</th>
                    <th className="py-3.5 px-4">المبلغ</th>
                    <th className="py-3.5 px-4">الحالة</th>
                    <th className="py-3.5 px-4">رقم القيد</th>
                    <th className="py-3.5 px-4 text-center">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-slate-200">
                  {loading && displayedVouchers.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-slate-400">
                        جاري تحميل السندات...
                      </td>
                    </tr>
                  ) : displayedVouchers.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-slate-400">
                        لا توجد {voucherKindToggle === 'receipt' ? 'سندات قبض' : 'سندات صرف'} مسجلة بعد
                      </td>
                    </tr>
                  ) : (
                    displayedVouchers.map((v) => {
                      const regDisplay = v.registerCode
                        ? `${v.registerCode} · ${v.registerNameAr || ''}`
                        : v.registerNameAr || v.registerId;
                      const contraDisplay = v.contraAccountCode
                        ? `${v.contraAccountCode} - ${v.contraAccountNameAr || ''}`
                        : v.contraAccountId;
                      return (
                        <tr key={v.id} data-voucher-status={v.status} className="hover:bg-slate-800/30 transition">
                          <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-indigo-300">
                            {v.voucherNo || `مسودة-${v.id.slice(0, 6)}`}
                          </td>
                          <td className="py-3.5 px-4 font-mono tabular-nums text-slate-300">{v.voucherDate}</td>
                          <td className="py-3.5 px-4 font-medium text-white">
                            {v.kind === 'receipt' ? 'قبض' : 'صرف'}
                          </td>
                          <td className="py-3.5 px-4 text-slate-300">{regDisplay}</td>
                          <td className="py-3.5 px-4 text-slate-300">
                            {contraDisplay}
                            {(v.linesCount ?? 0) > 1 && (
                              <span data-testid="voucher-lines-count" className="mr-1.5 px-1.5 py-0.5 bg-indigo-900/60 text-indigo-200 rounded text-[10px] font-bold">
                                +{(v.linesCount ?? 1) - 1} بند
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-emerald-300">
                            {Number(v.amount).toFixed(2)}
                          </td>
                          <td className={`py-3.5 px-4 font-semibold ${VOUCHER_STATUS_STYLES[v.status]}`}>
                            {VOUCHER_STATUS_LABELS[v.status] || v.status}
                          </td>
                          <td className="py-3.5 px-4 font-mono tabular-nums">
                            {v.journalEntryNo ? (
                              <a
                                href={`#journal-entry-${v.journalEntryId || v.journalEntryNo}`}
                                onClick={(e) => e.preventDefault()}
                                className="text-sky-300 hover:underline font-semibold"
                              >
                                {v.journalEntryNo}
                              </a>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-center">
                            {v.status === 'draft' && can('cash:write') ? (
                              <div className="inline-flex items-center justify-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={actionLoading}
                                  onClick={() => handleVoucherAction(v, 'post')}
                                  className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[11px] font-bold transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                                >
                                  ترحيل
                                </button>
                                <button
                                  type="button"
                                  disabled={actionLoading}
                                  onClick={() => handleVoucherAction(v, 'cancel')}
                                  className="px-2.5 py-1 bg-slate-700 hover:bg-slate-600 text-white rounded-lg text-[11px] font-bold transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                                >
                                  إلغاء
                                </button>
                              </div>
                            ) : v.status === 'posted' ? (
                              <span className="text-[11px] text-slate-400">
                                للتصحيح استخدم العكس المحاسبي
                              </span>
                            ) : (
                              <span className="text-[11px] text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 5: Register Movements Report (حركة صندوق) */}
      {activeTab === 'register_movements' && (
        <div data-testid="register-movements-section" className="flex flex-col gap-4">
          <div
            data-testid="register-movements-filter-bar"
            className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-3 gap-3"
          >
            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">الصندوق</label>
              <select
                aria-label="اختر الصندوق لحركة الصندوق"
                name="movementRegisterId"
                value={movRegisterId}
                onChange={(e) => setMovRegisterId(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
              >
                <option value="">-- اختر الصندوق --</option>
                {registers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.nameAr} ({r.code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">من تاريخ</label>
              <input
                aria-label="من تاريخ لحركة الصندوق"
                name="movementFrom"
                type="date"
                value={movFrom}
                onChange={(e) => setMovFrom(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono focus:outline-none focus:border-indigo-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">إلى تاريخ</label>
              <input
                aria-label="إلى تاريخ لحركة الصندوق"
                name="movementTo"
                type="date"
                value={movTo}
                onChange={(e) => setMovTo(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          {movReport && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 text-xs">
              <div>
                <div className="text-slate-400">الرصيد الافتتاحي</div>
                <div className="font-mono tabular-nums font-bold text-white mt-0.5">
                  {Number(movReport.openingBalance).toFixed(2)}
                </div>
              </div>
              <div>
                <div className="text-slate-400">إجمالي الوارد (الفترة)</div>
                <div className="font-mono tabular-nums font-bold text-emerald-300 mt-0.5">
                  {Number(movReport.totalIn).toFixed(2)}
                </div>
              </div>
              <div>
                <div className="text-slate-400">إجمالي الصادر (الفترة)</div>
                <div className="font-mono tabular-nums font-bold text-amber-300 mt-0.5">
                  {Number(movReport.totalOut).toFixed(2)}
                </div>
              </div>
              <div>
                <div className="text-slate-400">الرصيد الحالي</div>
                <div className="font-mono tabular-nums font-bold text-indigo-300 mt-0.5">
                  {Number(movReport.closingBalance).toFixed(2)}
                </div>
              </div>
            </div>
          )}

          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
            <div className="overflow-x-auto">
              <table data-testid="register-movements-table" className="w-full text-right text-xs">
                <thead>
                  <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                    <th className="py-3.5 px-4">التاريخ</th>
                    <th className="py-3.5 px-4">النوع</th>
                    <th className="py-3.5 px-4">الوارد</th>
                    <th className="py-3.5 px-4">الصادر</th>
                    <th className="py-3.5 px-4">المرجع</th>
                    <th className="py-3.5 px-4">المستخدم</th>
                    <th className="py-3.5 px-4">رقم القيد</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-slate-200">
                  {loadingMovReport ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-slate-400">
                        جاري تحميل حركة الصندوق...
                      </td>
                    </tr>
                  ) : !movReport || movReport.rows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-slate-400">
                        لا توجد حركات مسجلة في الصندوق خلال الفترة المحددة
                      </td>
                    </tr>
                  ) : (
                    movReport.rows.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-800/30 transition">
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-300">{r.movementDate}</td>
                        <td className="py-3.5 px-4 font-medium text-white">{r.movementLabelAr}</td>
                        <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-emerald-300">
                          {Number(r.inAmount).toFixed(2)}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums font-bold text-amber-300">
                          {Number(r.outAmount).toFixed(2)}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-slate-300">{r.reference || '—'}</td>
                        <td className="py-3.5 px-4 text-slate-200">{r.actorUsername || 'system'}</td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-indigo-300">{r.journalEntryNo || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Create Register Modal */}
      {showCreateRegisterModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="font-bold text-white text-sm">إنشاء صندوق جديد</h4>
              <button type="button" onClick={() => setShowCreateRegisterModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateRegister} className="flex flex-col gap-3">
              <ModalError message={error} />
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">كود الصندوق *</label>
                <input
                  type="text"
                  name="code"
                  required
                  value={regCode}
                  onChange={(e) => setRegCode(e.target.value)}
                  placeholder="مثال: CASH-01"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الاسم بالعربية *</label>
                <input
                  type="text"
                  name="nameAr"
                  required
                  value={regNameAr}
                  onChange={(e) => setRegNameAr(e.target.value)}
                  placeholder="مثال: الخزينة الرئيسية"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">حساب النقدية في الدليل المحاسبي *</label>
                <select
                  name="glAccountId"
                  required
                  value={regGlAccountId}
                  onChange={(e) => setRegGlAccountId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="">-- اختر حساب النقدية --</option>
                  {registerGlOptions.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} - {a.nameAr}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الرصيد الافتتاحي</label>
                <input
                  type="text" inputMode="decimal"
                  name="openingBalance"
                  step="0.01"
                  min="0"
                  value={regOpeningBalance}
                  onChange={(e) => setRegOpeningBalance(normalizeNumericInput(e.target.value))}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono tabular-nums focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظات</label>
                <input
                  type="text"
                  name="memo"
                  value={regMemo}
                  onChange={(e) => setRegMemo(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowCreateRegisterModal(false)}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold shadow-lg shadow-indigo-600/20 disabled:opacity-50 cursor-pointer"
                >
                  {actionLoading ? 'جاري الحفظ...' : 'حفظ الصندوق'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Register Modal */}
      {editingRegister && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="font-bold text-white text-sm">تعديل بيانات الصندوق ({editingRegister.code})</h4>
              <button type="button" onClick={() => setEditingRegister(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleUpdateRegister} className="flex flex-col gap-3">
              <ModalError message={error} />
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الاسم بالعربية *</label>
                <input
                  type="text"
                  required
                  value={editRegNameAr}
                  onChange={(e) => setEditRegNameAr(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الاسم بالإنجليزية</label>
                <input
                  type="text"
                  value={editRegNameEn}
                  onChange={(e) => setEditRegNameEn(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظات</label>
                <input
                  type="text"
                  value={editRegMemo}
                  onChange={(e) => setEditRegMemo(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editRegIsActive}
                  onChange={(e) => setEditRegIsActive(e.target.checked)}
                />
                <span>الصندوق نشط</span>
              </label>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingRegister(null)}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  {actionLoading ? 'جاري التحديث...' : 'حفظ التعديلات'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Request Custody Modal */}
      {showRequestModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="font-bold text-white text-sm">تقديم طلب عهدة جديدة</h4>
              <button type="button" onClick={() => setShowRequestModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleRequestCustody} noValidate className="flex flex-col gap-3">
              <ModalError message={error} />
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الموظف المستلم *</label>
                <select
                  name="employeeUserId"
                  required
                  value={reqEmployeeUserId}
                  onChange={(e) => setReqEmployeeUserId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-emerald-500 cursor-pointer"
                >
                  <option value="">-- اختر الموظف --</option>
                  {employees.map((emp) => (
                    <option key={emp.userId} value={emp.userId}>
                      {emp.username}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الصندوق / الخزينة *</label>
                <select
                  name="registerId"
                  required
                  value={reqRegisterId}
                  onChange={(e) => setReqRegisterId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-emerald-500 cursor-pointer"
                >
                  <option value="">-- اختر الصندوق --</option>
                  {registers
                    .filter((r) => r.isActive)
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.nameAr} ({r.code})
                      </option>
                    ))}
                </select>
              </div>
              {orgUnits.length > 0 && (
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">الوحدة التنظيمية</label>
                  <select
                    name="orgUnitId"
                    value={reqOrgUnitId}
                    onChange={(e) => setReqOrgUnitId(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-emerald-500 cursor-pointer"
                  >
                    <option value="">-- على مستوى الشركة --</option>
                    {orgUnits.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.nameAr} ({u.code})
                      </option>
                    ))}
                  </select>
                  <p className="text-[10px] text-slate-400 mt-1">
                    اختياري. تحدد الوحدة التي تُنسب إليها هذه العهدة في التقارير. اتركها "على مستوى الشركة" إذا لم تخص وحدة بعينها.
                  </p>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">المبلغ *</label>
                  <input
                    type="text" inputMode="decimal"
                    name="amount"
                    step="0.01"
                    min="0.01"
                    required
                    value={reqAmount}
                    onChange={(e) => setReqAmount(normalizeNumericInput(e.target.value))}
                    placeholder="1000.00"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono tabular-nums focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">تاريخ الطلب</label>
                  <input
                    type="date"
                    name="requestDate"
                    value={reqDate}
                    onChange={(e) => setReqDate(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الغرض من العهدة *</label>
                <textarea
                  name="purpose"
                  required
                  minLength={3}
                  rows={2}
                  value={reqPurpose}
                  onChange={(e) => setReqPurpose(e.target.value)}
                  placeholder="وصف واضح للغرض من العهدة"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظات</label>
                <input
                  type="text"
                  name="memo"
                  value={reqMemo}
                  onChange={(e) => setReqMemo(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowRequestModal(false)}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold shadow-lg shadow-emerald-600/20 disabled:opacity-50 cursor-pointer"
                >
                  {actionLoading ? 'جاري الإرسال...' : 'إرسال الطلب'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="font-bold text-white text-sm">رفض طلب العهدة ({rejectTarget.custodyNo || ''})</h4>
              <button type="button" onClick={() => setRejectTarget(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleRejectSubmit} className="flex flex-col gap-3">
              <ModalError message={error} />
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">سبب الرفض (5 أحرف على الأقل) *</label>
                <textarea
                  name="rejectReason"
                  required
                  minLength={5}
                  rows={3}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="اذكر سبب رفض الطلب بوضوح"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-rose-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setRejectTarget(null)}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  تراجع
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-5 py-2 bg-rose-700 hover:bg-rose-600 text-white rounded-xl text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  {actionLoading ? 'جاري التنفيذ...' : 'تأكيد الرفض'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Settle Modal */}
      {settleTarget && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-xl max-h-[90vh] overflow-y-auto shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h4 className="font-bold text-white text-sm">تسوية العهدة ({settleTarget.custodyNo || ''})</h4>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  قيمة العهدة المصروفة:{' '}
                  <span className="font-mono tabular-nums text-white font-bold">
                    {Number(settleTarget.amount).toFixed(2)}
                  </span>
                </p>
              </div>
              <button type="button" onClick={() => setSettleTarget(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSettleSubmit} className="flex flex-col gap-4">
              <ModalError message={error} />
              <div className="border border-slate-800 rounded-xl p-3 bg-slate-950/60 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-300">بنود المصروفات</span>
                  <button
                    type="button"
                    onClick={() =>
                      setSettleLines([...settleLines, { expenseAccountId: '', amount: '', memo: '' }])
                    }
                    className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-indigo-300 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>إضافة بند مصروف</span>
                  </button>
                </div>

                {settleLines.map((line, idx) => (
                  <div key={idx} className="flex flex-wrap sm:flex-nowrap items-center gap-2 bg-slate-900 p-2 rounded-lg border border-slate-800">
                    <select
                      name={`settleLineAccount_${idx}`}
                      value={line.expenseAccountId}
                      onChange={(e) => {
                        const copy = [...settleLines];
                        copy[idx].expenseAccountId = e.target.value;
                        setSettleLines(copy);
                      }}
                      className="flex-1 min-w-[160px] px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white focus:outline-none"
                    >
                      <option value="">-- اختر حساب المصروف --</option>
                      {expenseAccountOptions.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.code} - {a.nameAr}
                        </option>
                      ))}
                    </select>

                    <input
                      type="text" inputMode="decimal"
                      name={`settleLineAmount_${idx}`}
                      step="0.01"
                      min="0"
                      placeholder="المبلغ"
                      value={line.amount}
                      onChange={(e) => {
                        const copy = [...settleLines];
                        copy[idx].amount = normalizeNumericInput(e.target.value);
                        setSettleLines(copy);
                      }}
                      className="w-28 px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white font-mono tabular-nums focus:outline-none"
                    />

                    <input
                      type="text"
                      name={`settleLineMemo_${idx}`}
                      placeholder="بيان السطر"
                      value={line.memo}
                      onChange={(e) => {
                        const copy = [...settleLines];
                        copy[idx].memo = e.target.value;
                        setSettleLines(copy);
                      }}
                      className="w-32 px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white focus:outline-none"
                    />

                    {settleLines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setSettleLines(settleLines.filter((_, i) => i !== idx))}
                        className="p-1.5 text-rose-400 hover:text-rose-300 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">المرتجع النقدي للصندوق</label>
                  <input
                    type="text" inputMode="decimal"
                    name="cashReturn"
                    step="0.01"
                    min="0"
                    value={settleCashReturn}
                    onChange={(e) => setSettleCashReturn(normalizeNumericInput(e.target.value))}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono tabular-nums focus:outline-none focus:border-amber-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظات التسوية</label>
                  <input
                    type="text"
                    name="settleMemo"
                    value={settleMemo}
                    onChange={(e) => setSettleMemo(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              <div className="px-4 py-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between text-xs">
                <span className="text-slate-400">الفرق المتبقي للتطابق التام:</span>
                <span
                  data-testid="settle-diff-counter"
                  className={`font-mono tabular-nums font-bold ${
                    settleDiffCents === 0 ? 'text-emerald-400' : 'text-amber-300'
                  }`}
                >
                  {(settleDiffCents / 100).toFixed(2)}
                </span>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setSettleTarget(null)}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  data-testid="submit-settle-btn"
                  disabled={actionLoading || settleDiffCents !== 0}
                  className="px-5 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-bold disabled:opacity-40 cursor-pointer"
                >
                  {actionLoading ? 'جاري الترحيل...' : 'اعتماد التسوية وترحيل القيد'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Custody Detail & Movements Drawer/Modal */}
      {detailCustody && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div
            data-testid="custody-movements-drawer"
            className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl p-6 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h4 className="font-bold text-white text-sm">
                  تفصيل وحركة العهدة ({docNo(detailCustody.custodyNo)})
                </h4>
                <p className="text-xs text-slate-400 mt-0.5">
                  {detailCustody.employeeUsername || detailCustody.employeeUserId} ·{' '}
                  {detailCustody.registerCode || ''} {detailCustody.registerNameAr || ''}
                </p>
              </div>
              <button type="button" onClick={() => setDetailCustody(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-950/70 border border-slate-800 rounded-xl p-4">
              <div>
                <div className="text-slate-400">المبلغ</div>
                <div className="font-mono tabular-nums font-bold text-white mt-0.5">
                  {Number(detailCustody.amount).toFixed(2)}
                </div>
              </div>
              <div>
                <div className="text-slate-400">الحالة</div>
                <div className="font-semibold text-indigo-300 mt-0.5">
                  {CUSTODY_STATUS_LABELS[detailCustody.status] || detailCustody.status}
                </div>
              </div>
              <div>
                <div className="text-slate-400">قيد الصرف</div>
                <div className="font-mono tabular-nums text-emerald-300 mt-0.5">
                  {detailCustody.disburseJournalEntryNo || '—'}
                </div>
              </div>
              <div>
                <div className="text-slate-400">قيد التسوية</div>
                <div className="font-mono tabular-nums text-amber-300 mt-0.5">
                  {detailCustody.settleJournalEntryNo || '—'}
                </div>
              </div>
            </div>

            <CustodyStatementPanel
              companyId={selectedCompanyId}
              custodyId={detailCustody.id}
              custodyStatus={detailCustody.status}
              expenseAccounts={expenseAccountOptions}
              can={can}
              onChanged={() => void openCustodyDetail(detailCustody)}
              companyName={companies.find((c) => c.id === selectedCompanyId)?.nameAr}
            />

            <div>
              <h5 className="text-xs font-bold text-slate-200 mb-2">سجل حركة العهدة</h5>
              <div className="border border-slate-800 rounded-xl overflow-hidden">
                <table className="w-full text-right text-xs">
                  <thead>
                    <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                      <th className="py-2.5 px-3">نوع الحركة</th>
                      <th className="py-2.5 px-3">الاتجاه</th>
                      <th className="py-2.5 px-3">المبلغ</th>
                      <th className="py-2.5 px-3">حساب المصروف</th>
                      <th className="py-2.5 px-3">رقم القيد</th>
                      <th className="py-2.5 px-3">ملاحظات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 text-slate-200">
                    {loadingDetail ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-slate-400">
                          جاري تحميل الحركات...
                        </td>
                      </tr>
                    ) : detailMovements.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-slate-400">
                          لا توجد حركات مسجلة لهذه العهدة بعد
                        </td>
                      </tr>
                    ) : (
                      detailMovements.map((m) => (
                        <tr key={m.id}>
                          <td className="py-2.5 px-3 font-medium text-white">
                            {MOVEMENT_TYPE_LABELS[m.movementType] || m.movementType}
                          </td>
                          <td className="py-2.5 px-3 text-slate-300">
                            {DIRECTION_LABELS[m.direction] || m.direction}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums font-bold text-emerald-300">
                            {Number(m.amount).toFixed(2)}
                          </td>
                          <td className="py-2.5 px-3 text-slate-300">
                            {m.expenseAccountCode
                              ? `${m.expenseAccountCode} - ${m.expenseAccountNameAr || ''}`
                              : '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-indigo-300">
                            {m.journalEntryNo || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-400">{m.memo || '—'}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setDetailCustody(null)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Voucher Modal (سند جديد) */}
      {showCreateVoucherModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div
            data-testid="create-voucher-modal"
            className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto shadow-2xl p-6 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="font-bold text-white text-sm">إنشاء سند جديد</h4>
              <button
                type="button"
                onClick={() => setShowCreateVoucherModal(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {vchModalError && (
              <div role="alert" className="p-3 bg-red-950/50 border border-red-700/70 rounded-xl text-red-200 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
                <span>{vchModalError}</span>
              </div>
            )}

            <form onSubmit={handleCreateVoucher} className="flex flex-col gap-3">
              <ModalError message={error} />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">نوع السند *</label>
                  <select
                    name="voucherKind"
                    value={vchKind}
                    onChange={(e) => {
                      setVchKind(e.target.value as VoucherKind);
                      setVchLines((p) => p.map((l) => ({ ...l, accountId: '' })));
                    }}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                  >
                    <option value="receipt">سند قبض</option>
                    <option value="payment">سند صرف</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">التاريخ *</label>
                  <input
                    type="date"
                    name="voucherDate"
                    required
                    value={vchDate}
                    onChange={(e) => setVchDate(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الصندوق *</label>
                <select
                  name="voucherRegisterId"
                  required
                  value={vchRegisterId}
                  onChange={(e) => setVchRegisterId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="">-- اختر الصندوق --</option>
                  {registers
                    .filter((r) => r.isActive)
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.nameAr} ({r.code})
                      </option>
                    ))}
                </select>
              </div>

              <div data-testid="voucher-lines-section" className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-300">
                    الأسطر ({vchLines.length} / {MAX_VOUCHER_LINES}) - الإجمالي:{' '}
                    <span className="font-mono tabular-nums text-white">
                      {sumEnteredLines(vchLines)}
                    </span>
                  </span>
                  <button
                    type="button"
                    data-testid="voucher-add-line"
                    disabled={vchLines.length >= MAX_VOUCHER_LINES}
                    title={vchLines.length >= MAX_VOUCHER_LINES ? `الحد الأقصى ${MAX_VOUCHER_LINES} سطر لكل سند` : undefined}
                    onClick={() => setVchLines((p) => (p.length >= MAX_VOUCHER_LINES ? p : [...p, { accountId: '', amount: '', memo: '' }]))}
                    className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-lg disabled:opacity-40 cursor-pointer"
                  >
                    + سطر
                  </button>
                </div>
                {vchLines.map((ln, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-start">
                    <div className="col-span-5">
                      {idx === 0 && <label className="block text-xs font-semibold text-slate-300 mb-1">الحساب الطرف *</label>}
                      <select
                        name={idx === 0 ? 'contraAccountId' : `contraAccountId_${idx + 1}`}
                        required
                        value={ln.accountId}
                        onChange={(e) => setVchLines((p) => p.map((x, i) => (i === idx ? { ...x, accountId: e.target.value } : x)))}
                        className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                      >
                        <option value="">-- اختر الحساب الطرف --</option>
                        {voucherContraOptions.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.code} - {a.nameAr}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="col-span-3">
                      {idx === 0 && <label className="block text-xs font-semibold text-slate-300 mb-1">المبلغ *</label>}
                      <input
                        type="text" inputMode="decimal"
                        name={idx === 0 ? 'voucherAmount' : `voucherAmount_${idx + 1}`}
                        step="0.01"
                        min="0.01"
                        required
                        value={ln.amount}
                        onChange={(e) => setVchLines((p) => p.map((x, i) => (i === idx ? { ...x, amount: normalizeNumericInput(e.target.value) } : x)))}
                        placeholder="0.00"
                        className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono tabular-nums focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                    <div className="col-span-3">
                      {idx === 0 && <label className="block text-xs font-semibold text-slate-300 mb-1">بيان السطر</label>}
                      <input
                        type="text"
                        name={`voucherLineMemo_${idx + 1}`}
                        value={ln.memo}
                        onChange={(e) => setVchLines((p) => p.map((x, i) => (i === idx ? { ...x, memo: e.target.value } : x)))}
                        className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                    <div className="col-span-1">
                      {idx === 0 && <label className="block text-xs mb-1">&nbsp;</label>}
                      <button
                        type="button"
                        aria-label={`حذف السطر ${idx + 1}`}
                        disabled={vchLines.length <= 1}
                        onClick={() => setVchLines((p) => p.filter((_, i) => i !== idx))}
                        className="w-full px-2 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs disabled:opacity-30 cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">المرجع</label>
                <input
                  type="text"
                  name="voucherReference"
                  value={vchReference}
                  onChange={(e) => setVchReference(e.target.value)}
                  placeholder="رقم إيصال / فاتورة / مرجع"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظات</label>
                <input
                  type="text"
                  name="voucherMemo"
                  value={vchMemo}
                  onChange={(e) => setVchMemo(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowCreateVoucherModal(false)}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold shadow-lg shadow-indigo-600/20 disabled:opacity-50 cursor-pointer"
                >
                  {actionLoading ? 'جاري الحفظ...' : 'حفظ كمسودة'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Employee Custody Detail Modal (تفصيل الموظف) */}
      {empDetailTarget && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div
            data-testid="employee-custody-modal"
            className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl p-6 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h4 className="font-bold text-white text-sm">
                  تفصيل حركات عهد الموظف ({empDetailTarget.employeeUsername || empDetailTarget.employeeUserId})
                </h4>
                <p className="text-xs text-slate-400 mt-0.5">
                  العهد المفتوحة: {empDetailTarget.openCount} · الإجمالي:{' '}
                  {Number(empDetailTarget.totalAmount).toFixed(2)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEmpDetailTarget(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="border border-slate-800 rounded-xl overflow-hidden">
              <table data-testid="employee-custody-table" className="w-full text-right text-xs">
                <thead>
                  <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                    <th className="py-2.5 px-3">العهدة</th>
                    <th className="py-2.5 px-3">الحركة</th>
                    <th className="py-2.5 px-3">المبلغ</th>
                    <th className="py-2.5 px-3">التاريخ</th>
                    <th className="py-2.5 px-3">القيد</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-slate-200">
                  {loadingEmpDetail ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-400">
                        جاري تحميل حركات عهد الموظف...
                      </td>
                    </tr>
                  ) : empDetailRows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-400">
                        لا توجد حركات مسجلة لهذا الموظف حالياً
                      </td>
                    </tr>
                  ) : (
                    empDetailRows.map((m) => (
                      <tr key={m.id}>
                        <td className="py-2.5 px-3 font-mono tabular-nums font-bold text-indigo-300">{m.custodyNo}</td>
                        <td className="py-2.5 px-3 text-white">{m.movementLabelAr}</td>
                        <td className="py-2.5 px-3 font-mono tabular-nums font-bold text-emerald-300">
                          {Number(m.amount).toFixed(2)}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-slate-300">
                          {m.createdAt.slice(0, 10)}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-sky-300">{m.journalEntryNo || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setEmpDetailTarget(null)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
