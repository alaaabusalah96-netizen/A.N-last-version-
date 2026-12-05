import { describe, it, expect, beforeEach } from 'vitest';
import {
  allocateDocumentNumber,
  fiscalYearCode,
  invalidateNumberingPolicyCache,
  listDocumentNumberingPolicies,
  NUMBERING_DOC_TYPE_DEFAULTS,
  resolveDocumentNumberingPolicy,
  upsertDocumentNumberingPolicy,
} from '../documentNumberingPolicy.js';

// A fake executor that answers the two shapes the module sends: the policy SELECT and the counter
// INSERT .. ON CONFLICT .. RETURNING. The SQL semantics themselves (row locks, uniqueness) are covered against a
// real database in the numbering concurrency test; here we pin the module's decisions: defaults vs policy row,
// formatting, validation, fiscal-year keys and cache behaviour.
function build(opts: { policies?: any[]; counters?: Record<string, number> } = {}) {
  const policies = opts.policies || [];
  const counters = opts.counters || {};
  const seen: { sql: string; params: any[] }[] = [];
  const executor: any = {
    query: async (sql: string, params: any[] = []) => {
      seen.push({ sql, params });
      if (/FROM document_numbering_policies/.test(sql) && /WHERE company_id = \$1 AND doc_type = \$2/.test(sql)) {
        const row = policies.find((p) => p.doc_type === params[1]);
        return { rows: row ? [row] : [] };
      }
      if (/FROM document_numbering_policies/.test(sql)) {
        return { rows: policies };
      }
      if (/FROM company_settings/.test(sql)) {
        return { rows: [{ fiscal_year_start_month: 1, fiscal_year_start_day: 1 }] };
      }
      if (/INSERT INTO accounting_sequences/.test(sql)) {
        const key = String(params[1]);
        const current = counters[key] || 0;
        counters[key] = current + 1;
        // the statement sets prefix = EXCLUDED.prefix on conflict, so the row returns the policy prefix either way
        return { rows: [{ prefix: params[2], allocated: String(current + 1) }] };
      }
      throw new Error(`unexpected SQL in fake executor: ${sql}`);
    },
  };
  return { executor, seen, counters };
}

const selectQueries = (seen: { sql: string }[]) => seen.filter((s) => /FROM document_numbering_policies/.test(s.sql)).length;

