import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('sales invoice form branch field', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'src/components/sales/SalesWorkspace.tsx'), 'utf8');
  it('invoice modal has its own branch field and the payload prefers it over the page branch', () => {
    const modal = src.slice(src.indexOf('إنشاء فاتورة مبيعات جديدة (AR Invoice)'));
    expect(modal).toContain('<BranchField');
    const post = src.slice(src.indexOf("apiFetch('/api/sales/invoices', {"));
    expect(post.slice(0, 400)).toContain('orgUnitId: invBranch || docBranch || undefined');
  });
});
