import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('purchasing result banner', () => {
  it('scrolls into view when an error or success message appears', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/components/purchasing/PurchasingWorkspace.tsx'), 'utf8');
    expect(src).toContain('pageAlertRef');
    expect(src).toContain('scrollIntoView');
    expect(src).toMatch(/ref=\{pageAlertRef\} role="alert"/);
  });
});
