export interface Supplier {
  id: string;
  companyId: string;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface CreateSupplierInput {
  code: string;
  nameAr: string;
  nameEn?: string;
}

export type GrnStatus = 'draft' | 'posted';

export interface GrnLine {
  id: string;
  grnId: string;
  companyId: string;
  itemId: string;
  itemCode?: string;
  itemNameAr?: string;
  itemUom?: string;
  qty: number;
  unitCost?: number | null;
  lineNo: number;
}

export interface GrnHeader {
  id: string;
  companyId: string;
  supplierId: string;
  supplierCode?: string;
  supplierNameAr?: string;
  warehouseId: string;
  warehouseCode?: string;
  warehouseNameAr?: string;
  status: GrnStatus;
  grnNo?: string | null;
  postedAt?: string | null;
  postedBy?: string | null;
  memo?: string | null;
  poId?: string | null;
  createdBy?: string | null;
  createdAt: string;
  journalEntryId?: string | null;
  lines?: GrnLine[];
}

export interface CreateGrnLineInput {
  itemId: string;
  qty: number;
  unitCost?: number;
}

export interface CreateGrnInput {
  orgUnitId?: string | null;
  supplierId: string;
  warehouseId: string;
  memo?: string;
  lines: CreateGrnLineInput[];
}

export type PoStatus = 'draft' | 'approved' | 'closed' | 'cancelled';

export interface PoLine {
  id: string;
  poId: string;
  companyId: string;
  itemId: string;
  itemCode?: string;
  itemNameAr?: string;
  itemUom?: string;
  qty: number;
  unitCost?: number | null;
  receivedQty: number;
  lineNo: number;
}

export interface PurchaseOrder {
  id: string;
  companyId: string;
  supplierId: string;
  supplierCode?: string;
  supplierNameAr?: string;
  status: PoStatus;
  poNo?: string | null;
  orderDate: string;
  expectedDate?: string | null;
  memo?: string | null;
  approvedAt?: string | null;
  approvedBy?: string | null;
  closedAt?: string | null;
  closedBy?: string | null;
  createdBy?: string | null;
  createdAt: string;
  lines?: PoLine[];
}

export interface CreatePoLineInput {
  itemId: string;
  qty: number;
  unitCost?: number;
}

export interface CreatePoInput {
  supplierId: string;
  expectedDate?: string;
  memo?: string;
  lines: CreatePoLineInput[];
}

export type SupplierInvoiceStatus = 'draft' | 'posted' | 'cancelled';

export interface SupplierInvoiceLine {
  id: string;
  invoiceId: string;
  companyId: string;
  grnLineId: string;
  itemId: string;
  itemCode?: string;
  itemNameAr?: string;
  itemUom?: string;
  qty: number;
  unitCost: number;
  lineNo: number;
}

export interface SupplierInvoice {
  id: string;
  companyId: string;
  supplierId: string;
  supplierCode?: string;
  supplierNameAr?: string;
  status: SupplierInvoiceStatus;
  invoiceNo?: string | null;
  supplierInvoiceNo: string;
  invoiceDate: string;
  dueDate?: string | null;
  memo?: string | null;
  journalEntryId?: string | null;
  journalEntryNo?: string | null;
  postedAt?: string | null;
  postedBy?: string | null;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
  lines?: SupplierInvoiceLine[];
}

export interface CreateSupplierInvoiceLineInput {
  grnLineId: string;
  qty: number;
  unitCost: number;
}

export interface CreateSupplierInvoiceInput {
  orgUnitId?: string | null;
  supplierId: string;
  supplierInvoiceNo: string;
  invoiceDate?: string;
  dueDate?: string;
  memo?: string;
  lines: CreateSupplierInvoiceLineInput[];
}

export interface OutstandingGrnLineRow {
  grnLineId: string;
  grnId: string;
  grnNo: string | null;
  supplierId: string;
  itemId: string;
  itemCode: string;
  itemNameAr: string;
  itemUom: string;
  grnQty: number;
  unitCost: number;
  invoicedQty: number;
  remainingQty: number;
}
