import type { StockDocumentInput, StockDocumentResult } from './stockDocumentService.js';
import { defaultStockDocumentService } from './stockDocumentService.js';

/**
 * A single receive / issue / adjustment is posted as a ONE-LINE stock document, so it gets a document
 * number and the "reverse document" button like any other document. Old movements (posted before this)
 * are left untouched. To roll the change back, route the three endpoints back to defaultStockService.
 */
export type SingleLineKind = 'receipt' | 'issue' | 'adjustment';

const LINE_PREFIX = /^السطر 1: /;

/** The user posted one line, so "line 1:" in an error is noise for them. */
export function stripSingleLinePrefix(message: string): string {
  return typeof message === 'string' ? message.replace(LINE_PREFIX, '') : message;
}

export function buildSingleLineDocument(kind: SingleLineKind, companyId: string, b: Record<string, any>): StockDocumentInput {
  void companyId;
  const num = (v: any) => (v !== undefined && v !== null && v !== '' ? Number(v) : undefined);
  const line: StockDocumentInput['lines'][number] = {
    itemId: b.itemId,
    qty: Number(b.qty),
    reason: b.reason,
    memo: undefined,
  };
  if (kind !== 'issue') {
    line.unitCost = num(b.unitCost);
    line.costSource = b.costSource;
  }
  if (kind === 'receipt') line.expiryDate = b.expiryDate || undefined;
  if (kind === 'adjustment') line.direction = b.direction;
  return {
    docType: kind,
    warehouseId: b.warehouseId,
    reason: b.reason,
    memo: b.memo,
    costSource: kind === 'issue' ? undefined : b.costSource,
    entryDate: b.entryDate,
    expenseAccountId: b.expenseAccountId,
    costCenterId: kind === 'issue' ? b.costCenterId : undefined,
    adjustmentType: kind === 'adjustment' ? b.adjustmentType : undefined,
    lines: [line],
  };
}

export async function postSingleLineDocument(
  kind: SingleLineKind,
  companyId: string,
  body: Record<string, any>,
  actorId: string
): Promise<StockDocumentResult & { movementId: string | null; journalEntryId: string | null }> {
  try {
    const r = await defaultStockDocumentService.postDocument(companyId, buildSingleLineDocument(kind, companyId, body), actorId);
    const first = r.lines[0];
    return { ...r, movementId: first?.movementIds?.[0] ?? null, journalEntryId: first?.journalEntryId ?? null };
  } catch (err: any) {
    if (err && typeof err.message === 'string') err.message = stripSingleLinePrefix(err.message);
    throw err;
  }
}
