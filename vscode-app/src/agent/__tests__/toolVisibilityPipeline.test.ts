/**
 * Tool visibility pipeline: `AgentBridge.getTools()` must apply the provider
 * gate (`isToolUsable`) and the layer filter on **every** branch.
 *
 * The state-dependent branches (`fix_only`, `read_only`, `action_only`) used to
 * return registry lists directly, bypassing both gates — so a state that picks
 * one of them could hand the model a tool the provider cannot execute or the
 * layer must not use. Every branch now narrows the already-filtered `allTools`.
 * (`@anchor:tool-visibility-pipeline`)
 */

jest.mock('vscode', () => {
  const noop = () => undefined;
  const recursive: any = new Proxy(function () {}, {
    get: (_t, prop) => (prop === 'then' ? undefined : recursive),
    apply: () => recursive,
    construct: () => recursive,
  });
  return new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === 'workspace') {
          return {
            workspaceFolders: [],
            getConfiguration: () => ({ get: (_k: string, d?: any) => d }),
            onDidChangeWorkspaceFolders: () => ({ dispose: noop }),
          };
        }
        if (prop === 'window') {
          return { showErrorMessage: noop, showInformationMessage: noop };
        }
        if (prop === 'EventEmitter') {
          return class {
            event = () => ({ dispose: noop });
            fire = noop;
            dispose = noop;
          };
        }
        return recursive;
      },
    },
  );
}, { virtual: true });

jest.mock('../../vscode', () => require('vscode'), { virtual: true });

import { AgentBridge } from '../AgentBridge';
import { PROVIDER_PROFILES } from '../../providers/ProviderProfile';
import { providerCapabilityRegistry } from '../../providers/ProviderCapabilityRegistry';

type ToolFilter = 'all' | 'fix_only' | 'read_only' | 'action_only';

function tool(name: string): any {
  return { type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } };
}

/** The four tools every branch can see, plus `web_search` (client-only). */
const REGISTRY_TOOLS = [
  tool('read_file'),
  tool('apply_edits'),
  tool('write_file'),
  tool('smart_search'),
  tool('web_search'),
];

const LAYER_TOOLS = REGISTRY_TOOLS.filter((t) => t.function.name !== 'write_file');

const prot: any = AgentBridge.prototype;

/**
 * A `this` that provides only what `getTools()` touches. `isToolUsable` and
 * `getToolFilterForState` are the real prototype methods, so the provider gate
 * under test is the shipped one.
 */
function fakeThis(provider = 'deepseek', id?: string) {
  return {
    config: { model: { provider, id } },
    stateMachine: { state: 'IDLE', getToolFilter: () => undefined },
    currentLayer: 'code',
    _forceActionMode: false,
    log: jest.fn(),
    getToolFilterForState: prot.getToolFilterForState,
    isToolUsable: prot.isToolUsable,
    toolRegistry: {
      getLLMTools: jest.fn(() => LAYER_TOOLS),
      getReadOnlyTools: jest.fn(() => [tool('read_file'), tool('smart_search'), tool('web_search')]),
      // Any direct lookup would bypass the gates; fail loudly if a branch uses it.
      getLLMToolsByName: jest.fn(() => {
        throw new Error('getLLMToolsByName bypasses the visibility pipeline');
      }),
    },
  };
}

function names(tools: any[]): string[] {
  return tools.map((t) => t.function.name).sort();
}

function getTools(self: any, filter: ToolFilter): any[] {
  return prot.getTools.call(self, undefined, filter);
}

