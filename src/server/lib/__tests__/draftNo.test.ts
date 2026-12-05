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

  it('falls back to accounting_sequences when the sequence is not migrated yet', async () => {
    const calls: string[] = [];
    const executor: any = {
      query: async (sql: string, params?: unknown[]) => {
        calls.push(sql);
        if (sql.includes('nextval')) {
          const err: any = new Error('relation "draft_seq_SINV" does not exist');
          err.code = '42P01';
          throw err;
        }
        expect(params).toEqual(['c1', 'draft:SINV', 'DRF-SINV']);
        return { rows: [{ allocated: '7' }] };
      },
    };
    await expect(allocateDraftNo(executor, 'c1', 'SINV', 'DRF-SINV')).resolves.toBe('DRF-SINV-000007');
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain('accounting_sequences');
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
