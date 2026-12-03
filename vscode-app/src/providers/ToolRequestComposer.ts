/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * The ONE place that turns provider facts plus a turn's tools into the request
 * shape. Every consumer (`CLI.callLLM`, `AgentBridge.LLMAdapter`) reads the
 * result instead of re-deriving tool behaviour from a provider name or a second
 * switch. (`@anchor:tooling-descriptor`)
 *
 * Inputs are facts:
 *   - `tooling.functionChannel` — how function tools reach the model;
 *   - `tooling.wireToolShape`   — what `tools[]` may carry;
 *   - `search.executor`         — who runs a search;
 *   - `search.coexistWithFunctions` — whether both may share `tools[]`.
 *
 * Outputs are the request shape:
 *   - `bodyTools`     — exactly what goes into `tools` on the wire;
 *   - `promptCatalog` — tools that must be described in the prompt (prompt
 *                        channel only; a native provider gets `[]`);
 *   - `searchFlags`   — the search booleans / server-tool names to send.
 */

import type { LLMTool } from '../cliIntegration';
import {
  getProviderProfile,
  getSearchExecutor,
  getTooling,
  type ProviderProfile,
  type ProviderServerToolName,
} from './ProviderProfile';

/** A server-tool declaration in the documented Chat Completions wire shape. */
export interface ServerToolDeclaration {
  type: ProviderServerToolName;
  name: ProviderServerToolName;
}

export type WireTool = LLMTool | ServerToolDeclaration;

export interface ComposedSearchFlags {
  /** Mirrors the legacy boolean the proxy providers read. */
  search_enabled: boolean;
  /** Backend-agnostic "this is a search turn" marker. */
  search?: true;
  /** Server-tool names declared for this turn (`server` executor only). */
  serverTools?: string[];
}

export interface ComposedToolRequest {
  /** `tools[]` payload; `undefined` means the endpoint gets no `tools` field. */
  bodyTools?: WireTool[];
  /** Tools to describe in the prompt (prompt channel only). */
  promptCatalog: LLMTool[];
  /** True when the model emits calls through a native function channel. */
  nativeChannel: boolean;
  searchFlags: ComposedSearchFlags;
}

/** The documented declaration for a DeepSeek web tool. (`@anchor:search-capability`) */
export function serverToolDeclarations(profile: ProviderProfile): ServerToolDeclaration[] {
  const names = profile.capabilities?.search?.serverTools ?? [];
  return names.map((name) => ({ type: name, name }));
}

/**
 * Compose the tool request. Pure: it reads descriptors and the turn inputs and
 * never touches messages, history, or reasoning round-trips.
 * (`@anchor:tooling-descriptor`) (`@doc:README.md#providers`)
 */
export function composeToolRequest(
  profile: ProviderProfile,
  requestedTools: LLMTool[] | undefined,
  searchWanted: boolean,
  modelId?: string,
): ComposedToolRequest {
  const tooling = getTooling(profile, modelId);
  const executor = getSearchExecutor(profile);
  const tools = requestedTools ?? [];
  const nativeChannel =
    tooling.functionChannel === 'native' && tooling.wireToolShape === 'openai-functions';

  let bodyTools: WireTool[] | undefined;
  let promptCatalog: LLMTool[] = [];

  if (tooling.functionChannel === 'prompt') {
    // No `tools[]` on the wire: the catalog teaches the text-JSON protocol.
    promptCatalog = tools;
  } else if (nativeChannel) {
    bodyTools = [...tools];
  }
  // `functionChannel === 'none'` (or a native channel without a wire shape)
  // offers no tools at all; validation flags that profile at load.

  const searchFlags: ComposedSearchFlags = { search_enabled: false };

  switch (executor) {
    case 'server': {
      if (searchWanted && nativeChannel) {
        const declarations = serverToolDeclarations(profile);
        if (declarations.length > 0) {
          // The API allows functions and server tools in one `tools[]`; a
          // backend that forbids it gets the server tools only.
          bodyTools = profile.capabilities?.search?.coexistWithFunctions
            ? [...(bodyTools ?? []), ...declarations]
            : declarations;
          searchFlags.serverTools = declarations.map((declaration) => declaration.name);
        }
      }
      searchFlags.search_enabled = searchWanted;
      if (searchWanted) searchFlags.search = true;
      break;
    }
    case 'proxy': {
      searchFlags.search_enabled = searchWanted;
      if (searchWanted) searchFlags.search = true;
      break;
    }
    case 'client': {
      // `web_search` is a real function tool and therefore already part of
      // `requestedTools`/`promptCatalog` when the capability is offered.
      searchFlags.search_enabled = searchWanted;
      break;
    }
    default:
      searchFlags.search_enabled = false;
  }

  return {
    bodyTools: bodyTools && bodyTools.length > 0 ? bodyTools : undefined,
    promptCatalog,
    nativeChannel,
    searchFlags,
  };
}

/**
 * The generic `web_search` capability is a CLIENT tool: it is offered to the
 * model only when this provider's executor actually runs a search on the
 * client. Every other executor hides it. (`@anchor:search-capability`)
 */
export function isWebSearchUsable(profile: ProviderProfile): boolean {
  return getSearchExecutor(profile) === 'client';
}

/** Convenience overload for the common "profile id" call site. */
export function isWebSearchUsableForProvider(providerId: string): boolean {
  return isWebSearchUsable(getProviderProfile(providerId));
}
