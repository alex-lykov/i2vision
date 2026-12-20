/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * IntelliJ-style fuzzy matching for symbol names and file paths.
 *
 * Pure module: no `vscode` import, so it is unit-testable without the extension
 * host. Used by the symbol and file-name primitives of `smart_search`.
 *
 * Scoring model (relative, normalized to 0..1):
 *   - base credit per matched character;
 *   - bonus when the match starts the string, follows a separator
 *     (`/ \ _ - . space ( [ :`) or lands on a camelCase hump;
 *   - bonus for consecutive characters;
 *   - penalty for skipped characters between matches.
 *
 * `AET` therefore ranks `AgentBridgeEventTest` and `agent/event/tracker.ts`
 * above a symbol that merely contains the three letters scattered.
 *
 * (`@anchor:smart-search-pipeline`)
 */

export interface FuzzyMatchOptions {
  /** Compare case-sensitively. Default: false. */
  caseSensitive?: boolean;
}

export interface FuzzyMatchResult {
  /** Normalized score in 0..1; higher is better. */
  score: number;
  /** Indexes in `text` that matched, in ascending order. */
  positions: number[];
}

const MATCH_BASE = 1;
const BONUS_START = 3;
const BONUS_SEPARATOR = 2;
const BONUS_CAMEL = 2;
const BONUS_CONSECUTIVE = 2;
/** Cost per skipped character between two matches. */
const GAP_PENALTY = 0.3;
/** A match that does not start the string pays this much at most. */
const LEADING_CAP = 1.5;
/** Best per-character credit actually reachable; used to normalize into 0..1. */
const MAX_PER_CHAR = MATCH_BASE + BONUS_START + BONUS_CONSECUTIVE;
/** Score floor for a query that matches word starts only (acronym / humps). */
const HUMP_MATCH_FLOOR = 0.9;

const SEPARATORS = new Set(['/', '\\', '_', '-', '.', ' ', '(', ')', '[', ']', '{', '}', ':', '$', '@']);

function isSeparator(ch: string | undefined): boolean {
  return !!ch && SEPARATORS.has(ch);
}

function isUpper(ch: string | undefined): boolean {
  return !!ch && ch >= 'A' && ch <= 'Z';
}

function isLower(ch: string | undefined): boolean {
  return !!ch && ch >= 'a' && ch <= 'z';
}

function fold(ch: string, caseSensitive: boolean): string {
  return caseSensitive ? ch : ch.toLowerCase();
}

/**
 * Bonus that applies to matching `text[j]` because of where it sits.
 * Consecutive-ness is added by the caller (it needs the previous match index).
 */
function positionBonus(text: string, j: number): number {
  if (j === 0) return BONUS_START;
  const prev = text[j - 1];
  if (isSeparator(prev)) return BONUS_SEPARATOR;
  const cur = text[j];
  if (isUpper(cur) && (isLower(prev) || prev === ' ')) return BONUS_CAMEL;
  return 0;
}

/**
 * Match `query` against `text` as a subsequence.
 *
 * Returns `null` when the query is not a subsequence. An empty query returns
 * `null` (callers decide what an empty search means).
 */
export function fuzzyMatch(
  query: string,
  text: string,
  options: FuzzyMatchOptions = {},
): FuzzyMatchResult | null {
  const q = (query || '').trim();
  if (!q || !text) return null;

  const caseSensitive = options.caseSensitive === true;
  const n = q.length;
  const m = text.length;
  if (n > m) return null;

  const NEG = Number.NEGATIVE_INFINITY;
  const usable = (v: number) => v > NEG / 2;

  // dp[j] = best raw score with query[i-1] matched at text[j-1].
  // Two rolling rows keep memory at O(m); `rows[i]` records the predecessor
  // index k so the matched positions can be recovered afterwards.
  let prev = new Array<number>(m + 1).fill(NEG);
  prev[0] = 0;
  const rows: Int32Array[] = [new Int32Array(m + 1).fill(-1)];

  for (let i = 1; i <= n; i++) {
    const cur = new Array<number>(m + 1).fill(NEG);
    const row = new Int32Array(m + 1).fill(-1);
    const qch = fold(q[i - 1], caseSensitive);
    let anyMatch = false;

    // bestUpTo[k] = max over k' <= k of (prev[k'] + GAP*k'). Then
    //   prev[k] - GAP*(j-1-k) = bestUpTo[k] - GAP*(j-1)
    // which makes each cell O(1).
    let bestUpTo = prev[0] + GAP_PENALTY * 0;
    let bestK = 0;

    for (let j = 1; j <= m; j++) {
      // `prevK` is the dp index of the previous query character's match: it is
      // also the number of text characters consumed before position j-1.
      const prevK = j - 1;
      if (usable(prev[prevK])) {
        const candidate = prev[prevK] + GAP_PENALTY * prevK;
        if (candidate > bestUpTo) {
          bestUpTo = candidate;
          bestK = prevK;
        }
      }

      const tch = fold(text[j - 1], caseSensitive);
      if (tch === qch && usable(bestUpTo)) {
        if (i === 1) {
          // First query character: only a capped leading penalty, so a match
          // deeper in a long path is not annihilated by the gap cost.
          const leading = Math.min(LEADING_CAP, GAP_PENALTY * prevK);
          cur[j] = MATCH_BASE + positionBonus(text, j - 1) - leading;
          row[j] = 0;
        } else {
          const bonus = positionBonus(text, j - 1) + (bestK === prevK ? BONUS_CONSECUTIVE : 0);
          cur[j] = bestUpTo - GAP_PENALTY * prevK + MATCH_BASE + bonus;
          row[j] = bestK;
        }
        anyMatch = true;
      }
    }

    if (!anyMatch) return null;
    prev = cur;
    rows.push(row);
  }

  let end = -1;
  let best = NEG;
  for (let j = 1; j <= m; j++) {
    if (prev[j] > best) {
      best = prev[j];
      end = j;
    }
  }
  if (end < 0 || !usable(best)) return null;

  const positions: number[] = [];
  let j = end;
  for (let i = n; i >= 1; i--) {
    positions.push(j - 1);
    j = rows[i][j];
    if (j < 0) break;
  }
  positions.reverse();

  // A query whose every character lands on a word start is an acronym /
  // camel-hump match (`AET` -> `AgentBridgeEventTest`). Gap penalties alone
  // cannot express that on a long identifier, so such a match is floored near
  // the top of the scale instead of being punished for the skipped letters.
  const startsWord = (index: number): boolean => {
    if (index <= 0) return true;
    const prev = text[index - 1];
    if (isSeparator(prev)) return true;
    return isUpper(text[index]) && !isUpper(prev);
  };
  const allHumps = positions.length === n && positions.every(startsWord);

  const normalized = Math.max(0, Math.min(1, best / (n * MAX_PER_CHAR)));
  return { score: allHumps ? Math.max(normalized, HUMP_MATCH_FLOOR) : normalized, positions };
}

/**
 * Convenience wrapper for ranking: score only, `0` when there is no match.
 */
export function fuzzyScore(query: string, text: string, options: FuzzyMatchOptions = {}): number {
  const match = fuzzyMatch(query, text, options);
  return match ? match.score : 0;
}
