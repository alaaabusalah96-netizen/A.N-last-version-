import { describe, it, expect, vi } from 'vitest';

import { allocateDraftNo } from '../../lib/draftNo.js';
import { JournalRepository } from '../journalRepository.js';
import { setPostIdempotencyKey } from '../../sales/salesInvoiceService.js';
import { invalidateNumberingPolicyCache } from '../../numbering/documentNumberingPolicy.js';

/**
 * Document numbering redesign (k6 lock-contention fix):
 * - draft numbers come from global gap-tolerant Postgres sequences (nextval, no row lock)
 * - posted numbers use a single atomic INSERT .. ON CONFLICT DO UPDATE .. RETURNING instead of
 *   an extra lock + COUNT(*) round trip; the row lock still lasts until COMMIT, which is what
 *   gapless posted numbering requires
 */
describe('document numbering allocation', () => {
  it('allocateDraftNo uses the global draft sequence and pads to 6', async () => {
    const calls: { text: string; params?: any[] }[] = [];
    const executor = {
      query: vi.fn(async (text: string, params?: any[]) => {
        calls.push({ text, params });
        return { rows: [{ value: '42' }] };
      }),
    } as any;

    const no = await allocateDraftNo(executor, 'c1', 'sales_invoice_draft', 'DRF-SINV');

    expect(calls).toHaveLength(1);
    expect(calls[0].text).toContain('nextval');
    expect(calls[0].text).not.toContain('FOR UPDATE');
    expect(calls[0].params).toEqual(['draft_seq_sales_invoice_draft']);
    expect(no).toBe('DRF-SINV-000042');
  });

  it('allocateSequenceNumber allocates with one atomic statement (no SELECT FOR UPDATE)', async () => {
    invalidateNumberingPolicyCache();
    const calls: { text: string; params?: any[] }[] = [];
    const executor = {
      query: vi.fn(async (text: string, params?: any[]) => {
        calls.push({ text, params });
        // first call reads the company's numbering policy (no row: the code default applies)
        if (text.includes('FROM document_numbering_policies')) return { rows: [] };
        return { rows: [{ prefix: 'SINV', allocated: '7' }] };
      }),
    } as any;

    const repo = new JournalRepository();
    const no = await repo.allocateSequenceNumber('c1', 'sales_invoice', 'SINV', executor);

    // one policy read, then the counter statement: still no SELECT ... FOR UPDATE round trip
    expect(calls).toHaveLength(2);
    expect(calls[0].text).toContain('FROM document_numbering_policies');
    const counter = calls[1];
    expect(counter.text).toContain('ON CONFLICT (company_id, doc_type) DO UPDATE');
    expect(counter.text).toContain('RETURNING prefix, next_value - 1 AS allocated');
    expect(counter.text).not.toContain('FOR UPDATE');
    expect(counter.params).toEqual(['c1', 'sales_invoice', 'SINV', null]);
    expect(no).toBe('SINV-000007');

    // the second allocation of the same type is served from the cached policy: one statement only
    calls.length = 0;
    await repo.allocateSequenceNumber('c1', 'sales_invoice', 'SINV', executor);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toContain('ON CONFLICT (company_id, doc_type) DO UPDATE');
  });

  it('allocateSequenceNumber falls back to the given prefix when the row prefix is null', async () => {
    invalidateNumberingPolicyCache();
    const executor = {
      query: vi.fn(async (text: string) => {
        if (text.includes('FROM document_numbering_policies')) return { rows: [] };
        return { rows: [{ prefix: null, allocated: '3' }] };
      }),
    } as any;
    const repo = new JournalRepository();
    const no = await repo.allocateSequenceNumber('c1', 'sales_delivery', 'DLV', executor);
    expect(no).toBe('DLV-000003');
  });
  it('a reused idempotency key on another invoice is a validation error, not a 500', async () => {
    const executor = {
      query: vi.fn(async () => {
        const err: any = new Error('duplicate key value violates unique constraint "idx_sales_invoices_company_post_idem_key"');
        err.code = '23505';
        throw err;
      }),
    } as any;

    await expect(setPostIdempotencyKey(executor, 'c1', 'inv-2', 'key-1')).rejects.toThrow(
      'مفتاح منع التكرار مستخدم بالفعل لفاتورة أخرى في نفس الشركة'
    );
  });

  it('setPostIdempotencyKey rethrows unrelated database errors', async () => {
    const executor = {
      query: vi.fn(async () => {
        const err: any = new Error('connection terminated unexpectedly');
        err.code = '08006';
        throw err;
      }),
    } as any;

    await expect(setPostIdempotencyKey(executor, 'c1', 'inv-1', 'key-1')).rejects.toThrow(
      'connection terminated unexpectedly'
    );
  });
});
