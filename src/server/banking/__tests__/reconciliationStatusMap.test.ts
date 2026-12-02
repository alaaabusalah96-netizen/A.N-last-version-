import { describe, it, expect } from 'vitest';
import { mapReconciliationStatus } from '../bankReconcileRepository';

describe('mapReconciliationStatus', () => {
  it('keeps completed, draft and superseded as they are', () => {
    expect(mapReconciliationStatus('completed')).toBe('completed');
    expect(mapReconciliationStatus('draft')).toBe('draft');
    expect(mapReconciliationStatus('superseded')).toBe('superseded');
  });
  it('treats an unknown value as draft, never as completed', () => {
    expect(mapReconciliationStatus('weird')).toBe('draft');
    expect(mapReconciliationStatus(null)).toBe('draft');
  });
});
