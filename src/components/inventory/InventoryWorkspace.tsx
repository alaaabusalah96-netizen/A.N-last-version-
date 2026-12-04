import { formatDateTime } from '../../lib/displayDate.js';
import React, { useState, useEffect } from 'react';
import {
  Boxes,
  Package,
  Building2,
  TrendingDown,
  TrendingUp,
  ArrowRightLeft,
  Plus,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  X,
  History,
  FileText,
  Layers,
} from 'lucide-react';
import { apiFetch } from '../../lib/apiClient.js';
import { ItemCardPanel } from './ItemCardPanel.js';
import { InventoryValuationPanel } from './InventoryValuationPanel.js';
import { NrvPanel } from './NrvPanel.js';
import { StocktakePanel } from './StocktakePanel.js';
import { CostCenterIssuePanel } from './CostCenterIssuePanel.js';
import { SupplyListPanel } from './SupplyListPanel.js';
import { GroupTransfersPanel } from './GroupTransfersPanel.js';
import { StockDocumentModal } from './StockDocumentModal.js';
import { EditRecordModal } from '../ui/EditRecordModal.js';
import { resolveCompanySelection, isCompanyConfirmed, readStoredCompanyId, writeStoredCompanyId } from '../../lib/companySelection.js';
import { ItemsCsvImport } from './ItemsCsvImport.js';
import {
  DynamicFieldGroup,
  DynamicFieldDefinition,
  DynamicFieldValuesMap,
  validateRequiredDynamicFields,
} from '../customization/DynamicFieldGroup.js';

interface Company {
  id: string;
  code: string;
  nameAr: string;
}

interface Warehouse {
  id: string;
  code: string;
  nameAr: string;
  nameEn?: string;
  orgUnitId?: string | null;
  isActive: boolean;
}

interface Item {
  id: string;
  code: string;
  nameAr: string;
  nameEn?: string;
  uom: string;
  isActive: boolean;
}

interface StockBalance {
  warehouseId: string;
  warehouseCode?: string;
  warehouseNameAr?: string;
  itemId: string;
  itemCode?: string;
  itemNameAr?: string;
  itemUom?: string;
  qty: number;
  updatedAt: string;
}

interface StockMovement {
  id: string;
  warehouseCode?: string;
  warehouseNameAr?: string;
  itemCode?: string;
  itemNameAr?: string;
  movementType:
    | 'receive'
    | 'issue'
    | 'transfer_out'
    | 'transfer_in'
    | 'transfer'
    | 'opening'
    | 'purchase_return'
    | 'sales_delivery'
    | 'adjustment'
    | 'write_off'
    | 'damage'
    | 'internal_consumption';
  qty: number;
  memo?: string;
  documentId?: string | null;
  docNo?: string | null;
  docReversed?: boolean;
  docIsReversal?: boolean;
  transferId?: string;
  createdAt: string;
}

interface AccountRef {
  id: string;
  code: string;
  nameAr: string;
  isActive?: boolean;
  isPostable?: boolean;
}

interface InventoryWorkspaceProps {
  userRole: string;
  permissions?: string[];
}

/** Plain Arabic name for a stock or valuation movement code, so normal users never see an enum code. */
export function movementTypeLabel(code: string | undefined | null): string {
  const map: Record<string, string> = {
    receive: 'استلام', issue: 'صرف', opening: 'رصيد افتتاحي', adjustment: 'تسوية', write_off: 'إعدام', damage: 'تالف', internal_consumption: 'استهلاك داخلي',
    sales_delivery: 'تسليم مبيعات', purchase_return: 'مرتجع مشتريات', transfer_out: 'تحويل صادر', transfer_in: 'تحويل وارد', transfer: 'تحويل', return: 'مرتجع',
  };
  const k = String(code || '').trim().toLowerCase();
  return map[k] || 'حركة مخزون';
}

/** True when the search text is empty or appears in the item code or name (case-insensitive). */
export function matchesItemSearch(searchText: string, code?: string, name?: string): boolean {
  const q = (searchText || '').trim().toLowerCase();
  return !q || (code || '').toLowerCase().includes(q) || (name || '').toLowerCase().includes(q);
}

