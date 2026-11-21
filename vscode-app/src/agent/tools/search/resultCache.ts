/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Generation-based result cache for `smart_search`.
 *
 * Scope decision: the cache is **global per workspace root** (one instance,
 * owned by `SearchService`), not per agent session. A search result is a pure
 * function of (workspace content, query, options), so a per-session cache would
 * only duplicate the index and the request fan-out across agent tabs.
 * Session-only concerns (active-file boost, "already shown" suppression) are
 * applied by the caller after the read and are never stored here.
 *
 * Invalidation is a generation bump, not a map clear: keys embed the current
 * generation, so an in-flight query that resolves after a file event simply
 * writes an entry under the old generation and that entry becomes unreachable
 * (and dies by LRU). No O(n) clear, no "cleared while computing" race.
 *
 * Pure module: no `vscode` import. (`@anchor:smart-search-pipeline`)
 */

export interface CacheStats {
  size: number;
  generation: number;
  hits: number;
  misses: number;
}

class LRUCache<K, V> {
  private readonly map = new Map<K, V>();

  constructor(private readonly maxSize: number) {}

  get(key: K): V | undefined {
    const value = this.map.get(key);
    if (value !== undefined) {
      // Re-insert so Map iteration order tracks recency.
      this.map.delete(key);
      this.map.set(key, value);
    }
    return value;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, value);
  }

  delete(key: K): boolean {
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

/** Type guard: a stable, order-independent digest of key parts. */
function digestPart(part: unknown): string {
  if (part === undefined) return '';
  if (part === null) return 'null';
  if (Array.isArray(part)) return `[${part.map(digestPart).join(',')}]`;
  if (typeof part === 'object') {
    const entries = Object.entries(part as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${k}=${digestPart(v)}`);
    return `{${entries.join(',')}}`;
  }
  return String(part);
}

export interface ResultCacheOptions {
  maxSize?: number;
  /** Workspace-root fingerprint; keeps entries from different roots apart. */
  root?: string;
}

export class ResultCache<V> {
  private readonly cache: LRUCache<string, V>;
  private readonly pending = new Map<string, Promise<V>>();
  private readonly root: string;
  private currentGeneration = 0;
  private hits = 0;
  private misses = 0;

  constructor(options: ResultCacheOptions = {}) {
    this.cache = new LRUCache<string, V>(options.maxSize ?? 100);
    this.root = options.root ?? '';
  }

  get generation(): number {
    return this.currentGeneration;
  }

  /**
   * Build a cache key. Every part that changes the result must be passed:
   * category, query, `limit`, `kind`, include/exclude, isRegex, caseSensitive.
   */
  key(...parts: unknown[]): string {
    return [this.root, this.currentGeneration, ...parts.map(digestPart)].join('|');
  }

  get(key: string): V | undefined {
    const hit = this.cache.get(key);
    if (hit !== undefined) this.hits++;
    else this.misses++;
    return hit;
  }

  /** Read without touching recency or the hit/miss counters. */
  peek(key: string): V | undefined {
    return this.cache.get(key);
  }

  set(key: string, value: V): void {
    this.cache.set(key, value);
  }

  /**
   * Read-through with in-flight de-duplication: two callers asking the same
   * key at the same time share one computation.
   */
  async getOrCompute(key: string, compute: () => Promise<V>): Promise<V> {
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      this.hits++;
      return cached;
    }

    const inFlight = this.pending.get(key);
    if (inFlight) {
      this.hits++;
      return inFlight;
    }

    this.misses++;
    const promise = compute()
      .then((value) => {
        this.cache.set(key, value);
        return value;
      })
      .finally(() => {
        this.pending.delete(key);
      });
    this.pending.set(key, promise);
    return promise;
  }

  /**
   * Make every existing entry unreachable. Cheap: the map is left for LRU to
   * reclaim, so a query running against the old generation still completes.
   */
  invalidate(): void {
    this.currentGeneration++;
  }

  /** Hard reset (workspace folders changed): drop entries and pending work. */
  reset(): void {
    this.currentGeneration++;
    this.cache.clear();
    this.pending.clear();
  }

  stats(): CacheStats {
    return {
      size: this.cache.size,
      generation: this.currentGeneration,
      hits: this.hits,
      misses: this.misses,
    };
  }

  /** Test helper: drop counters without touching entries. */
  resetStats(): void {
    this.hits = 0;
    this.misses = 0;
  }
}
