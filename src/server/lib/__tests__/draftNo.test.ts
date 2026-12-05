import { describe, expect, it } from 'vitest';
import { allocateDraftNo } from '../draftNo.js';

describe('allocateDraftNo', () => {
  it('uses the global sequence when it exists', async () => {
    const calls: string[] = [];
    const executor: any = {
      query: async (sql: string) => {
        calls.push(sql);
        return { rows: [{ value: '42' }] };
      },
    };
    await expect(allocateDraftNo(executor, 'c1', 'SINV', 'DRF-SINV')).resolves.toBe('DRF-SINV-000042');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('nextval');
  });

  it('falls back through the shared allocator when the sequence is not migrated yet', async () => {
    // The fallback used to carry its own copy of the counter INSERT; it now goes through
    // allocateDocumentNumber, so the counter SQL lives in exactly one place. This asserts the guarantee
    // (a draft number built from the allocated counter) rather than the old statement text.
    const calls: { sql: string; params?: unknown[] }[] = [];
    const executor: any = {
      query: async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        if (sql.includes('nextval')) {
          const err: any = new Error('relation "draft_seq_SINV" does not exist');
          err.code = '42P01';
          throw err;
        }
        if (/FROM document_numbering_policies/.test(sql)) return { rows: [] }; // no policy: defaults apply
        if (/FROM company_settings/.test(sql)) return { rows: [] };
        if (/INSERT INTO accounting_sequences/.test(sql)) {
          expect(params).toEqual(['c1', 'draft:SINV', 'DRF-SINV', null]);
          return { rows: [{ prefix: 'DRF-SINV', allocated: '7' }] };
        }
        return { rows: [] };
      },
    };
    await expect(allocateDraftNo(executor, 'c1', 'SINV', 'DRF-SINV')).resolves.toBe('DRF-SINV-000007');
    expect(calls[0].sql).toContain('nextval');
    expect(calls.some((c) => /INSERT INTO accounting_sequences/.test(c.sql))).toBe(true);
    // the hand-written copy is gone: the allocator is the only place that writes the counter
    expect(calls.filter((c) => /INSERT INTO accounting_sequences/.test(c.sql))).toHaveLength(1);
  });

  it('does not swallow unrelated errors', async () => {
    const executor: any = {
      query: async () => {
        const err: any = new Error('connection terminated');
        err.code = '08006';
        throw err;
      },
    };
    await expect(allocateDraftNo(executor, 'c1', 'SINV', 'DRF-SINV')).rejects.toThrow('connection terminated');
  });
});
