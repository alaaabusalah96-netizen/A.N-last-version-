import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * AN-NUMBERING-SEED-FORMATS-1
 *
 * 145 and 146 seeded the counters from MAX() over numbers matching '^[A-Z]+-[0-9]+$' only. A document numbered
 * SR-2026-000045 was invisible to that MAX, so a counter could start below a number already used and the first
 * new document hit the unique index (409). Migration 151 re-seeds from the trailing digit run of any format and
 * only ever raises a counter.
 */
const root = process.cwd();
// Comments stripped: the header explains the old pattern on purpose, and only the executable SQL is asserted.
const sql = fs
  .readFileSync(path.join(root, 'database/migrations/151_numbering_seed_all_formats.sql'), 'utf8')
  .replace(/^[ \t]*--.*$/gm, '');

describe('numbering seed formats', () => {
  it('extracts the trailing digits of any format instead of matching one shape', () => {
    expect(sql).toContain("substring(d.doc_no from '([0-9]+)$')");
    expect(sql).toContain("substring(s.doc_no from '([0-9]+)$')");
    expect(sql).toMatch(/d\.doc_no ~ '\[0-9\]\+\$'/);
    expect(sql).not.toContain("'^[A-Z]+-[0-9]+$'");
  });

  it('covers both seeded document families', () => {
    expect(sql).toContain("'sales_document:' || d.doc_type");
    expect(sql).toContain("'stock_document:' || s.doc_type");
  });

  it('never lowers a counter that is already ahead', () => {
    expect(sql).toMatch(/AND a\.next_value <= u\.max_used/);
  });
});
