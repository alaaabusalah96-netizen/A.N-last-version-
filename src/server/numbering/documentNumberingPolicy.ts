import { DbExecutor } from '../db/types.js';
import { withTenantTransaction } from '../db/transactionManager.js';
import { ValidationError } from '../http/errors.js';
import { defaultAuditService } from '../audit/auditService.js';

/**
 * Per-company document numbering policies (table document_numbering_policies, migration 143).
 *
 * Before this module the table existed but nothing read it: every allocation used a prefix hardcoded at the
 * call site and a fixed width of 6. Now the allocator resolves the company's policy for the document type and
 * uses its prefix and width, and the policy is editable through the company settings API.
 *
 * What the allocator honours today, per policy row:
 *   prefix             - the text before the dash
 *   number_width       - zero padding of the counter
 *   fiscal_year_reset  - a new counter per fiscal year (see below)
 * `mode` and `allocation_point` are stored, validated for internal consistency and returned by the API, but the
 * allocation PHASE of each document type is still the one the calling service implements. They are reported with
 * enforced:false so nobody reads them as a switch that is already wired. Flipping a document type between
 * creation-time and posting-time allocation is a change in that service, not a configuration change.
 *
 * Fiscal-year reset: the counter row is keyed by `<docType>:<fiscalYearCode>` while the reset is on, so each year
 * starts its own counter. A company that turns the reset on mid-year keeps counting from where it is: the first
 * allocation of the current year seeds the year-keyed row from the un-keyed one, because restarting at 1 mid-year
 * would collide with numbers already printed this year (unique indexes on the document tables).
 */

export type NumberingMode = 'gapless_posted' | 'gapped_draft';
export type AllocationPoint = 'on_posting' | 'on_creation';

export interface DocumentNumberingPolicy {
  docType: string;
  mode: NumberingMode;
  prefix: string;
  numberWidth: number;
  allocationPoint: AllocationPoint;
  fiscalYearReset: boolean;
  /** true when the row exists in document_numbering_policies, false when these are the code defaults. */
  configured: boolean;
  /** which policy fields the allocator actually applies today. mode and allocationPoint are not wired yet. */
  applied: {
    prefix: boolean;
    numberWidth: boolean;
    fiscalYearReset: boolean;
    mode: boolean;
    allocationPoint: boolean;
  };
}

export interface DocumentNumberingDefaults {
  prefix: string;
  width: number;
  mode: NumberingMode;
  allocationPoint: AllocationPoint;
}

