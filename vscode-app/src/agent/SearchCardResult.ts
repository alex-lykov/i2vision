/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * How a `web_search` result is turned into search-card rows.
 *
 * Two shapes reach the card:
 *  - synthetic server-side cards — an array of `{title,url,snippet}` (or
 *    `{sources:[…]}`) built by `AgentBridge`;
 *  - the client tool's plain-text result — `NO_RESULTS: …` when no client-side
 *    backend exists.
 *
 * "Searched and found nothing" and "search is not available" are different
 * outcomes and must not render alike: before this module the text result went
 * through `JSON.parse`, threw, and the card claimed "No sources returned" with
 * a success tick. `resources/agent-tab.html` mirrors these rules inline.
 * (`@anchor:search-card-result`)
 */

export interface SearchCardSource {
  title?: string;
  url?: string;
  snippet?: string;
}

export type SearchCardOutcome = 'sources' | 'empty' | 'unavailable';

export interface SearchCardResult {
  outcome: SearchCardOutcome;
  sources: SearchCardSource[];
}

/** Marker the client `web_search` handler returns when there is no backend. */
export const NO_RESULTS_MARKER = 'NO_RESULTS';

/**
 * Parse a tool result into card rows. Never throws: malformed payloads fall
 * back to `empty`, and the `NO_RESULTS` marker yields `unavailable`.
 */
export function parseSearchCardResult(result: unknown): SearchCardResult {
  let sources: SearchCardSource[] = [];
  let text: string | null = null;

  if (typeof result === 'string') {
    const trimmed = result.trim();
    text = trimmed;
    // Only JSON-looking payloads are parsed; a plain sentence is not a list.
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        sources = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.sources) ? parsed.sources : []);
      } catch {
        sources = [];
      }
    }
  } else if (Array.isArray(result)) {
    sources = result;
  } else if (result && Array.isArray((result as any).sources)) {
    sources = (result as any).sources;
  }

  const cleaned = sources.filter((s): s is SearchCardSource => !!s && typeof s === 'object');
  if (cleaned.length > 0) return { outcome: 'sources', sources: cleaned };
  if (text && text.slice(0, NO_RESULTS_MARKER.length).toUpperCase() === NO_RESULTS_MARKER) {
    return { outcome: 'unavailable', sources: [] };
  }
  return { outcome: 'empty', sources: [] };
}
