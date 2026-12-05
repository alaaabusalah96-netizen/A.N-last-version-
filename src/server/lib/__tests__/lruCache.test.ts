import { describe, it, expect, vi } from 'vitest';
import { TtlLruCache } from '../lruCache.js';

describe('TtlLruCache', () => {
  it('returns cached values until ttl expires', () => {
    vi.useFakeTimers();
    const c = new TtlLruCache<number>(10, 1000);
    c.set('a', 1);
    expect(c.get('a')).toBe(1);
    vi.advanceTimersByTime(1001);
    expect(c.get('a')).toBeUndefined();
    vi.useRealTimers();
  });

  it('evicts the oldest entry beyond maxEntries', () => {
    const c = new TtlLruCache<number>(2, 60_000);
    c.set('a', 1); c.set('b', 2); c.set('c', 3);
    expect(c.get('a')).toBeUndefined();
    expect(c.get('c')).toBe(3);
  });

  it('invalidate removes keys by prefix', () => {
    const c = new TtlLruCache<number>(10, 60_000);
    c.set('items:c1:list', 1); c.set('items:c2:list', 2); c.set('customers:c1', 3);
    c.invalidate('items:c1');
    expect(c.get('items:c1:list')).toBeUndefined();
    expect(c.get('items:c2:list')).toBe(2);
  });
});