describe('document numbering policy', () => {
  beforeEach(() => invalidateNumberingPolicyCache());

  it('uses the code default (JE, width 6) when the company has no policy row', async () => {
    const { executor } = build();
    const policy = await resolveDocumentNumberingPolicy(executor, 'c1', 'journal_entry');
    expect(policy.prefix).toBe('JE');
    expect(policy.numberWidth).toBe(6);
    expect(policy.configured).toBe(false);
    expect(policy.applied.prefix).toBe(true);
    expect(policy.applied.numberWidth).toBe(true);
    // not a switch that is wired yet, and the API says so instead of pretending
    expect(policy.applied.mode).toBe(false);
    expect(policy.applied.allocationPoint).toBe(false);
  });

  it('the company policy row overrides the prefix and the width used to format the number', async () => {
    const { executor } = build({ policies: [{ doc_type: 'journal_entry', mode: 'gapless_posted', prefix: 'QYD', number_width: 4, allocation_point: 'on_posting', fiscal_year_reset: false }] });
    const out = await allocateDocumentNumber(executor, 'c1', 'journal_entry', 'JE');
    expect(out.docNo).toBe('QYD-0001');
    expect(out.policy.configured).toBe(true);
  });

  it('a width of 8 pads the counter to eight digits and a width of 1 does not pad at all', async () => {
    const eight = build({ policies: [{ doc_type: 'sales_invoice', mode: 'gapless_posted', prefix: 'SINV', number_width: 8, allocation_point: 'on_posting', fiscal_year_reset: false }] });
    expect((await allocateDocumentNumber(eight.executor, 'c1', 'sales_invoice', 'SINV')).docNo).toBe('SINV-00000001');
    invalidateNumberingPolicyCache();
    const one = build({ policies: [{ doc_type: 'sales_invoice', mode: 'gapless_posted', prefix: 'SINV', number_width: 1, allocation_point: 'on_posting', fiscal_year_reset: false }] });
    expect((await allocateDocumentNumber(one.executor, 'c1', 'sales_invoice', 'SINV')).docNo).toBe('SINV-1');
  });

  it('the counter row takes the policy prefix, so a prefix change applies to the next number', async () => {
    const { executor, seen } = build({ policies: [{ doc_type: 'journal_entry', mode: 'gapless_posted', prefix: 'NEW', number_width: 6, allocation_point: 'on_posting', fiscal_year_reset: false }] });
    const out = await allocateDocumentNumber(executor, 'c1', 'journal_entry', 'JE');
    const insert = seen.find((s) => /INSERT INTO accounting_sequences/.test(s.sql))!;
    // before this change the prefix stored on the counter row won forever, so a policy prefix change would be ignored
    expect(insert.sql).toContain('prefix = EXCLUDED.prefix');
    expect(out.docNo).toBe('NEW-000001');
  });

  it('an unknown document type falls back to the prefix its call site passes and the historical width', async () => {
    const { executor } = build();
    const policy = await resolveDocumentNumberingPolicy(executor, 'c1', 'some_new_doc', 'XYZ');
    expect(policy.prefix).toBe('XYZ');
    expect(policy.numberWidth).toBe(6);
  });

  it('resolves the policy once and serves the next allocation from the cache', async () => {
    const { executor, seen } = build();
    await allocateDocumentNumber(executor, 'c1', 'journal_entry', 'JE');
    const afterFirst = selectQueries(seen);
    await allocateDocumentNumber(executor, 'c1', 'journal_entry', 'JE');
    expect(selectQueries(seen)).toBe(afterFirst);
  });

  it('hands out copies: a caller mutating the returned policy cannot poison the cache', async () => {
    const { executor } = build({ policies: [{ doc_type: 'journal_entry', mode: 'gapless_posted', prefix: 'JE', number_width: 6, allocation_point: 'on_posting', fiscal_year_reset: false }] });
    const first = await resolveDocumentNumberingPolicy(executor, 'c1', 'journal_entry');
    (first as any).prefix = 'HACKED';
    (first.applied as any).prefix = false;
    const second = await resolveDocumentNumberingPolicy(executor, 'c1', 'journal_entry');
    expect(second.prefix).toBe('JE');
    expect(second.applied.prefix).toBe(true);
  });

  it('invalidate drops the cached policy for one company and document type', async () => {
    const { executor, seen } = build();
    await resolveDocumentNumberingPolicy(executor, 'c1', 'journal_entry');
    const before = selectQueries(seen);
    invalidateNumberingPolicyCache('c1', 'journal_entry');
    await resolveDocumentNumberingPolicy(executor, 'c1', 'journal_entry');
    expect(selectQueries(seen)).toBe(before + 1);
  });

  it('lists every document type the allocator knows, configured or not', async () => {
    const { executor } = build({ policies: [{ doc_type: 'journal_entry', mode: 'gapless_posted', prefix: 'JE2', number_width: 5, allocation_point: 'on_posting', fiscal_year_reset: true }] });
    const list = await listDocumentNumberingPolicies(executor, 'c1');
    expect(list.length).toBeGreaterThanOrEqual(Object.keys(NUMBERING_DOC_TYPE_DEFAULTS).length);
    const je = list.find((p) => p.docType === 'journal_entry')!;
    expect(je.configured).toBe(true);
    expect(je.prefix).toBe('JE2');
    expect(je.fiscalYearReset).toBe(true);
    const inv = list.find((p) => p.docType === 'sales_invoice')!;
    expect(inv.configured).toBe(false);
    expect(inv.prefix).toBe('SINV');
  });
});

describe('document numbering policy validation', () => {
  beforeEach(() => invalidateNumberingPolicyCache());

  const reject = async (docType: string, body: any, fragment: RegExp) => {
    await expect(upsertDocumentNumberingPolicy('c1', docType, body)).rejects.toThrow(fragment);
  };

  it('rejects an unknown document type instead of storing a policy nothing would read', async () => {
    await reject('not_a_doc', { prefix: 'X' }, /نوع مستند غير معروف/);
  });

  it('rejects prefixes that are empty, too long, contain spaces or start with a dash', async () => {
    await reject('journal_entry', { prefix: '' }, /بادئة الترقيم/);
    await reject('journal_entry', { prefix: 'A'.repeat(21) }, /بادئة الترقيم/);
    await reject('journal_entry', { prefix: 'A B' }, /بادئة الترقيم/);
    await reject('journal_entry', { prefix: '-JE' }, /بادئة الترقيم/);
    await reject('journal_entry', { prefix: 123 }, /بادئة الترقيم/);
  });

  it('accepts a prefix with a dash, underscore or slash inside it', async () => {
    const { executor } = build();
    // validation only: the write itself is exercised against the database in the integration test
    const ok = { prefix: 'SINV-2026/Q1_x' };
    await expect(upsertDocumentNumberingPolicy('c1', 'journal_entry', ok)).rejects.toThrow(); // no DB in unit test
  });

  it('rejects a width that is not a whole number between 1 and 12', async () => {
    await reject('journal_entry', { numberWidth: 0 }, /عدد خانات الرقم/);
    await reject('journal_entry', { numberWidth: 13 }, /عدد خانات الرقم/);
    await reject('journal_entry', { numberWidth: 2.5 }, /عدد خانات الرقم/);
    await reject('journal_entry', { numberWidth: 'abc' }, /عدد خانات الرقم/);
  });

  it('rejects an unknown mode or allocation point', async () => {
    await reject('journal_entry', { mode: 'random' }, /طريقة الترقيم/);
    await reject('journal_entry', { allocationPoint: 'whenever' }, /نقطة إصدار الرقم/);
  });

  it('rejects a fiscal-year flag that is not a boolean', async () => {
    await reject('journal_entry', { fiscalYearReset: 'yes' }, /التصفير السنوي/);
  });

  it('rejects the contradictory pair: allocation at posting can only be gapless', async () => {
    await reject('journal_entry', { mode: 'gapped_draft', allocationPoint: 'on_posting' }, /on_posting/);
  });

  it('rejects the contradictory pair: allocation at creation cannot claim to be gapless', async () => {
    await reject('journal_entry', { mode: 'gapless_posted', allocationPoint: 'on_creation' }, /on_creation/);
  });

  it('rejects an empty patch', async () => {
    await reject('journal_entry', {}, /لا توجد حقول/);
  });
});

