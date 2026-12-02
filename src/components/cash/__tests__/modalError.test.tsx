import React from 'react';
import fs from 'fs';
import path from 'path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { ModalError } from '../ModalError.js';

describe('ModalError (QA-M3-01: a rejected save inside a modal must show its message)', () => {
  it('renders the message as an alert, and nothing when there is no message', () => {
    const h = renderToStaticMarkup(<ModalError message="يوجد صندوق مسجل مسبقاً مرتبط بهذا الحساب النقدي (الصندوق الرئيسي)" />);
    expect(h).toContain('role="alert"');
    expect(h).toContain('يوجد صندوق مسجل مسبقاً');
    expect(renderToStaticMarkup(<ModalError message={null} />)).toBe('');
  });

  it('every modal form in CashCustodyWorkspace starts with the ModalError banner', () => {
    const src = fs.readFileSync(path.join(__dirname, '../CashCustodyWorkspace.tsx'), 'utf8');
    const forms = [...src.matchAll(/<form onSubmit=\{(handle\w+)\}[^>]*>\s*\n\s*(<ModalError[^\n]*)?/g)];
    expect(forms.length).toBeGreaterThanOrEqual(6);
    for (const m of forms) expect(m[2], `form ${m[1]} has no ModalError`).toBeTruthy();
  });
});
