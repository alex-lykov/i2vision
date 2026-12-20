/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * IntelliJ-style fuzzy scoring: camelCase humps, word boundaries, consecutive
 * runs and the case-sensitivity switch. (`@anchor:smart-search-pipeline`)
 */

import { fuzzyMatch, fuzzyScore } from '../fuzzyMatch';

describe('fuzzyMatch', () => {
  it('matches camelCase humps and reports the matched positions', () => {
    const match = fuzzyMatch('AET', 'AgentBridgeEventTest');
    expect(match).not.toBeNull();
    expect(match!.positions).toHaveLength(3);
    // A@0, E@11 and T@16 are the word starts of Agent|Bridge|Event|Test.
    expect(match!.positions).toEqual([0, 11, 16]);
    for (let i = 0; i < match!.positions.length; i++) {
      expect('AgentBridgeEventTest'[match!.positions[i]].toLowerCase()).toBe('aet'[i]);
    }
    // A full hump match is floored near the top of the scale.
    expect(match!.score).toBeGreaterThanOrEqual(0.9);
  });

  it('ranks a contiguous prefix above a contiguous interior match', () => {
    expect(fuzzyScore('gate', 'Gateway')).toBeGreaterThan(fuzzyScore('gate', 'Delegate'));
  });

  it('ranks consecutive matches above scattered ones', () => {
    expect(fuzzyScore('abc', 'abc')).toBeGreaterThan(fuzzyScore('abc', 'axbxc'));
  });

  it('ranks camelCase humps above the same letters scattered in one word', () => {
    expect(fuzzyScore('AET', 'AgentBridgeEventTest'))
      .toBeGreaterThan(fuzzyScore('AET', 'agentbridgeeventtest'));
  });

  it('honours caseSensitive', () => {
    expect(fuzzyMatch('AB', 'abc')).not.toBeNull();
    expect(fuzzyMatch('AB', 'abc', { caseSensitive: true })).toBeNull();
  });

  it('returns null for a non-subsequence and for an empty query', () => {
    expect(fuzzyMatch('zzz', 'AgentBridge')).toBeNull();
    expect(fuzzyMatch('', 'AgentBridge')).toBeNull();
    expect(fuzzyMatch('a', '')).toBeNull();
  });

  it('keeps positions ascending and pointing at the matched characters', () => {
    const match = fuzzyMatch('ab', 'a-b')!;
    expect(match.positions).toEqual([0, 2]);
    expect('a-b'[match.positions[0]]).toBe('a');
    expect('a-b'[match.positions[1]]).toBe('b');
  });

  it('normalizes the score into 0..1', () => {
    for (const name of ['AgentBridge.ts', 'agent/bridge.ts', 'x']) {
      const match = fuzzyMatch('ab', name);
      if (!match) continue;
      expect(match.score).toBeGreaterThan(0);
      expect(match.score).toBeLessThanOrEqual(1);
    }
  });
});