describe('getTools applies isToolUsable + the layer filter on every branch', () => {
  it('AC7: read_only drops web_search and stays inside the layer-eligible set', () => {
    const self = fakeThis();
    expect(names(getTools(self, 'read_only'))).toEqual(['read_file', 'smart_search']);
    // The layer filter ran: `write_file` is not in the layer list at all.
    expect(names(getTools(self, 'read_only'))).not.toContain('write_file');
  });

  it('AC7: fix_only narrows the filtered set instead of asking the registry again', () => {
    const self = fakeThis();
    const result = getTools(self, 'fix_only');
    // `write_file` is layer-filtered out before the branch runs, so it cannot
    // reappear here even though it is part of the fix-only name list.
    expect(names(result)).toEqual(['apply_edits', 'read_file']);
    expect(self.toolRegistry.getLLMToolsByName).not.toHaveBeenCalled();
    // `web_search` is in the registry but gated out for this provider.
    expect(names(result)).not.toContain('web_search');
    // `smart_search` is not part of the fix-only set, so it is absent too.
    expect(names(result)).not.toContain('smart_search');
  });

  it('AC7: action_only narrows the filtered set too', () => {
    const self = fakeThis();
    const result = getTools(self, 'action_only');
    expect(names(result)).toEqual(['apply_edits', 'read_file', 'smart_search']);
    expect(self.toolRegistry.getLLMToolsByName).not.toHaveBeenCalled();
  });

  it('AC7/AC6: web_search visibility follows the search executor descriptor', () => {
    const original = PROVIDER_PROFILES.ollama.capabilities?.search;
    try {
      // Server-executor profile: hidden.
      expect(names(getTools(fakeThis('deepseek'), 'all'))).not.toContain('web_search');
      // Client-executor profile: the very same registry entry is offered.
      if (!PROVIDER_PROFILES.ollama.capabilities) PROVIDER_PROFILES.ollama.capabilities = {};
      PROVIDER_PROFILES.ollama.capabilities.search = { executor: 'client' };
      expect(names(getTools(fakeThis('ollama'), 'all'))).toContain('web_search');
      // ...and it stays visible through the read_only branch as well.
      expect(names(getTools(fakeThis('ollama'), 'read_only'))).toContain('web_search');
    } finally {
      if (PROVIDER_PROFILES.ollama.capabilities) {
        if (original) PROVIDER_PROFILES.ollama.capabilities.search = original;
        else delete PROVIDER_PROFILES.ollama.capabilities.search;
      }
    }
  });

  it('experimental_supported_tools allowlist drops unlisted tools (YAML overlay)', () => {
    providerCapabilityRegistry.set('openai', {
      capabilities: {
        custom: {
          tools: {
            'Atria-Dawn': { mode: 'allowlist', tools: ['read_file'] },
          },
        },
      },
    });
    try {
      const self = fakeThis('openai', 'Atria-Dawn');
      // Only `read_file` survives the allow-list (web_search is also gated out
      // for the openai provider's `none` search executor).
      expect(names(getTools(self, 'all'))).toEqual(['read_file']);
    } finally {
      providerCapabilityRegistry.clear();
    }
  });

  it('experimental_supported_tools mode:none hides every tool', () => {
    providerCapabilityRegistry.set('openai', {
      capabilities: { custom: { tools: { 'Atria-Dawn': { mode: 'none' } } } },
    });
    try {
      const self = fakeThis('openai', 'Atria-Dawn');
      expect(names(getTools(self, 'all'))).toEqual([]);
    } finally {
      providerCapabilityRegistry.clear();
    }
  });

  it('user toggle experimentalToolsEnabled=false disables the allow-list', () => {
    providerCapabilityRegistry.set('openai', {
      capabilities: {
        custom: {
          tools: { 'Atria-Dawn': { mode: 'allowlist', tools: ['read_file'] } },
        },
      },
    });
    try {
      const self: any = fakeThis('openai', 'Atria-Dawn');
      self.config.model.experimentalToolsEnabled = false;
      // Enforcement off: every layer tool is offered again (web_search still
      // gated out for the openai provider's `none` search executor; write_file
      // is layer-filtered out of LAYER_TOOLS).
      expect(names(getTools(self, 'all'))).toEqual(['apply_edits', 'read_file', 'smart_search']);
    } finally {
      providerCapabilityRegistry.clear();
    }
  });
});
