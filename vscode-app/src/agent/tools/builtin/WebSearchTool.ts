/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import * as vscode from 'vscode';
import { ToolDefinition, ToolContext, SearchSource } from '../ToolTypes';
import { getSecret } from '../../../providers/ProviderCapabilityRegistry';

/**
 * web_search — client-side search tool for the Kilo provider.
 *
 * Offered to the model only when the provider profile's search executor is
 * `client` (set via resources/providers/kilo.yaml `providerCapabilities.search.executor`).
 * The backend is chosen by the provider profile's `providerCapabilities.search.provider`
 * field (falling back to `i2vision.webSearchProvider` setting):
 *   - `exa`      — Exa API (requires i2vision.webSearchApiKey)
 *   - `parallel` — Parallel API (requires i2vision.webSearchApiKey)
 *   - `kilo-exa` — routes through the Kilo gateway (no API key needed)
 *
 * Results are returned as plain text so the model can read them directly.
 */

const SEARCH_ENDPOINTS: Record<string, string> = {
  exa: 'https://api.exa.ai/search',
  parallel: 'https://api.parallel.ai/v1/search',
  'kilo-exa': 'https://ai-gateway.kilo.ai/api/v1/search',
};

async function fetchJson(url: string, init: RequestInit): Promise<any> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) throw new Error(`search backend HTTP ${res.status}`);
    return res.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function searchWeb(query: string, provider: string, apiKey: string | undefined, maxResults: number): Promise<SearchSource[]> {
  switch (provider) {
    case 'exa': {
      if (!apiKey) throw new Error('i2vision.webSearchApiKey is required for Exa web search');
      const data = await fetchJson(SEARCH_ENDPOINTS.exa, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify({ query, num_results: maxResults }),
      });
      return (data.results ?? []).map((r: any) => ({ title: r.title, url: r.url, snippet: r.text }));
    }
    case 'parallel': {
      if (!apiKey) throw new Error('i2vision.webSearchApiKey is required for Parallel web search');
      const data = await fetchJson(SEARCH_ENDPOINTS.parallel, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ query, num_results: maxResults }),
      });
      return (data.results ?? []).map((r: any) => ({ title: r.title, url: r.url, snippet: r.snippet }));
    }
    case 'kilo-exa': {
      const data = await fetchJson(SEARCH_ENDPOINTS['kilo-exa'], {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, num_results: maxResults }),
      });
      return (data.results ?? []).map((r: any) => ({ title: r.title, url: r.url, snippet: r.text }));
    }
    default:
      throw new Error(`Unknown web search provider: ${provider}`);
  }
}

function formatForModel(results: SearchSource[]): string {
  if (!results.length) return 'No web results found.';
  return results.map((r, i) => `${i + 1}. ${r.title || '(no title)'}\n${r.url || ''}\n${r.snippet || ''}`).join('\n\n');
}

function getWebSearchProvider(context: ToolContext): string {
  // Priority: provider profile > settings > default
  const profileProvider = context.providerProfile?.capabilities?.search?.provider;
  if (profileProvider) return profileProvider;

  const config = vscode.workspace.getConfiguration('i2vision');
  return (config.get('webSearchProvider') || 'exa') as string;
}

function getWebSearchApiKey(context: ToolContext): string | undefined {
  // Priority: provider profile (from secrets.yaml merge or YAML overlay) >
  // common secrets.yaml path > global settings
  const profileKey = context.providerProfile?.capabilities?.search?.apiKey;
  if (profileKey) return profileKey;

  const provider = context.providerProfile?.id;
  if (provider) {
    const secretKey = getSecret(`${provider}.search.apiKey`) as string | undefined;
    if (secretKey) return secretKey;
  }

  const config = vscode.workspace.getConfiguration('i2vision');
  return config.get('webSearchApiKey') as string | undefined;
}

function getWebSearchMaxResults(): number {
  const config = vscode.workspace.getConfiguration('i2vision');
  return (config.get('webSearchMaxResults') || 10) as number;
}

export const webSearchTool: ToolDefinition = {
  name: 'web_search',
  description:
    'Search the web for current information. Returns a numbered list of results with title, URL and snippet. ' +
    'Use this when the user asks about recent events, facts you may not know, or anything requiring up-to-date knowledge. ' +
    'Do not call it twice with the same query.',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'The search query.',
      },
    },
    required: ['query'],
  },
  category: 'search',
  isReadOnly: true,
  handler: async (args: Record<string, any>, context: ToolContext) => {
    const provider = getWebSearchProvider(context);
    const apiKey = getWebSearchApiKey(context);
    const maxResults = getWebSearchMaxResults();

    let results: SearchSource[];
    try {
      results = await searchWeb(args.query, provider, apiKey, maxResults);
    } catch (err: any) {
      context.log?.(`web_search failed: ${err?.message || err}`);
      return { result: `Web search failed: ${err?.message || String(err)}`, sources: [] };
    }

    return { result: formatForModel(results), sources: results };
  },
};

export const webSearchTools: ToolDefinition[] = [webSearchTool];