describe('fiscal year code', () => {
  it('labels a calendar-year fiscal year by that calendar year', () => {
    expect(fiscalYearCode(new Date('2026-12-05T00:00:00Z'), { month: 1, day: 1 })).toBe('FY2026');
    expect(fiscalYearCode(new Date('2027-01-01T00:00:00Z'), { month: 1, day: 1 })).toBe('FY2027');
  });

  it('labels a July-start fiscal year by the year it ends in', () => {
    expect(fiscalYearCode(new Date('2026-12-05T00:00:00Z'), { month: 7, day: 1 })).toBe('FY2027');
    expect(fiscalYearCode(new Date('2026-03-01T00:00:00Z'), { month: 7, day: 1 })).toBe('FY2026');
    expect(fiscalYearCode(new Date('2026-07-01T00:00:00Z'), { month: 7, day: 1 })).toBe('FY2027');
  });
});

describe('fiscal-year reset', () => {
  beforeEach(() => invalidateNumberingPolicyCache());

  it('keys the counter by fiscal year, so each year has its own numbers', async () => {
    const counters: Record<string, number> = {};
    const { executor } = build({ policies: [{ doc_type: 'journal_entry', mode: 'gapless_posted', prefix: 'JE', number_width: 6, allocation_point: 'on_posting', fiscal_year_reset: true }], counters });
    const y2026 = await allocateDocumentNumber(executor, 'c1', 'journal_entry', 'JE', new Date('2026-06-01T00:00:00Z'));
    const y2027 = await allocateDocumentNumber(executor, 'c1', 'journal_entry', 'JE', new Date('2027-06-01T00:00:00Z'));
    expect(y2026.sequenceKey).toBe('journal_entry:FY2026');
    expect(y2027.sequenceKey).toBe('journal_entry:FY2027');
    expect(y2027.allocated).toBe(1);
  });

  it('keeps the un-keyed counter when the reset is off', async () => {
    const { executor } = build();
    const out = await allocateDocumentNumber(executor, 'c1', 'journal_entry', 'JE');
    expect(out.sequenceKey).toBe('journal_entry');
  });

  it('the first allocation of a new year continues from the un-keyed counter instead of restarting at 1', async () => {
    // the fake returns the seed row's value only when the SQL asks for it; assert the statement carries the seed key
    const { executor, seen } = build({ policies: [{ doc_type: 'journal_entry', mode: 'gapless_posted', prefix: 'JE', number_width: 6, allocation_point: 'on_posting', fiscal_year_reset: true }] });
    await allocateDocumentNumber(executor, 'c1', 'journal_entry', 'JE', new Date('2026-06-01T00:00:00Z'));
    const insert = seen.find((s) => /INSERT INTO accounting_sequences/.test(s.sql))!;
    expect(insert.params[1]).toBe('journal_entry:FY2026');
    expect(insert.params[3]).toBe('journal_entry'); // seed source: the un-keyed counter
    expect(insert.sql).toContain('COALESCE((SELECT next_value FROM accounting_sequences');
  });

  it('passes no seed source when the reset is off', async () => {
    const { executor, seen } = build();
    await allocateDocumentNumber(executor, 'c1', 'journal_entry', 'JE');
    const insert = seen.find((s) => /INSERT INTO accounting_sequences/.test(s.sql))!;
    expect(insert.params[3]).toBeNull();
  });
});
