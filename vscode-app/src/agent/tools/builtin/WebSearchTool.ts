/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import { ToolDefinition } from '../ToolTypes';

/**
 * web_search — display/metadata-only tool definition.
 *
 * Web search for providers like FreeDeepSeek is performed **server-side** by the
 * proxy when the `search` option is enabled (the request carries
 * `model: deepseek-*-search` + `search_enabled: true`). There is no discrete
 * client tool call that round-trips back, so this definition exists purely so
 * that:
 *   - the ToolRegistry exposes metadata (category icon 'search'),
 *   - ToolCardConfig `web_search` key resolves to a card in the agent tab,
 *   - synthetic search activity (emitted by the provider) can be rendered.
 *
 * IMPORTANT (T13): the handler IS reachable through the normal tool loop for
 * `proxy-sources` providers, because AgentBridge registers this tool
 * unconditionally. It must therefore never return a success-shaped string:
 * the model treated `Web search performed server-side…` as the search RESULT,
 * concluded "the tool returns no data", and looped until the misbehavior
 * reset. The handler now returns an explicit no-data marker so the model
 * stops immediately and answers from the provider's own search-backed text.
 * If a real client-side web search tool is added later, replace the handler.
 */
export const webSearchTool: ToolDefinition = {
  name: 'web_search',
  description:
    'Reserved for providers with a client-side search backend. Do NOT call this ' +
    'tool: on proxy/server-tool providers the search is performed server-side and ' +
    'no result comes back through this call. Never call it twice with the same query.',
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
  // Server-side search is performed by the provider when the `search` option is
  // enabled; there is no client-side round-trip. Returning a success-shaped
  // string here made the model treat "no data" as a real result and loop (T13).
  handler: async (args: Record<string, any>) => ({
    result:
      'NO_RESULTS: no client-side search backend is available for this provider. ' +
      'Search runs server-side when enabled — answer from the conversation; ' +
      'do not call web_search again.',
  }),
};

export const webSearchTools: ToolDefinition[] = [webSearchTool];
