/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * Generation-based cache: the key embeds root + generation + every
 * result-shaping option, `invalidate()` is a cheap bump (no clear, no in-flight
 * race), and concurrent identical queries share one computation.
 * (`@anchor:smart-search-pipeline`)
 */

import { ResultCache } from '../resultCache';

describe('ResultCache', () => {
  it('evicts the least recently used entry when full', () => {
    const cache = new ResultCache<number>({ maxSize: 2 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.get('a'); // touch a, b becomes the oldest
    cache.set('c', 3);
    expect(cache.peek('a')).toBe(1);
    expect(cache.peek('b')).toBeUndefined();
    expect(cache.peek('c')).toBe(3);
  });

  it('includes the workspace root and every key part', () => {
    const one = new ResultCache<string>({ root: '/ws/one' });
    const two = new ResultCache<string>({ root: '/ws/two' });
    expect(one.key('all', 'q', 10)).not.toBe(two.key('all', 'q', 10));
    expect(one.key('all', 'q', 10)).not.toBe(one.key('all', 'q', 30));
    expect(one.key('all', 'q', 10, 'Class')).not.toBe(one.key('all', 'q', 10, 'Method'));
  });

  it('makes old entries unreachable on invalidate without clearing them', () => {
    const cache = new ResultCache<string>({ root: '/ws' });
    const before = cache.key('all', 'q', 10);
    cache.set(before, 'v');

    cache.invalidate();
    const after = cache.key('all', 'q', 10);

    expect(after).not.toBe(before);
    expect(cache.peek(after)).toBeUndefined();
    // The old entry is still there for LRU to reclaim — no O(n) clear.
    expect(cache.peek(before)).toBe('v');
    expect(cache.stats().generation).toBe(1);
  });

  it('does not serve a result that resolves under a previous generation', async () => {
    const cache = new ResultCache<string>({ root: '/ws' });
    let release: (value: string) => void = () => undefined;
    const key = cache.key('all', 'q', 10);

    const pending = cache.getOrCompute(key, () => new Promise<string>((resolve) => {
      release = resolve;
    }));
    cache.invalidate();
    release('stale');
    await pending;

    expect(cache.peek(cache.key('all', 'q', 10))).toBeUndefined();
    expect(cache.peek(key)).toBe('stale');
  });

  it('de-duplicates concurrent identical queries', async () => {
    const cache = new ResultCache<string>({ root: '/ws' });
    const compute = jest.fn(async () => 'value');
    const key = cache.key('all', 'q', 10);

    const [first, second] = await Promise.all([
      cache.getOrCompute(key, compute),
      cache.getOrCompute(key, compute),
    ]);

    expect(first).toBe('value');
    expect(second).toBe('value');
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('serves a cached value without recomputing', async () => {
    const cache = new ResultCache<string>({ root: '/ws' });
    const compute = jest.fn(async () => 'value');
    const key = cache.key('all', 'q', 10);

    await cache.getOrCompute(key, compute);
    await cache.getOrCompute(key, compute);

    expect(compute).toHaveBeenCalledTimes(1);
    expect(cache.stats().hits).toBe(1);
  });

  it('reset() drops entries as well as changing the generation', async () => {
    const cache = new ResultCache<string>({ root: '/ws' });
    const key = cache.key('all', 'q', 10);
    cache.set(key, 'v');

    cache.reset();

    expect(cache.peek(key)).toBeUndefined();
    expect(cache.stats().size).toBe(0);
  });
});
