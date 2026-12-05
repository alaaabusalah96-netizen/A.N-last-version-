/**
 * Small per-instance LRU cache with TTL for reference data (items, customers,
 * suppliers, units, company settings). Balances freshness against repeated
 * reads: entries expire after ttlMs, and every write path that changes the
 * cached data must call invalidate() for that key prefix.
 */
export class TtlLruCache<V> {
  private map = new Map<string, { value: V; expiresAt: number }>();

  constructor(private readonly maxEntries: number = 500, private readonly ttlMs: number = 60_000) {}

  get(key: string): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    // refresh LRU position
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.value;
  }

  set(key: string, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  invalidate(prefix: string): void {
    for (const key of [...this.map.keys()]) {
      if (key.startsWith(prefix)) this.map.delete(key);
    }
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}
