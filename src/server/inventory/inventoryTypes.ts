import type { CustomFieldValueInput } from '../customization/customFieldTypes.js';

export interface Warehouse {
  id: string;
  companyId: string;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  orgUnitId?: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface CreateWarehouseInput {
  code: string;
  nameAr: string;
  nameEn?: string;
  orgUnitId?: string | null;
}

export interface UpdateWarehouseInput {
  nameAr?: string;
  nameEn?: string | null;
  orgUnitId?: string | null;
  isActive?: boolean;
}

export interface UpdateItemInput {
  nameAr?: string;
  nameEn?: string | null;
  isActive?: boolean;
}

export interface Item {
  id: string;
  companyId: string;
  code: string;
  nameAr: string;
  nameEn?: string | null;
  uom: string;
  isActive: boolean;
  createdAt: string;
}

export interface CreateItemInput {
  code: string;
  nameAr: string;
  nameEn?: string;
  uom?: string;
  customValues?: CustomFieldValueInput[];
}

export interface StockBalance {
  companyId: string;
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

export type MovementType =
  | 'receive'
  | 'issue'
  | 'transfer_out'
  | 'transfer_in'
  | 'transfer'
  | 'purchase_return'
  | 'sales_delivery'
  | 'sales_return'
  | 'adjustment'
  | 'write_off'
  | 'damage'
  | 'internal_consumption'
  | 'opening';

export interface StockMovement {
  id: string;
  companyId: string;
  warehouseId: string;
  warehouseCode?: string;
  warehouseNameAr?: string;
  itemId: string;
  itemCode?: string;
  itemNameAr?: string;
  movementType: MovementType;
  qty: number;
  memo?: string | null;
  transferId?: string | null;
  contraAccountId?: string | null;
  documentId?: string | null;
  docNo?: string | null;
  docReversed?: boolean;
  docIsReversal?: boolean;
  createdBy?: string | null;
  createdAt: string;
}

export interface RecordMovementInput {
  warehouseId: string;
  itemId: string;
  qty: number;
  unitCost?: number;
  costSource?: string;
  reason?: string;
  memo?: string;
  entryDate?: string;
  expenseAccountId?: string;
  /** Optional cost center (org unit of type cost_center) the issue is charged to. Issues only. */
  costCenterId?: string;
  /** Optional expiry date (YYYY-MM-DD) for receipts only. */
  expiryDate?: string;
  /** Issues only: issue at the cost of this original manual receipt movement (reversal of a receipt document). */
  fromReceiptMovementId?: string;
  /**
   * Issues only: the movement type written to inv_stock_movements. Default 'issue' (صرف مخزني يدوي).
   * An intercompany shipment is NOT consumption, so it records 'transfer_out' and its journal memo
   * says transfer rather than manual issue - otherwise every group transfer pollutes the issue and
   * consumption reports with a document type it is not. 'transfer_out' is already allowed by the
   * movement_type CHECK in migration 020, so this needs no migration.
   */
  movementType?: Extract<MovementType, 'issue' | 'transfer_out'>;
  /** Issues only: the valuation source type. Default 'MANUAL_ISSUE'. */
  valuationSourceType?: string;
}

export type StockAdjustmentKind = 'adjustment' | 'write_off' | 'damage' | 'internal_consumption';
export type StockAdjustmentDirection = 'increase' | 'decrease';

export interface StockAdjustmentInput {
  warehouseId: string;
  itemId: string;
  adjustmentType: StockAdjustmentKind;
  direction: StockAdjustmentDirection;
  qty: number;
  unitCost?: number;
  costSource?: string;
  reason: string;
  memo?: string;
  entryDate?: string;
  expenseAccountId?: string;
  /** Decrease only: the original increase-adjustment movement being reversed (consumes that layer at its own cost). */
  fromAdjustmentMovementId?: string;
}

export interface TransferInput {
  itemId: string;
  sourceWarehouseId: string;
  destWarehouseId: string;
  qty: number;
  memo?: string;
}

