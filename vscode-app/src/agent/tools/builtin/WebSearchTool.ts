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
 * The handler is a no-op: it never gets invoked through the normal tool loop.
 * If a real client-side web search tool is added later, replace the handler.
 */
export const webSearchTool: ToolDefinition = {
  name: 'web_search',
  description:
    'Performs a web search. When the selected provider supports server-side search ' +
    'the search runs on the proxy and the result lists any returned references. ' +
    'Call this only when up-to-date information from the web is required; never ' +
    'call it twice with the same query.',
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
  // Never runs via the tool loop — server-side search is surfaced synthetically.
  handler: async (args: Record<string, any>) => ({
    result: `Web search performed server-side${args?.query ? ` for: ${args.query}` : ''}`,
  }),
};

export const webSearchTools: ToolDefinition[] = [webSearchTool];