export function InventoryWorkspace({ userRole, permissions = [] }: InventoryWorkspaceProps) {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'balances' | 'warehouses' | 'items' | 'movements' | 'transfers' | 'valuation' | 'nrv' | 'stocktake' | 'ccissues' | 'supply' | 'grouptransfers'>('balances');
  const [cardItemId, setCardItemId] = useState<string | null>(null);

  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [editingWarehouse, setEditingWarehouse] = useState<Warehouse | null>(null);
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [searchText, setSearchText] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [balances, setBalances] = useState<StockBalance[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);

  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [reverseTarget, setReverseTarget] = useState<{ documentId: string; docNo: string } | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reversing, setReversing] = useState(false);

  // Modals
  const [showWarehouseModal, setShowWarehouseModal] = useState(false);
  const [showItemModal, setShowItemModal] = useState(false);
  const [showReceiveModal, setShowReceiveModal] = useState(false);
  const [showIssueModal, setShowIssueModal] = useState(false);
  const [costCenters, setCostCenters] = useState<{ id: string; code: string; nameAr: string }[]>([]);
  const [branches, setBranches] = useState<{ id: string; code: string; nameAr: string }[]>([]);
  const [movementCostCenterId, setMovementCostCenterId] = useState('');
  const [movementExpiryDate, setMovementExpiryDate] = useState('');
  useEffect(() => {
    if (!selectedCompanyId) return;
    let live = true;
    apiFetch(`/api/inventory/cost-centers?companyId=${encodeURIComponent(selectedCompanyId)}`)
      .then((r) => r.json())
      .then((d) => { if (live && Array.isArray(d.costCenters)) setCostCenters(d.costCenters); })
      .catch(() => {});
    apiFetch(`/api/accounting/journals/org-units?companyId=${encodeURIComponent(selectedCompanyId)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!live) return;
        const list = (d?.units || d?.orgUnits || []) as Array<{ id: string; code: string; nameAr: string; unitType?: string; isActive?: boolean }>;
        setBranches(list.filter((u) => u.isActive !== false && u.unitType !== 'cost_center'));
      })
      .catch(() => {});
    return () => { live = false; };
  }, [selectedCompanyId]);
  // A113: tell the user when a bought-stock receipt would fall back to the adjustments account.
  const [clearingConfigured, setClearingConfigured] = useState<boolean | null>(null);
  useEffect(() => {
    if (!selectedCompanyId) return;
    let live = true;
    apiFetch(`/api/companies/${selectedCompanyId}/settings`)
      .then((r) => r.json())
      .then((d) => { if (live && d && d.settings) setClearingConfigured(!!d.settings.purchasesClearingAccountId); })
      .catch(() => { if (live) setClearingConfigured(null); });
    return () => { live = false; };
  }, [selectedCompanyId]);
  const [showAdjustmentModal, setShowAdjustmentModal] = useState(false);
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [showDocumentModal, setShowDocumentModal] = useState(false);
  const [documentInitialType, setDocumentInitialType] = useState<'receipt' | 'issue' | 'adjustment' | 'transfer'>('issue');

  // Form states
  const [whCode, setWhCode] = useState('');
  const [whNameAr, setWhNameAr] = useState('');
  const [whOrgUnitId, setWhOrgUnitId] = useState('');

  const [itemCode, setItemCode] = useState('');
  const [itemNameAr, setItemNameAr] = useState('');
  const [itemUom, setItemUom] = useState('unit');
  const [itemCustomFields, setItemCustomFields] = useState<DynamicFieldDefinition[]>([]);
  const [itemCustomValues, setItemCustomValues] = useState<DynamicFieldValuesMap>({});
  const [itemCustomErrors, setItemCustomErrors] = useState<Record<string, string>>({});

  const [accounts, setAccounts] = useState<AccountRef[]>([]);
  const [counterAccounts, setCounterAccounts] = useState<AccountRef[]>([]);
  const [movementError, setMovementError] = useState<string | null>(null);
  useEffect(() => { setMovementError(null); }, [showReceiveModal, showIssueModal]);
  const [movementWarehouseId, setMovementWarehouseId] = useState('');
  const [movementItemId, setMovementItemId] = useState('');
  const [movementQty, setMovementQty] = useState('');
  const [movementUnitCost, setMovementUnitCost] = useState('');
  const [movementCostSource, setMovementCostSource] = useState('APPROVED_VALUATION');
  const [movementReason, setMovementReason] = useState('');
  const [movementExpenseAccountId, setMovementExpenseAccountId] = useState('');
  const [movementMemo, setMovementMemo] = useState('');

  // Controlled adjustment form state
  const [adjWarehouseId, setAdjWarehouseId] = useState('');
  const [adjItemId, setAdjItemId] = useState('');
  const [adjType, setAdjType] = useState<'adjustment' | 'write_off' | 'damage' | 'internal_consumption'>('adjustment');
  const [adjDirection, setAdjDirection] = useState<'decrease' | 'increase'>('decrease');
  const [adjQty, setAdjQty] = useState('');
  const [adjUnitCost, setAdjUnitCost] = useState('');
  const [adjCostSource, setAdjCostSource] = useState('COUNT_SURPLUS_VALUATION');
  const [adjReason, setAdjReason] = useState('');
  const [adjExpenseAccountId, setAdjExpenseAccountId] = useState('');
  const [adjMemo, setAdjMemo] = useState('');

  // Transfer form state
  const [transferSourceWhId, setTransferSourceWhId] = useState('');
  const [transferDestWhId, setTransferDestWhId] = useState('');
  const [transferItemId, setTransferItemId] = useState('');
  const [transferQty, setTransferQty] = useState('');
  const [transferMemo, setTransferMemo] = useState('');

  const isAdminRole = userRole === 'platform_admin' || userRole === 'company_admin';
  const canWrite = isAdminRole || permissions.includes('inventory:write');
  // Writes need a company the user actually picked and that still exists in the loaded list.
  const companyConfirmed = isCompanyConfirmed(companies, selectedCompanyId);
  const canWriteConfirmed = canWrite && companyConfirmed;
  useEffect(() => {
    if (companyConfirmed) writeStoredCompanyId(selectedCompanyId, undefined, 'an.inventory.selectedCompanyId');
  }, [selectedCompanyId, companyConfirmed]);
  // Each action is gated by the permission the API actually requires (movement for receive/issue/transfer, valuation:adjust for adjustments).
  const canMove = isAdminRole || permissions.includes('inventory:movement');
  const canAdjust = isAdminRole || permissions.includes('inventory:valuation:adjust');

  // Search by item code or name (client-side over the loaded lists).
  const matches = (code?: string, name?: string) => matchesItemSearch(searchText, code, name);
  const filteredBalances = balances.filter((b) => matches(b.itemCode, b.itemNameAr));
  const filteredItems = items.filter((i) => matches(i.code, i.nameAr));
  const filteredMovements = movements.filter((m) => matches(m.itemCode, m.itemNameAr));

  // Fetch companies
  useEffect(() => {
    async function loadCompanies() {
      try {
        const res = await apiFetch('/api/companies');
        if (res.ok) {
          const data = await res.json();
          const list: Company[] = data.companies || [];
          setCompanies(list);
          // Restore the company the user picked earlier; never guess one (a guessed company means wrong-tenant writes).
          setSelectedCompanyId((prev) => prev || resolveCompanySelection(list, readStoredCompanyId(undefined, 'an.inventory.selectedCompanyId')));
        }
      } catch (err) {
        console.error('Failed to load companies:', err);
      }
    }
    loadCompanies();
  }, []);

  const submitReverse = async () => {
    if (!reverseTarget || !reverseReason.trim()) return;
    setReversing(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/inventory/documents/${reverseTarget.documentId}/reverse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId: selectedCompanyId, reason: reverseReason.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || data?.error || 'تعذر عكس المستند');
      setSuccess(`تم عكس المستند ${reverseTarget.docNo} بالمستند ${data.docNo}`);
      setReverseTarget(null);
      setReverseReason('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر عكس المستند');
    } finally {
      setReversing(false);
    }
  };

  // Fetch inventory data for selected company
  const loadData = async () => {
    if (!selectedCompanyId) return;
    setLoading(true);
    setError(null);
    try {
      const [whRes, itemRes, balRes, movRes, acctRes] = await Promise.all([
        apiFetch(`/api/inventory/warehouses?companyId=${selectedCompanyId}`),
        apiFetch(`/api/inventory/items?companyId=${selectedCompanyId}`),
        apiFetch(`/api/inventory/balances?companyId=${selectedCompanyId}`),
        apiFetch(`/api/inventory/movements?companyId=${selectedCompanyId}`),
        apiFetch(`/api/accounting/accounts?companyId=${selectedCompanyId}`),
      ]);

      if (whRes.ok) setWarehouses((await whRes.json()).warehouses || []);
      if (itemRes.ok) setItems((await itemRes.json()).items || []);
      if (balRes.ok) setBalances((await balRes.json()).balances || []);
      if (movRes.ok) setMovements((await movRes.json()).movements || []);
      try {
        const caRes = await apiFetch(`/api/inventory/counter-accounts?companyId=${selectedCompanyId}`);
        if (caRes.ok) setCounterAccounts((await caRes.json()).accounts || []);
      } catch { /* the list stays empty; the server still validates */ }
      if (acctRes.ok) {
        const accts: AccountRef[] = (await acctRes.json()).accounts || [];
        setAccounts(accts.filter((a) => a.isActive !== false && a.isPostable !== false));
      }

      try {
        const cfRes = await apiFetch(`/api/companies/${selectedCompanyId}/custom-fields?entityType=item`);
        if (cfRes.ok) {
          const cfData = await cfRes.json();
          setItemCustomFields(cfData.fields || []);
        } else {
          setItemCustomFields([]);
        }
      } catch (cfErr) {
        console.error('Failed to load item custom fields:', cfErr);
        setItemCustomFields([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطأ أثناء تحميل بيانات المخزون');
    } finally {
      setLoading(false);
    }
  };

  // A large stock document posts in the background. If this screen is remounted (session refresh)
  // before the result was shown, resume watching the pending job and show its outcome.
  useEffect(() => {
    if (!selectedCompanyId) return;
    let cancelled = false;
    const raw = sessionStorage.getItem('anerp.pendingStockDocJob');
    if (!raw) return;
    let pending: { jobId: string; companyId: string; label: string } | null = null;
    try { pending = JSON.parse(raw); } catch { pending = null; }
    if (!pending || pending.companyId !== selectedCompanyId) return;
    const p = pending;
    (async () => {
      for (let i = 0; i < 400 && !cancelled; i++) {
        try {
          const pr = await apiFetch(`/api/inventory/documents/jobs/${p.jobId}?companyId=${encodeURIComponent(p.companyId)}`);
          const pd = await pr.json();
          const job = pd?.job;
          if (pr.ok && job?.status === 'done' && job.result) {
            sessionStorage.removeItem('anerp.pendingStockDocJob');
            setSuccess(`تم ترحيل ${p.label} رقم ${job.result.docNo} بعدد ${job.result.lineCount} سطر`);
            loadData();
            return;
          }
          if (pr.ok && job?.status === 'failed') {
            sessionStorage.removeItem('anerp.pendingStockDocJob');
            setError(job.errorMessage || 'فشل ترحيل المستند');
            return;
          }
        } catch { /* keep trying */ }
        await new Promise((r) => setTimeout(r, 3000));
      }
    })();
    return () => { cancelled = true; };
  }, [selectedCompanyId]);

  useEffect(() => {
    loadData();
  }, [selectedCompanyId]);

  // Handlers
  const handleCreateWarehouse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite) return;
    setActionLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiFetch('/api/inventory/warehouses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId: selectedCompanyId,
          code: whCode,
          nameAr: whNameAr,
          orgUnitId: whOrgUnitId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || 'فشل في إنشاء المستودع');

      setSuccess(`تم إنشاء المستودع (${data.warehouse.nameAr}) بنجاح`);
      setShowWarehouseModal(false);
      setWhCode('');
      setWhNameAr('');
      setWhOrgUnitId('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطأ أثناء إنشاء المستودع');
    } finally {
      setActionLoading(false);
    }
  };

  const handleCreateItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite) return;
    const reqErrs = validateRequiredDynamicFields(itemCustomFields, itemCustomValues);
    setItemCustomErrors(reqErrs);
    if (Object.keys(reqErrs).length > 0) {
      setError('يرجى استكمال الحقول الإضافية الإلزامية المميزة بعلامة *');
      return;
    }

    setActionLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const customValuesPayload = itemCustomFields
        .filter((f) => f.isActive)
        .map((f) => {
          const v = itemCustomValues[f.id];
          return {
            fieldId: f.id,
            value: f.fieldType === 'boolean' ? Boolean(v) : v ?? null,
          };
        });

      const res = await apiFetch('/api/inventory/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId: selectedCompanyId,
          code: itemCode,
          nameAr: itemNameAr,
          uom: itemUom,
          customValues: customValuesPayload,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || 'فشل في إنشاء الصنف');

      setSuccess(`تم إنشاء الصنف (${data.item.nameAr}) بنجاح`);
      setShowItemModal(false);
      setItemCode('');
      setItemNameAr('');
      setItemUom('unit');
      setItemCustomValues({});
      setItemCustomErrors({});
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطأ أثناء إنشاء الصنف');
    } finally {
      setActionLoading(false);
    }
  };

  const handleMovement = async (type: 'receive' | 'issue', e: React.FormEvent) => {
    e.preventDefault();
    if (!canMove) return;
    setActionLoading(true);
    setError(null);
    setMovementError(null);
    setSuccess(null);
    try {
      const endpoint = type === 'receive' ? '/api/inventory/receive' : '/api/inventory/issue';
      const payload: Record<string, unknown> = {
        companyId: selectedCompanyId,
        warehouseId: movementWarehouseId,
        itemId: movementItemId,
        qty: Number(movementQty),
        reason: movementReason,
        memo: movementMemo,
        expenseAccountId: movementExpenseAccountId || undefined,
      };
      if (type === 'issue' && movementCostCenterId) payload.costCenterId = movementCostCenterId;
      if (type === 'receive') {
        payload.unitCost = Number(movementUnitCost);
        payload.costSource = movementCostSource;
        if (movementExpiryDate) payload.expiryDate = movementExpiryDate;
      }

      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || (type === 'receive' ? 'فشل استلام البضاعة' : 'فشل صرف البضاعة'));

      setSuccess(
        type === 'receive'
          ? `تم استلام كمية (${movementQty}) وتقييمها محاسبياً بنجاح`
          : `تم صرف كمية (${movementQty}) بالتكلفة الفعلية بنجاح`
      );

      if (type === 'receive') setShowReceiveModal(false);
      else setShowIssueModal(false);

      setMovementWarehouseId('');
      setMovementItemId('');
      setMovementQty('');
      setMovementUnitCost('');
      setMovementReason('');
      setMovementExpenseAccountId('');
      setMovementMemo('');
      await loadData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطأ أثناء تسجيل الحركة المخزنية';
      setError(msg);
      setMovementError(msg);
    } finally {
      setActionLoading(false);
    }
  };

  const handleAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAdjust) return;
    setActionLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const direction = adjType === 'adjustment' ? adjDirection : 'decrease';
      const payload: Record<string, unknown> = {
        companyId: selectedCompanyId,
        warehouseId: adjWarehouseId,
        itemId: adjItemId,
        adjustmentType: adjType,
        direction,
        qty: Number(adjQty),
        reason: adjReason,
        memo: adjMemo || undefined,
        expenseAccountId: adjExpenseAccountId || undefined,
      };
      if (direction === 'increase') {
        payload.unitCost = Number(adjUnitCost);
        payload.costSource = adjCostSource;
      }

      const res = await apiFetch('/api/inventory/adjustments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || 'فشل تسجيل التسوية المخزنية');

      setSuccess(`تم تنفيذ التسوية المخزنية (${adjType}) وترحيل القيد المحاسبي بنجاح`);
      setShowAdjustmentModal(false);
      setAdjWarehouseId('');
      setAdjItemId('');
      setAdjQty('');
      setAdjUnitCost('');
      setAdjReason('');
      setAdjExpenseAccountId('');
      setAdjMemo('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطأ أثناء تسجيل التسوية المخزنية');
    } finally {
      setActionLoading(false);
    }
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMove) return;
    setActionLoading(true);
    setError(null);
    setSuccess(null);
    try {
      if (transferSourceWhId === transferDestWhId) {
        throw new Error('مستودع المصدر ومستودع الوجهة هما نفس المستودع');
      }
      const res = await apiFetch('/api/inventory/transfers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId: selectedCompanyId,
          sourceWarehouseId: transferSourceWhId,
          destWarehouseId: transferDestWhId,
          itemId: transferItemId,
          qty: Number(transferQty),
          memo: transferMemo,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error || 'فشل عملية التحويل بين المستودعين');

      setSuccess(`تم تحويل كمية (${transferQty}) بنجاح بين المستودعين وتحديث الأرصدة`);
      setShowTransferModal(false);
      setTransferSourceWhId('');
      setTransferDestWhId('');
      setTransferItemId('');
      setTransferQty('');
      setTransferMemo('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطأ أثناء تنفيذ التحويل المخزني');
    } finally {
      setActionLoading(false);
    }
  };

  if (cardItemId) {
    return (
      <ItemCardPanel
        companyId={selectedCompanyId}
        itemId={cardItemId}
        warehouses={warehouses}
        onClose={() => setCardItemId(null)}
        onQuickAction={!canMove ? undefined : (actionType, selectedItemId) => {
          if (actionType === 'receive') {
            setMovementItemId(selectedItemId);
            setShowReceiveModal(true);
          } else if (actionType === 'issue') {
            setMovementItemId(selectedItemId);
            setShowIssueModal(true);
          } else if (actionType === 'transfer') {
            setTransferItemId(selectedItemId);
            setShowTransferModal(true);
          }
          setCardItemId(null);
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6" dir="rtl">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-slate-900/90 border border-slate-800 rounded-2xl p-6 shadow-xl">
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shrink-0">
            <Boxes className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-white">إدارة المخزون والمستودعات (Inventory Core)</h3>
            <p className="text-xs text-slate-400">متابعة المستودعات، الأصناف، الأرصدة الحالية وحركات الاستلام والصرف</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Company Selector */}
          <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs text-slate-300">
            <Building2 className="w-4 h-4 text-slate-400" />
            <select
              value={selectedCompanyId}
              onChange={(e) => setSelectedCompanyId(e.target.value)}
              className="bg-transparent text-white focus:outline-none font-medium cursor-pointer"
            >
              {companies.map((c) => (
                <option key={c.id} value={c.id} className="bg-slate-900 text-white">
                  {c.nameAr} ({c.code})
                </option>
              ))}
            </select>
          </div>

          <button
            onClick={loadData}
            disabled={loading}
            className="p-2.5 bg-slate-950 border border-slate-800 hover:border-slate-700 rounded-xl text-slate-300 hover:text-white transition cursor-pointer"
            title="تحديث البيانات"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          {(canMove || canAdjust) && (
            <div className="flex flex-wrap items-center gap-2">
              {canMove && (
              <button
                onClick={() => setShowReceiveModal(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-emerald-600/20 transition cursor-pointer"
              >
                <TrendingUp className="w-3.5 h-3.5" />
                <span>إذن استلام</span>
              </button>
              )}

              {canMove && (
              <button
                onClick={() => { setDocumentInitialType('issue'); setShowDocumentModal(true); }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-rose-600/20 transition cursor-pointer"
              >
                <TrendingDown className="w-3.5 h-3.5" />
                <span>إذن صرف</span>
              </button>
              )}

              {canAdjust && (
              <button
                onClick={() => setShowAdjustmentModal(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-amber-600/20 transition cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>تسوية / إتلاف</span>
              </button>
              )}

              {canMove && (
              <button
                onClick={() => { setDocumentInitialType('transfer'); setShowDocumentModal(true); }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-indigo-600/20 transition cursor-pointer"
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                <span>إذن تحويل</span>
              </button>
              )}

              {(canMove || canAdjust) && (
              <button
                onClick={() => { setDocumentInitialType('issue'); setShowDocumentModal(true); }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-700 hover:bg-slate-600 text-white text-xs font-bold rounded-xl shadow-lg transition cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>مستند متعدد الأسطر</span>
              </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Alert Notifications */}
      {error && (
        <div className="p-4 bg-red-950/40 border border-red-800/60 rounded-xl text-red-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}
      {success && (
        <div className="p-4 bg-emerald-950/40 border border-emerald-800/60 rounded-xl text-emerald-300 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          <span>{success}</span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-800 pb-2">
        <button
          onClick={() => setActiveTab('balances')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'balances'
              ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
              : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <Boxes className="w-4 h-4" />
          <span>الأرصدة الحالية</span>
        </button>

        <button
          onClick={() => setActiveTab('warehouses')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'warehouses'
              ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
              : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <Building2 className="w-4 h-4" />
          <span>المستودعات ({warehouses.length})</span>
        </button>

        <button
          onClick={() => setActiveTab('items')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'items'
              ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
              : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <Package className="w-4 h-4" />
          <span>الأصناف ({items.length})</span>
        </button>

        <button
          onClick={() => setActiveTab('movements')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'movements'
              ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
              : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <History className="w-4 h-4" />
          <span>سجل الحركات ({movements.length})</span>
        </button>

        <button
          onClick={() => setActiveTab('transfers')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'transfers'
              ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
              : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <ArrowRightLeft className="w-4 h-4" />
          <span>التحويلات بين المستودعات</span>
        </button>

        <button
          onClick={() => setActiveTab('valuation')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'valuation'
              ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
              : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>تقييم المخزون والتكلفة</span>
        </button>
        <button
          onClick={() => setActiveTab('nrv')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'nrv'
              ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
              : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>صافي القيمة البيعية</span>
        </button>
        <button
          onClick={() => setActiveTab('stocktake')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'stocktake'
              ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
              : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>الجرد</span>
        </button>
        <button
          onClick={() => setActiveTab('ccissues')}
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'ccissues'
              ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
              : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>الصرف لمراكز التكلفة</span>
        </button>
        <button
          onClick={() => setActiveTab('supply')}
          data-testid="tab-supply"
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'supply'
              ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
              : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>قائمة التوريد والصلاحية</span>
        </button>
        <button
          onClick={() => setActiveTab('grouptransfers')}
          data-testid="tab-grouptransfers"
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
            activeTab === 'grouptransfers'
              ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
              : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>تحويل بين الشركات</span>
        </button>
      </div>

      {/* Tab Panels */}
      {activeTab === 'grouptransfers' && (
        <GroupTransfersPanel companyId={selectedCompanyId} />
      )}
      {activeTab === 'supply' && (
        <SupplyListPanel companyId={selectedCompanyId} />
      )}
      {activeTab === 'ccissues' && (
        <CostCenterIssuePanel companyId={selectedCompanyId} costCenters={costCenters} />
      )}
      {activeTab === 'stocktake' && (
        <StocktakePanel companyId={selectedCompanyId} userRole={userRole} permissions={permissions} />
      )}
      {activeTab === 'nrv' && <NrvPanel companyId={selectedCompanyId} canAdjust={canAdjust} />}
      {activeTab === 'valuation' && (
        <InventoryValuationPanel companyId={selectedCompanyId} userRole={userRole} permissions={permissions} />
      )}

      {(activeTab === 'balances' || activeTab === 'items' || activeTab === 'movements') && (
        <div className="flex items-center gap-2">
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="بحث بكود الصنف أو اسمه"
            data-testid="inventory-search"
            className="w-full md:w-80 px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
          />
          {searchText && (
            <button
              type="button"
              onClick={() => setSearchText('')}
              className="px-3 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold cursor-pointer"
            >
              مسح
            </button>
          )}
        </div>
      )}

      {activeTab === 'balances' && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                  <th className="py-3.5 px-4">المستودع</th>
                  <th className="py-3.5 px-4">كود الصنف</th>
                  <th className="py-3.5 px-4">اسم الصنف</th>
                  <th className="py-3.5 px-4 text-center">الكمية المتوفرة</th>
                  <th className="py-3.5 px-4 text-center">وحدة القياس</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-200">
                {filteredBalances.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-12 text-center text-slate-400">
                      لا توجد أرصدة مخزنية مسجلة حتى الآن. يمكنك استلام أصناف لإظهار الأرصدة.
                    </td>
                  </tr>
                ) : (
                  filteredBalances.map((b, idx) => (
                    <tr key={`${b.warehouseId}-${b.itemId}-${idx}`} className="hover:bg-slate-800/30 transition">
                      <td className="py-3.5 px-4 font-medium text-slate-200">
                        {b.warehouseNameAr} ({b.warehouseCode})
                      </td>
                      <td className="py-3.5 px-4 font-mono font-bold text-indigo-300">{b.itemCode}</td>
                      <td className="py-3.5 px-4 text-slate-200">{b.itemNameAr}</td>
                      <td className="py-3.5 px-4 text-center font-mono font-bold text-emerald-400 text-sm">
                        {b.qty}
                      </td>
                      <td className="py-3.5 px-4 text-center text-slate-400">{b.itemUom}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'warehouses' && (
        <div className="flex flex-col gap-4">
          <div className="flex justify-end">
            {canWrite && (
              <button
                onClick={() => setShowWarehouseModal(true)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-indigo-600/20 transition cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>إضافة مستودع جديد</span>
              </button>
            )}
          </div>

          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                  <th className="py-3.5 px-4">الكود</th>
                  <th className="py-3.5 px-4">اسم المستودع</th>
                  <th className="py-3.5 px-4">الفرع</th>
                  <th className="py-3.5 px-4 text-center">الحالة</th>
                  <th className="py-3.5 px-4 text-left">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-200">
                {warehouses.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-12 text-center text-slate-400">
                      لا توجد مستودعات مسجلة لهذه الشركة.
                    </td>
                  </tr>
                ) : (
                  warehouses.map((w) => {
                    const br = branches.find((b) => b.id === w.orgUnitId);
                    return (
                    <tr key={w.id} className="hover:bg-slate-800/30 transition">
                      <td className="py-3.5 px-4 font-mono font-bold text-indigo-300">{w.code}</td>
                      <td className="py-3.5 px-4 font-medium text-slate-200">{w.nameAr}</td>
                      <td className="py-3.5 px-4 text-slate-300">{br ? `${br.nameAr} (${br.code})` : '—'}</td>
                      <td className="py-3.5 px-4 text-center">
                        {w.isActive === false ? (
                          <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-950/60 border border-rose-800/80 text-rose-300">
                            معطل
                          </span>
                        ) : (
                          <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-950/60 border border-emerald-800/80 text-emerald-400">
                            نشط
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-left">
                        {canWrite && (
                          <button
                            onClick={() => setEditingWarehouse(w)}
                            className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-[11px] font-bold cursor-pointer"
                          >
                            تعديل
                          </button>
                        )}
                      </td>
                    </tr>
                  );})
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {editingWarehouse && (
        <EditRecordModal
          title={`تعديل المستودع ${editingWarehouse.code}`}
          initial={editingWarehouse}
          fields={[
            { key: 'nameAr', label: 'اسم المستودع (عربي)', required: true },
            { key: 'nameEn', label: 'الاسم بالإنجليزية' },
            {
              key: 'orgUnitId',
              label: 'الفرع / الوحدة التنظيمية',
              type: 'select',
              options: [
                { value: '', label: '-- بدون فرع --' },
                ...branches.map((b) => ({ value: b.id, label: `${b.nameAr} (${b.code})` })),
              ],
            },
            { key: 'isActive', label: 'نشط', type: 'checkbox' },
          ]}
          onClose={() => setEditingWarehouse(null)}
          onSave={async (v) => {
            const res = await apiFetch(`/api/inventory/warehouses/${editingWarehouse.id}`, {
              method: 'PUT',
              body: JSON.stringify({
                companyId: selectedCompanyId,
                nameAr: String(v.nameAr).trim(),
                nameEn: String(v.nameEn || '').trim() || undefined,
                orgUnitId: v.orgUnitId ? String(v.orgUnitId) : null,
                isActive: !!v.isActive,
              }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || data.error || 'فشل تعديل المستودع');
            setEditingWarehouse(null);
            setSuccess('تم تعديل المستودع');
            await loadData();
          }}
        />
      )}

      {editingItem && (
        <EditRecordModal
          title={`تعديل الصنف ${editingItem.code}`}
          initial={editingItem}
          fields={[
            { key: 'nameAr', label: 'اسم الصنف (عربي)', required: true },
            { key: 'nameEn', label: 'الاسم بالإنجليزية' },
            { key: 'isActive', label: 'نشط', type: 'checkbox' },
          ]}
          onClose={() => setEditingItem(null)}
          onSave={async (v) => {
            const res = await apiFetch(`/api/inventory/items/${editingItem.id}`, {
              method: 'PUT',
              body: JSON.stringify({
                companyId: selectedCompanyId,
                nameAr: String(v.nameAr).trim(),
                nameEn: String(v.nameEn || '').trim() || undefined,
                isActive: !!v.isActive,
              }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || data.error || 'فشل تعديل الصنف');
            setEditingItem(null);
            setSuccess('تم تعديل الصنف');
            await loadData();
          }}
        />
      )}

      {activeTab === 'items' && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-3">
            {canWrite && (
            <div className="flex justify-end">
              <button
                onClick={() => setShowItemModal(true)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-indigo-600/20 transition cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>إضافة صنف جديد</span>
              </button>
            </div>
            )}
            {canWrite && <ItemsCsvImport companyId={selectedCompanyId} onImported={() => loadData()} />}
          </div>

          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                  <th className="py-3.5 px-4">كود الصنف</th>
                  <th className="py-3.5 px-4">اسم الصنف</th>
                  <th className="py-3.5 px-4 text-center">وحدة القياس</th>
                  <th className="py-3.5 px-4 text-center">الحالة</th>
                  <th className="py-3.5 px-4 text-center">بطاقة الصنف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-200">
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-12 text-center text-slate-400">
                      لا توجد أصناف مسجلة في دليل المنتجات حتى الآن.
                    </td>
                  </tr>
                ) : (
                  filteredItems.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-800/30 transition">
                      <td className="py-3.5 px-4 font-mono font-bold text-indigo-300">
                        <button
                          onClick={() => setCardItemId(item.id)}
                          className="hover:underline cursor-pointer text-indigo-300 hover:text-indigo-200"
                        >
                          {item.code}
                        </button>
                      </td>
                      <td className="py-3.5 px-4 text-slate-200">{item.nameAr}</td>
                      <td className="py-3.5 px-4 text-center text-slate-400 font-mono">{item.uom}</td>
                      <td className="py-3.5 px-4 text-center">
                        {item.isActive === false ? (
                          <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-800 border border-slate-700 text-slate-400">
                            غير نشط
                          </span>
                        ) : (
                          <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-950/60 border border-emerald-800/80 text-emerald-400">
                            نشط
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-center">
                        {canWrite && (
                          <button
                            onClick={() => setEditingItem(item)}
                            className="px-2.5 py-1 mx-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-[11px] font-bold cursor-pointer"
                          >
                            تعديل
                          </button>
                        )}
                        <button
                          onClick={() => setCardItemId(item.id)}
                          className="px-2.5 py-1 bg-indigo-600/20 border border-indigo-500/30 text-indigo-300 hover:text-white hover:bg-indigo-600 rounded-lg text-xs font-semibold transition cursor-pointer inline-flex items-center gap-1"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>عرض البطاقة</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'movements' && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
          <table className="w-full text-right text-xs">
            <thead>
              <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                <th className="py-3.5 px-4">التاريخ والوقت</th>
                <th className="py-3.5 px-4">نوع الحركة</th>
                <th className="py-3.5 px-4">المستودع</th>
                <th className="py-3.5 px-4">الصنف</th>
                <th className="py-3.5 px-4 text-center">الكمية</th>
                <th className="py-3.5 px-4">ملاحظات</th>
                <th className="py-3.5 px-4">المستند</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 text-slate-200">
              {filteredMovements.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    لا توجد حركات مخزنية مسجلة.
                  </td>
                </tr>
              ) : (
                filteredMovements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-800/30 transition">
                    <td className="py-3.5 px-4 text-slate-400 font-mono text-[11px]">
                      {formatDateTime(m.createdAt)}
                    </td>
                    <td className="py-3.5 px-4">
                      {m.movementType === 'receive' || m.movementType === 'opening' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-950/60 border border-emerald-800/80 text-emerald-400">
                          <TrendingUp className="w-3 h-3" />
                          <span>{m.movementType === 'opening' ? 'رصيد افتتاحي (+)' : 'استلام (+)'}</span>
                        </span>
                      ) : m.movementType === 'issue' || m.movementType === 'sales_delivery' || m.movementType === 'purchase_return' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-950/60 border border-rose-800/80 text-rose-400">
                          <TrendingDown className="w-3 h-3" />
                          <span>
                            {m.movementType === 'sales_delivery'
                              ? 'تسليم مبيعات (-)'
                              : m.movementType === 'purchase_return'
                                ? 'مرتجع مشتريات (-)'
                                : 'صرف (-)'}
                          </span>
                        </span>
                      ) : m.movementType === 'adjustment' || m.movementType === 'write_off' || m.movementType === 'damage' || m.movementType === 'internal_consumption' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-purple-950/60 border border-purple-800/80 text-purple-300">
                          <Layers className="w-3 h-3" />
                          <span>{movementTypeLabel(m.movementType)}</span>
                        </span>
                      ) : m.movementType === 'transfer_out' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-950/60 border border-amber-800/80 text-amber-400">
                          <ArrowRightLeft className="w-3 h-3" />
                          <span>تحويل صادر (-)</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-indigo-950/60 border border-indigo-800/80 text-indigo-400">
                          <ArrowRightLeft className="w-3 h-3" />
                          <span>تحويل وارد (+)</span>
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-slate-300">{m.warehouseNameAr}</td>
                    <td className="py-3.5 px-4 text-slate-300">
                      {m.itemNameAr} ({m.itemCode})
                    </td>
                    <td className="py-3.5 px-4 text-center font-mono font-bold text-white">{m.qty}</td>
                    <td className="py-3.5 px-4 text-slate-400">{m.memo || '—'}</td>
                    <td className="py-3.5 px-4 text-slate-300">
                      {m.documentId ? (
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px]">{m.docNo}</span>
                          {m.docReversed ? (
                            <span className="text-[11px] text-amber-400">معكوس</span>
                          ) : m.docIsReversal ? (
                            <span className="text-[11px] text-slate-400">مستند عكس</span>
                          ) : canMove ? (
                            <button
                              data-testid={`reverse-doc-${m.docNo}`}
                              onClick={() => setReverseTarget({ documentId: m.documentId as string, docNo: m.docNo || '' })}
                              className="px-2 py-1 rounded-lg border border-rose-800/80 text-rose-400 text-[11px] hover:bg-rose-950/60 cursor-pointer"
                            >
                              عكس المستند
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === 'transfers' && (
        <div className="flex flex-col gap-4">
          <div className="flex justify-end">
            {canMove && (
              <button
                onClick={() => setShowTransferModal(true)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-indigo-600/20 transition cursor-pointer"
              >
                <ArrowRightLeft className="w-4 h-4" />
                <span>إجراء تحويل جديد بين المستودعات</span>
              </button>
            )}
          </div>

          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="bg-slate-950/60 border-b border-slate-800 text-slate-400 font-semibold">
                  <th className="py-3.5 px-4">التاريخ والوقت</th>
                  <th className="py-3.5 px-4">معرّف التحويل (Transfer ID)</th>
                  <th className="py-3.5 px-4">نوع الحركة</th>
                  <th className="py-3.5 px-4">المستودع</th>
                  <th className="py-3.5 px-4">الصنف</th>
                  <th className="py-3.5 px-4 text-center">الكمية</th>
                  <th className="py-3.5 px-4">ملاحظات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-200">
                {movements.filter((m) => m.transferId || m.movementType === 'transfer_out' || m.movementType === 'transfer_in').length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400">
                      لا توجد عمليات تحويل مخزني مسجلة حتى الآن.
                    </td>
                  </tr>
                ) : (
                  movements
                    .filter((m) => m.transferId || m.movementType === 'transfer_out' || m.movementType === 'transfer_in')
                    .map((m) => (
                      <tr key={m.id} className="hover:bg-slate-800/30 transition">
                        <td className="py-3.5 px-4 text-slate-400 font-mono text-[11px]">
                          {formatDateTime(m.createdAt)}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-indigo-300 text-[11px]">
                          {m.transferId ? 'تحويل مخزني' : '—'}
                        </td>
                        <td className="py-3.5 px-4">
                          {m.movementType === 'transfer_out' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-950/60 border border-amber-800/80 text-amber-400">
                              <ArrowRightLeft className="w-3 h-3" />
                              <span>تحويل صادر (-)</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-indigo-950/60 border border-indigo-800/80 text-indigo-400">
                              <ArrowRightLeft className="w-3 h-3" />
                              <span>تحويل وارد (+)</span>
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-slate-300">{m.warehouseNameAr}</td>
                        <td className="py-3.5 px-4 text-slate-300">
                          {m.itemNameAr} ({m.itemCode})
                        </td>
                        <td className="py-3.5 px-4 text-center font-mono font-bold text-white">{m.qty}</td>
                        <td className="py-3.5 px-4 text-slate-400">{m.memo || '—'}</td>
                      </tr>
                    ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Warehouse Modal */}
      {showWarehouseModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="font-bold text-white text-sm">إضافة مستودع جديد</h4>
              <button onClick={() => setShowWarehouseModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateWarehouse} className="flex flex-col gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">كود المستودع *</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: WH-MAIN"
                  value={whCode}
                  onChange={(e) => setWhCode(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">اسم المستودع (بالعربية) *</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: المستودع الرئيسي"
                  value={whNameAr}
                  onChange={(e) => setWhNameAr(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الفرع / الوحدة التنظيمية (اختياري)</label>
                <select
                  value={whOrgUnitId}
                  onChange={(e) => setWhOrgUnitId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                  data-testid="warehouse-org-unit"
                >
                  <option value="">-- بدون فرع --</option>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>{b.nameAr} ({b.code})</option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800 mt-2">
                <button
                  type="button"
                  onClick={() => setShowWarehouseModal(false)}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-5 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold shadow-lg shadow-indigo-600/20 disabled:opacity-50"
                >
                  {actionLoading ? 'جاري الحفظ...' : 'حفظ المستودع'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Item Modal */}
      {showItemModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="font-bold text-white text-sm">إضافة صنف جديد</h4>
              <button onClick={() => setShowItemModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateItem} className="flex flex-col gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">كود الصنف *</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: ITEM-101"
                  value={itemCode}
                  onChange={(e) => setItemCode(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">اسم الصنف (بالعربية) *</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: منتج تجريبي أ"
                  value={itemNameAr}
                  onChange={(e) => setItemNameAr(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">وحدة القياس</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: وحدة، قطعة، كجم"
                  value={itemUom}
                  onChange={(e) => setItemUom(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              {itemCustomFields.length > 0 && (
                <div className="pt-3 border-t border-slate-800 flex flex-col gap-3">
                  <h5 className="text-xs font-bold text-indigo-300">بيانات إضافية</h5>
                  <DynamicFieldGroup
                    fields={itemCustomFields}
                    values={itemCustomValues}
                    errors={itemCustomErrors}
                    onChange={(fid, val) => {
                      setItemCustomValues((prev) => ({ ...prev, [fid]: val }));
                      setItemCustomErrors((prev) => {
                        if (!prev[fid]) return prev;
                        const next = { ...prev };
                        delete next[fid];
                        return next;
                      });
                    }}
                    disabled={actionLoading}
                  />
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800 mt-2">
                <button
                  type="button"
                  onClick={() => setShowItemModal(false)}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-5 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold shadow-lg shadow-indigo-600/20 disabled:opacity-50"
                >
                  {actionLoading ? 'جاري الحفظ...' : 'حفظ الصنف'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showDocumentModal && (
        <StockDocumentModal
          companyId={selectedCompanyId}
          warehouses={warehouses}
          items={items}
          initialType={documentInitialType}
          onClose={() => setShowDocumentModal(false)}
          onDone={async (message) => {
            setShowDocumentModal(false);
            setSuccess(message);
            await loadData();
          }}
        />
      )}

      {/* Movement Modal (Receive / Issue) */}
      {(showReceiveModal || showIssueModal) && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="font-bold text-white text-sm">
                {showReceiveModal ? 'إذن استلام بضاعة (+)' : 'إذن صرف بضاعة (-)'}
              </h4>
              <button
                onClick={() => {
                  setShowReceiveModal(false);
                  setShowIssueModal(false);
                }}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={(e) => handleMovement(showReceiveModal ? 'receive' : 'issue', e)} className="flex flex-col gap-3">
              {movementError && (
                <div role="alert" data-testid="movement-modal-error" className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-semibold">
                  {movementError}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">المستودع *</label>
                <select
                  required
                  value={movementWarehouseId}
                  onChange={(e) => setMovementWarehouseId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="">-- اختر المستودع --</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.nameAr} ({w.code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الصنف *</label>
                <select
                  required
                  value={movementItemId}
                  onChange={(e) => setMovementItemId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="">-- اختر الصنف --</option>
                  {items.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.nameAr} ({i.code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الكمية *</label>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  required
                  data-testid="movement-qty"
                  placeholder="مثال: 10"
                  value={movementQty}
                  onChange={(e) => setMovementQty(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 font-mono"
                />
              </div>

              {showReceiveModal && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">تكلفة الوحدة المعتمدة *</label>
                    <input
                      type="number"
                      step="0.0001"
                      min="0.0001"
                      required
                      data-testid="movement-unit-cost"
                      placeholder="مثال: 100.00"
                      value={movementUnitCost}
                      onChange={(e) => setMovementUnitCost(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">مصدر التكلفة (Cost Source) *</label>
                    <select
                      required
                      value={movementCostSource}
                      onChange={(e) => setMovementCostSource(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                    >
                      <option value="APPROVED_VALUATION">تقييم معتمد (APPROVED_VALUATION)</option>
                      <option value="SUPPLIER_QUOTE">عرض سعر مورد (SUPPLIER_QUOTE)</option>
                      <option value="PURCHASE_ORDER">أمر شراء (PURCHASE_ORDER)</option>
                      <option value="PHYSICAL_COUNT">جرد فعلي معتمد (PHYSICAL_COUNT)</option>
                    </select>
                    {clearingConfigured === false && movementCostSource !== 'PHYSICAL_COUNT' && !movementExpenseAccountId && (
                      <p className="mt-1 text-[11px] text-amber-300" data-testid="receipt-no-clearing-warning">
                        حساب "المشتريات المعلقة" غير مضبوط في إعدادات الشركة، فسيُقيَّد مقابل هذا الاستلام على حساب التسويات. اضبطه من إعدادات الشركة أو اختر الحساب المقابل بنفسك.
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1">تاريخ الصلاحية (اختياري، يترك فارغا للأصناف بدون صلاحية)</label>
                    <input
                      type="date"
                      value={movementExpiryDate}
                      onChange={(e) => setMovementExpiryDate(e.target.value)}
                      data-testid="receive-expiry"
                      className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">سبب الحركة (إلزامي) *</label>
                <input
                  type="text"
                  required
                  data-testid="movement-reason"
                  placeholder="مثال: استلام رصيد تكميلي معتمد / صرف للتشغيل"
                  value={movementReason}
                  onChange={(e) => setMovementReason(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              {showIssueModal && (
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">مركز التكلفة (اختياري)</label>
                  <select
                    value={movementCostCenterId}
                    onChange={(e) => setMovementCostCenterId(e.target.value)}
                    data-testid="issue-cost-center"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                  >
                    <option value="">-- بدون مركز تكلفة --</option>
                    {costCenters.map((c) => (
                      <option key={c.id} value={c.id}>{c.nameAr} ({c.code})</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الحساب المقابل (اختياري — الافتراضي: المشتريات المعلقة للبضاعة المشتراة، وحساب التسويات للجرد)</label>
                <select
                  value={movementExpenseAccountId}
                  onChange={(e) => setMovementExpenseAccountId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                >
                  <option value="">-- استخدام الحساب الافتراضي حسب نوع العملية --</option>
                  {counterAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} - {a.nameAr}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظات / بيان الحركة</label>
                <input
                  type="text"
                  placeholder="بيان اختياري"
                  value={movementMemo}
                  onChange={(e) => setMovementMemo(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800 mt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowReceiveModal(false);
                    setShowIssueModal(false);
                  }}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className={`px-5 py-2 text-white rounded-xl text-xs font-bold shadow-lg disabled:opacity-50 ${
                    showReceiveModal ? 'bg-emerald-600 shadow-emerald-600/20' : 'bg-rose-600 shadow-rose-600/20'
                  }`}
                >
                  {actionLoading ? 'جاري التنفيذ...' : showReceiveModal ? 'تأكيد الاستلام' : 'تأكيد الصرف'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Controlled Stock Adjustment Modal */}
      {showAdjustmentModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="font-bold text-white text-sm">إذن تسوية مخزنية / إتلاف / صرف داخلي</h4>
              <button onClick={() => setShowAdjustmentModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAdjustment} className="flex flex-col gap-3">
              <select
                required
                value={adjWarehouseId}
                onChange={(e) => setAdjWarehouseId(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white"
              >
                <option value="">-- اختر المستودع * --</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.nameAr} ({w.code})
                  </option>
                ))}
              </select>

              <select
                required
                value={adjItemId}
                onChange={(e) => setAdjItemId(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white"
              >
                <option value="">-- اختر الصنف * --</option>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.nameAr} ({i.code})
                  </option>
                ))}
              </select>

              <div className="grid grid-cols-2 gap-2">
                <select
                  value={adjType}
                  onChange={(e) => {
                    const nextType = e.target.value as any;
                    setAdjType(nextType);
                    if (nextType !== 'adjustment') setAdjDirection('decrease');
                  }}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white"
                >
                  <option value="adjustment">تسوية جردية (adjustment)</option>
                  <option value="write_off">إعدام / شطب (write_off)</option>
                  <option value="damage">تلف مخزني (damage)</option>
                  <option value="internal_consumption">صرف داخلي (internal_consumption)</option>
                </select>

                <select
                  value={adjType === 'adjustment' ? adjDirection : 'decrease'}
                  disabled={adjType !== 'adjustment'}
                  onChange={(e) => setAdjDirection(e.target.value as any)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white disabled:opacity-50"
                >
                  <option value="decrease">عجز / تخفيض (-)</option>
                  <option value="increase">زيادة / إضافة (+)</option>
                </select>
              </div>

              <input
                type="number"
                step="0.0001"
                min="0.0001"
                required
                placeholder="الكمية *"
                value={adjQty}
                onChange={(e) => setAdjQty(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono"
              />

              {adjType === 'adjustment' && adjDirection === 'increase' && (
                <>
                  <input
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    required
                    placeholder="تكلفة الوحدة المعتمدة للزيادة *"
                    value={adjUnitCost}
                    onChange={(e) => setAdjUnitCost(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white font-mono"
                  />
                  <select
                    value={adjCostSource}
                    onChange={(e) => setAdjCostSource(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white"
                  >
                    <option value="COUNT_SURPLUS_VALUATION">تقييم زيادة جردية (COUNT_SURPLUS_VALUATION)</option>
                    <option value="APPROVED_VALUATION">تقييم معتمد (APPROVED_VALUATION)</option>
                  </select>
                </>
              )}

              <input
                type="text"
                required
                placeholder="سبب التسوية (إلزامي) *"
                value={adjReason}
                onChange={(e) => setAdjReason(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white"
              />

              <select
                value={adjExpenseAccountId}
                onChange={(e) => setAdjExpenseAccountId(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white"
              >
                <option value="">-- حساب المصروف / التسوية (اختياري) --</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} - {a.nameAr}
                  </option>
                ))}
              </select>

              <input
                type="text"
                placeholder="ملاحظات إضافية"
                value={adjMemo}
                onChange={(e) => setAdjMemo(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white"
              />

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowAdjustmentModal(false)}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold"
                >
                  إلغاء
                </button>
                <button type="submit" disabled={actionLoading} className="px-5 py-2 bg-amber-600 text-white rounded-xl text-xs font-bold">
                  {actionLoading ? 'جاري الترحيل...' : 'اعتماد التسوية'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Transfer Modal */}
      {reverseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" dir="rtl" data-testid="reverse-doc-modal">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl p-5 w-full max-w-md flex flex-col gap-3">
            <h3 className="text-white font-bold text-sm">عكس المستند {reverseTarget.docNo}</h3>
            <p className="text-slate-400 text-xs">
              سيُنشأ مستند معاكس يعيد الكمية والقيمة والقيد المحاسبي معًا. لا يمكن عكس المستند أكثر من مرة.
            </p>
            <input
              data-testid="reverse-doc-reason"
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="سبب العكس (مطلوب)"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => { setReverseTarget(null); setReverseReason(''); }}
                className="px-3 py-2 text-xs text-slate-300 border border-slate-700 rounded-xl cursor-pointer"
              >
                إلغاء
              </button>
              <button
                data-testid="reverse-doc-confirm"
                disabled={reversing || !reverseReason.trim()}
                onClick={submitReverse}
                className="px-3 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-500 rounded-xl disabled:opacity-50 cursor-pointer"
              >
                {reversing ? 'جارٍ العكس...' : 'تأكيد العكس'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showTransferModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="font-bold text-white text-sm">إذن تحويل بين مستودعين</h4>
              <button onClick={() => setShowTransferModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleTransfer} className="flex flex-col gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">مستودع المصدر (من) *</label>
                <select
                  required
                  value={transferSourceWhId}
                  onChange={(e) => setTransferSourceWhId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="">-- اختر مستودع المصدر --</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.nameAr} ({w.code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">مستودع الوجهة (إلى) *</label>
                <select
                  required
                  value={transferDestWhId}
                  onChange={(e) => setTransferDestWhId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="">-- اختر مستودع الوجهة --</option>
                  {warehouses
                    .filter((w) => w.id !== transferSourceWhId)
                    .map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.nameAr} ({w.code})
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الصنف *</label>
                <select
                  required
                  value={transferItemId}
                  onChange={(e) => setTransferItemId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="">-- اختر الصنف --</option>
                  {items.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.nameAr} ({i.code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">الكمية المراد تحويلها *</label>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  required
                  placeholder="مثال: 5"
                  value={transferQty}
                  onChange={(e) => setTransferQty(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500 font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">ملاحظات / سبب التحويل</label>
                <input
                  type="text"
                  placeholder="ملاحظات اختيارية"
                  value={transferMemo}
                  onChange={(e) => setTransferMemo(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800 mt-2">
                <button
                  type="button"
                  onClick={() => setShowTransferModal(false)}
                  className="px-4 py-2 bg-slate-800 text-slate-300 rounded-xl text-xs font-semibold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-5 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold shadow-lg shadow-indigo-600/20 disabled:opacity-50"
                >
                  {actionLoading ? 'جاري التحويل...' : 'تأكيد التحويل'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