/** The document types that allocate a number through this module, with the defaults the code used before policies. */
export const NUMBERING_DOC_TYPE_DEFAULTS: Readonly<Record<string, DocumentNumberingDefaults>> = Object.freeze({
  journal_entry: { prefix: 'JE', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  sales_invoice: { prefix: 'SINV', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  sales_return: { prefix: 'SRTN', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  sales_delivery: { prefix: 'DLV', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  customer_collection: { prefix: 'COL', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  purchase_order: { prefix: 'PO', width: 6, mode: 'gapped_draft', allocationPoint: 'on_creation' },
  purchase_invoice: { prefix: 'PINV', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  purchase_return: { prefix: 'PRTN', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  supplier_payment: { prefix: 'SPAY', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  supplier_credit_refund: { prefix: 'SCRF', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  supplier_credit_note: { prefix: 'SCN', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  goods_receipt: { prefix: 'GRN', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  adjustment_note: { prefix: 'ADJN', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  custody: { prefix: 'CUS', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  cash_receipt: { prefix: 'CRV', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  cash_payment: { prefix: 'CPV', width: 6, mode: 'gapless_posted', allocationPoint: 'on_posting' },
  'sales_document:quotation': { prefix: 'QUO', width: 6, mode: 'gapped_draft', allocationPoint: 'on_creation' },
  'sales_document:order': { prefix: 'SO', width: 6, mode: 'gapped_draft', allocationPoint: 'on_creation' },
  'stock_document:receipt': { prefix: 'SR', width: 6, mode: 'gapped_draft', allocationPoint: 'on_creation' },
  'stock_document:issue': { prefix: 'SI', width: 6, mode: 'gapped_draft', allocationPoint: 'on_creation' },
  'stock_document:adjustment': { prefix: 'SA', width: 6, mode: 'gapped_draft', allocationPoint: 'on_creation' },
  'stock_document:transfer': { prefix: 'ST', width: 6, mode: 'gapped_draft', allocationPoint: 'on_creation' },
  fleet_trip: { prefix: 'TRP', width: 5, mode: 'gapped_draft', allocationPoint: 'on_creation' },
  fleet_expense: { prefix: 'FEX', width: 5, mode: 'gapped_draft', allocationPoint: 'on_creation' },
});

export const DEFAULT_NUMBER_WIDTH = 6;
export const MAX_NUMBER_WIDTH = 12;
const PREFIX_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_/-]{0,19}$/;

export function isKnownNumberingDocType(docType: string): boolean {
  return Object.prototype.hasOwnProperty.call(NUMBERING_DOC_TYPE_DEFAULTS, docType);
}

function defaultsFor(docType: string, callerPrefix?: string): DocumentNumberingDefaults {
  const known = NUMBERING_DOC_TYPE_DEFAULTS[docType];
  if (known) return known;
  // Unknown document type: keep the prefix the call site has always used and the historical width.
  return {
    prefix: callerPrefix || 'DOC',
    width: DEFAULT_NUMBER_WIDTH,
    mode: 'gapless_posted',
    allocationPoint: 'on_posting',
  };
}

function toPolicy(docType: string, row: any | undefined, callerPrefix?: string): DocumentNumberingPolicy {
  const base = defaultsFor(docType, callerPrefix);
  return {
    docType,
    mode: (row?.mode as NumberingMode) || base.mode,
    prefix: (row?.prefix as string) || base.prefix,
    numberWidth: row?.number_width != null ? Number(row.number_width) : base.width,
    allocationPoint: (row?.allocation_point as AllocationPoint) || base.allocationPoint,
    fiscalYearReset: row?.fiscal_year_reset != null ? Boolean(row.fiscal_year_reset) : false,
    configured: !!row,
    applied: { prefix: true, numberWidth: true, fiscalYearReset: true, mode: false, allocationPoint: false },
  };
}

// Policy reads sit in front of every document creation, so they are cached per (company, docType).
// The TTL bounds staleness in a multi-instance deployment; an upsert through this module invalidates immediately
// on the instance that served the write. Values are copied out, never handed out by reference.
const POLICY_TTL_MS = 30_000;
interface CachedPolicy { value: DocumentNumberingPolicy; expiresAt: number }
const policyCache = new Map<string, CachedPolicy>();

export function invalidateNumberingPolicyCache(companyId?: string, docType?: string): void {
  if (!companyId) { policyCache.clear(); return; }
  if (docType) { policyCache.delete(`${companyId}:${docType}`); return; }
  const prefix = `${companyId}:`;
  for (const key of policyCache.keys()) if (key.startsWith(prefix)) policyCache.delete(key);
}

function copyPolicy(p: DocumentNumberingPolicy): DocumentNumberingPolicy {
  return { ...p, applied: { ...p.applied } };
}

/** Effective policy for one (company, docType): the company's row if it exists, otherwise the code defaults. */
export async function resolveDocumentNumberingPolicy(
  executor: DbExecutor,
  companyId: string,
  docType: string,
  callerPrefix?: string
): Promise<DocumentNumberingPolicy> {
  const key = `${companyId}:${docType}`;
  const cached = policyCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return copyPolicy(cached.value);

  let row: any | undefined;
  try {
    const res = await executor.query<any>(
      `SELECT mode, prefix, number_width, allocation_point, fiscal_year_reset
       FROM document_numbering_policies
       WHERE company_id = $1 AND doc_type = $2`,
      [companyId, docType]
    );
    row = res.rows[0];
  } catch (err: any) {
    // 42P01 = document_numbering_policies not created yet (deploy order: code before migration 143). The code
    // defaults are exactly the policy a company without a row gets, so allocation keeps working instead of
    // failing the request with a 500. Same tolerance fiscalYearStart already has for company_settings.
    if (err?.code !== '42P01') throw err;
    row = undefined;
  }
  const policy = toPolicy(docType, row, callerPrefix);
  policyCache.set(key, { value: policy, expiresAt: Date.now() + POLICY_TTL_MS });
  return copyPolicy(policy);
}

/** Every document type the module knows, with the company's policy merged over the code defaults. */
export async function listDocumentNumberingPolicies(
  executor: DbExecutor,
  companyId: string
): Promise<DocumentNumberingPolicy[]> {
  const res = await executor.query<any>(
    `SELECT doc_type, mode, prefix, number_width, allocation_point, fiscal_year_reset
     FROM document_numbering_policies
     WHERE company_id = $1`,
    [companyId]
  );
  const byType = new Map<string, any>((res.rows || []).map((r: any) => [String(r.doc_type), r]));
  const out: DocumentNumberingPolicy[] = [];
  for (const docType of Object.keys(NUMBERING_DOC_TYPE_DEFAULTS)) {
    out.push(toPolicy(docType, byType.get(docType)));
    byType.delete(docType);
  }
  // Rows for document types this build no longer knows still belong to the company: show them as they are.
  for (const [docType, row] of byType) out.push(toPolicy(docType, row));
  return out.sort((a, b) => a.docType.localeCompare(b.docType));
}

export interface UpsertNumberingPolicyInput {
  mode?: unknown;
  prefix?: unknown;
  numberWidth?: unknown;
  allocationPoint?: unknown;
  fiscalYearReset?: unknown;
}

function validatePolicyInput(docType: string, input: UpsertNumberingPolicyInput): Partial<DocumentNumberingPolicy> {
  if (typeof docType !== 'string' || !docType.trim()) throw new ValidationError('نوع المستند مطلوب');
  if (!isKnownNumberingDocType(docType)) {
    throw new ValidationError(
      `نوع مستند غير معروف للترقيم: ${docType}. الأنواع المدعومة: ${Object.keys(NUMBERING_DOC_TYPE_DEFAULTS).join(', ')}`
    );
  }
  const out: Partial<DocumentNumberingPolicy> = {};

  if (input.prefix !== undefined) {
    const prefix = typeof input.prefix === 'string' ? input.prefix.trim() : '';
    if (!PREFIX_PATTERN.test(prefix)) {
      throw new ValidationError('بادئة الترقيم يجب أن تكون من 1 إلى 20 حرفًا: حروف إنجليزية أو أرقام أو - _ / وتبدأ بحرف أو رقم');
    }
    out.prefix = prefix;
  }

  if (input.numberWidth !== undefined) {
    const width = Number(input.numberWidth);
    if (!Number.isInteger(width) || width < 1 || width > MAX_NUMBER_WIDTH) {
      throw new ValidationError(`عدد خانات الرقم يجب أن يكون عددًا صحيحًا من 1 إلى ${MAX_NUMBER_WIDTH}`);
    }
    out.numberWidth = width;
  }

  if (input.mode !== undefined) {
    if (input.mode !== 'gapless_posted' && input.mode !== 'gapped_draft') {
      throw new ValidationError('طريقة الترقيم يجب أن تكون gapless_posted أو gapped_draft');
    }
    out.mode = input.mode as NumberingMode;
  }

  if (input.allocationPoint !== undefined) {
    if (input.allocationPoint !== 'on_posting' && input.allocationPoint !== 'on_creation') {
      throw new ValidationError('نقطة إصدار الرقم يجب أن تكون on_posting أو on_creation');
    }
    out.allocationPoint = input.allocationPoint as AllocationPoint;
  }

  if (input.fiscalYearReset !== undefined) {
    if (typeof input.fiscalYearReset !== 'boolean') {
      throw new ValidationError('التصفير السنوي يجب أن يكون true أو false');
    }
    out.fiscalYearReset = input.fiscalYearReset;
  }

  // Consistency: a number issued at posting time is gapless by construction, and a gapless-by-construction
  // number cannot be issued at creation (a deleted draft would burn it). Reject the contradictory pair instead
  // of storing a policy whose two fields disagree.
  const mode = out.mode;
  const point = out.allocationPoint;
  if (mode && point) {
    if (point === 'on_posting' && mode !== 'gapless_posted') {
      throw new ValidationError('الترقيم عند الترحيل (on_posting) لا يكون إلا gapless_posted');
    }
    if (point === 'on_creation' && mode === 'gapless_posted') {
      throw new ValidationError('الترقيم عند الإنشاء (on_creation) لا يكون gapless_posted لأن المسودة الملغاة تحرق الرقم؛ استخدم gapped_draft');
    }
  }

  if (Object.keys(out).length === 0) throw new ValidationError('لا توجد حقول ترقيم للحفظ');
  return out;
}

/** Create or update one (company, docType) policy. Audited in the same transaction as the write. */
export async function upsertDocumentNumberingPolicy(
  companyId: string,
  docType: string,
  input: UpsertNumberingPolicyInput,
  actorId?: string
): Promise<DocumentNumberingPolicy> {
  const patch = validatePolicyInput(docType, input);
  return await withTenantTransaction(companyId, async (tx) => {
    const before = await resolveDocumentNumberingPolicy(tx, companyId, docType);
    const res = await tx.query<any>(
      `INSERT INTO document_numbering_policies
         (company_id, doc_type, mode, prefix, number_width, allocation_point, fiscal_year_reset, updated_at)
       VALUES ($1, $2, COALESCE($3, 'gapless_posted'), $4, COALESCE($5, 6), COALESCE($6, 'on_posting'), COALESCE($7, false), NOW())
       ON CONFLICT (company_id, doc_type) DO UPDATE
       SET mode = COALESCE($3, document_numbering_policies.mode),
           prefix = COALESCE($4, document_numbering_policies.prefix),
           number_width = COALESCE($5, document_numbering_policies.number_width),
           allocation_point = COALESCE($6, document_numbering_policies.allocation_point),
           fiscal_year_reset = COALESCE($7, document_numbering_policies.fiscal_year_reset),
           updated_at = NOW()
       RETURNING mode, prefix, number_width, allocation_point, fiscal_year_reset`,
      [
        companyId,
        docType,
        patch.mode ?? null,
        patch.prefix ?? null,
        patch.numberWidth ?? null,
        patch.allocationPoint ?? null,
        patch.fiscalYearReset ?? null,
      ]
    );
    const after = toPolicy(docType, res.rows[0]);
    await defaultAuditService.record(
      {
        actorUserId: actorId || null,
        companyId,
        action: 'DOCUMENT_NUMBERING_POLICY_UPDATE',
        entityType: 'document_numbering_policies',
        entityId: `${companyId}:${docType}`,
        metadata: {
          docType,
          before: { mode: before.mode, prefix: before.prefix, numberWidth: before.numberWidth, allocationPoint: before.allocationPoint, fiscalYearReset: before.fiscalYearReset },
          after: { mode: after.mode, prefix: after.prefix, numberWidth: after.numberWidth, allocationPoint: after.allocationPoint, fiscalYearReset: after.fiscalYearReset },
        },
      },
      { executor: tx }
    );
    invalidateNumberingPolicyCache(companyId, docType);
    return after;
  });
}

/**
 * Fiscal year code for a moment in time, from the company's own fiscal year start (company_settings).
 * The start month/day is cached with the policy cache: it changes as rarely as the policy does.
 */
interface CachedFiscalStart { month: number; day: number; expiresAt: number }
const fiscalStartCache = new Map<string, CachedFiscalStart>();
const FISCAL_START_TTL_MS = 300_000;

async function fiscalYearStart(executor: DbExecutor, companyId: string): Promise<{ month: number; day: number }> {
  const cached = fiscalStartCache.get(companyId);
  if (cached && cached.expiresAt > Date.now()) return { month: cached.month, day: cached.day };
  let month = 1;
  let day = 1;
  try {
    const res = await executor.query<any>(
      `SELECT fiscal_year_start_month, fiscal_year_start_day FROM company_settings WHERE company_id = $1`,
      [companyId]
    );
    if (res.rows[0]) {
      month = Number(res.rows[0].fiscal_year_start_month) || 1;
      day = Number(res.rows[0].fiscal_year_start_day) || 1;
    }
  } catch (err: any) {
    // 42P01 = company_settings not created yet (deploy order); the calendar year is a safe fallback.
    if (err?.code !== '42P01') throw err;
  }
  fiscalStartCache.set(companyId, { month, day, expiresAt: Date.now() + FISCAL_START_TTL_MS });
  return { month, day };
}

/**
 * The fiscal year a date belongs to, labelled by the calendar year the fiscal year ENDS in:
 * start 1 Jan -> FY2026 for 2026-12-05, start 1 Jul -> FY2027 for 2026-12-05 and FY2026 for 2026-03-01.
 */
export function fiscalYearCode(date: Date, start: { month: number; day: number }): string {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + 1;
  const d = date.getUTCDate();
  const beforeStart = m < start.month || (m === start.month && d < start.day);
  const startYear = beforeStart ? y - 1 : y;
  const calendarYear = start.month === 1 && start.day === 1;
  return `FY${startYear + (calendarYear ? 0 : 1)}`;
}

export interface AllocatedDocumentNumber {
  docNo: string;
  sequenceKey: string;
  allocated: number;
  policy: DocumentNumberingPolicy;
}

/**
 * Allocate the next number for a document type, honouring the company's policy.
 * One INSERT .. ON CONFLICT .. RETURNING statement, so two concurrent allocations of the same (company, docType)
 * can never read the same counter value. The row lock it takes is held until COMMIT, not released with the
 * statement: PostgreSQL keeps row locks to the end of the transaction, so an allocation made inside a document
 * transaction keeps that counter serialized for the rest of that transaction. That is what makes posted numbers
 * gapless, and it is why callers must pass the document's own executor.
 * `callerPrefix` is the prefix the calling service used before policies existed; it is only a fallback.
 */
export async function allocateDocumentNumber(
  executor: DbExecutor,
  companyId: string,
  docType: string,
  callerPrefix?: string,
  now: Date = new Date()
): Promise<AllocatedDocumentNumber> {
  const policy = await resolveDocumentNumberingPolicy(executor, companyId, docType, callerPrefix);
  const sequenceKey = policy.fiscalYearReset
    ? `${docType}:${fiscalYearCode(now, await fiscalYearStart(executor, companyId))}`
    : docType;
  // When the reset is on and this is the first allocation of the year, the new year-keyed row starts from the
  // un-keyed counter instead of 1, so switching the reset on mid-year cannot re-print a number already used.
  const seedFromDocType = policy.fiscalYearReset ? docType : null;

  const res = await executor.query<{ prefix: string | null; allocated: string }>(
    `INSERT INTO accounting_sequences (company_id, doc_type, prefix, next_value, updated_at)
     VALUES ($1, $2, $3,
       CASE WHEN $4::text IS NULL THEN 2
            ELSE COALESCE((SELECT next_value FROM accounting_sequences WHERE company_id = $1 AND doc_type = $4), 1) + 1
       END,
       NOW())
     ON CONFLICT (company_id, doc_type) DO UPDATE
     SET next_value = accounting_sequences.next_value + 1,
         prefix = EXCLUDED.prefix,
         updated_at = NOW()
     RETURNING prefix, next_value - 1 AS allocated`,
    [companyId, sequenceKey, policy.prefix, seedFromDocType]
  );

  const allocated = parseInt(res.rows[0].allocated, 10);
  const activePrefix = res.rows[0].prefix || policy.prefix;
  const docNo = `${activePrefix}-${String(allocated).padStart(policy.numberWidth, '0')}`;
  return { docNo, sequenceKey, allocated, policy };
}
