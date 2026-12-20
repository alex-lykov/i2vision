/**
 * Tests for ProviderFactory
 *
 * `createProvider` takes a `ModelConfig` and dispatches on `model.provider`;
 * unknown providers throw instead of silently falling back. Model ids are NOT
 * used for routing — proxy ids such as `deepseek-chat` belong to the
 * free-deepseek / 3dllm proxy scheme and must stay there. (`@anchor:deepseek-official-routing`)
 *
 * `ProviderFactory` imports `vscode` at module load; it is stubbed because the
 * settings lookups behind it are wrapped in try/catch.
 */

jest.mock('vscode', () => ({
  extensions: { getExtension: () => undefined },
  workspace: { getConfiguration: () => ({ get: (_k: string, d?: any) => d }) },
}), { virtual: true });

import { ProviderFactory } from '../ProviderFactory';
import { OllamaProvider } from '../ollama/OllamaProvider';
import { DeepSeekProvider } from '../deepseek/DeepSeekProvider';
import { ThreeDLlmProvider } from '../3dllm/ThreeDLlmProvider';
import { FreeDeepSeekProvider } from '../3dllm/FreeDeepSeekProvider';
import { MistralProvider } from '../mistral/MistralProvider';
import { getProviderProfile, getSearchExecutor, getTooling, validateProviderProfiles } from '../ProviderProfile';
import {
  DEEPSEEK_DEFAULT_MODEL,
  DEEPSEEK_MAX_CONTEXT_LENGTH,
  resolveDeepSeekSelection,
  normalizeDeepSeekBaseUrl,
  clampDeepSeekMaxTokens,
} from '../deepseek/DeepSeekModels';

const model = (provider: string, id: string, options: Record<string, unknown> = {}) => ({
  id,
  provider,
  thinkingSupported: true,
  thinkingMode: 'model' as const,
  options,
});

describe('ProviderFactory', () => {
  let providerFactory: ProviderFactory;

  beforeEach(() => {
    providerFactory = new ProviderFactory();
    delete process.env['DEEPSEEK_API_KEY'];
  });

  describe('createProvider', () => {
    it('should create Ollama provider for the ollama provider id', () => {
      ['llama3.2:3b', 'codellama:latest', 'mistral:7b'].forEach(id => {
        const provider = providerFactory.createProvider(model('ollama', id) as any);
        expect(provider).toBeInstanceOf(OllamaProvider);
        expect(provider.getProviderName()).toBe('Ollama');
      });
    });

    it('should create Mistral provider for the mistral provider id', () => {
      const provider = providerFactory.createProvider(model('mistral', 'mistral-large') as any);
      expect(provider).toBeInstanceOf(MistralProvider);
      expect(provider.getProviderName()).toBe('Mistral');
    });

    it('should create DeepSeek provider for the official DeepSeek API', () => {
      // Only the two live ids are real models; the key comes from the model
      // options or `deepseek.apiKey`. (`@anchor:provider-config-resolution`)
      ['deepseek-flash', 'deepseek-v4-pro'].forEach(id => {
        const provider = providerFactory.createProvider(
          model('deepseek', id, { apiKey: 'test-key' }) as any,
        );
        expect(provider).toBeInstanceOf(DeepSeekProvider);
        expect(provider.getProviderName()).toBe('DeepSeek');
        expect(provider.getCapabilities().nativeToolCalls).toBe(true);
        expect(provider.getCapabilities().maxContextLength).toBe(DEEPSEEK_MAX_CONTEXT_LENGTH);
      });
    });

    it('should reject the official DeepSeek provider without an API key', () => {
      expect(() => {
        providerFactory.createProvider(model('deepseek', 'deepseek-flash') as any);
      }).toThrow('DeepSeek API key is required');
    });

    it('should read the DeepSeek key from the environment', () => {
      process.env['DEEPSEEK_API_KEY'] = 'env-key';
      try {
        const provider = providerFactory.createProvider(model('deepseek', 'deepseek-flash') as any);
        expect(provider).toBeInstanceOf(DeepSeekProvider);
      } finally {
        delete process.env['DEEPSEEK_API_KEY'];
      }
    });

    it('should keep proxy ids on the free-deepseek provider', () => {
      // deepseek-chat / deepseek-reasoner / *-search are proxy ids of the
      // free-deepseek scheme and must never resolve to the official API.
      // (`@anchor:proxy-scheme-boundary`)
      const provider = providerFactory.createProvider(
        model('free-deepseek', 'deepseek-chat', { baseUrl: 'http://localhost:9655' }) as any,
      );
      expect(provider).toBeInstanceOf(FreeDeepSeekProvider);
    });

    it('AC1: offers the single logical model the proxy serves', () => {
      // Since the Sep-2026 web unification the proxy serves ONE model and takes
      // thinking / search as request options, so the picker must not re-expose
      // the 3dllm alias axis (`deepseek-chat`, `deepseek-v4-pro`).
      // (`@anchor:free-deepseek-real-model`)
      const profile = getProviderProfile('free-deepseek');
      expect(profile.models).toEqual(['deepseek-v4.1-flash']);
      expect(profile.defaultModel).toBe('deepseek-v4.1-flash');
      // AC4: every former proxy id is still accepted from a stored config and
      // migrated on load, never offered as a model.
      for (const legacy of [
        'deepseek-chat', 'deepseek-reasoner', 'deepseek-chat-search',
        'deepseek-reasoner-search', 'deepseek-expert', 'deepseek-v4-pro',
      ]) {
        expect(profile.staleModelAliases?.[legacy]).toBe('deepseek-v4.1-flash');
      }
    });

    it('parses the free-deepseek YAML as the free-deepseek provider', () => {
      // The YAML's `model.id: deepseek-v4.1-flash` must still land on the proxy
      // provider, not on the official API. (`@anchor:free-deepseek-real-model`)
      const provider = providerFactory.createProvider(
        model('free-deepseek', 'deepseek-v4.1-flash', { baseUrl: 'http://localhost:9655' }) as any,
      );
      expect(provider).toBeInstanceOf(FreeDeepSeekProvider);
    });

    it('should create 3D LLM provider for the 3dllm provider id', () => {
      const provider = providerFactory.createProvider(
        model('3dllm', 'deepseek-web-v3', { baseUrl: 'http://localhost:9655' }) as any,
      );
      expect(provider).toBeInstanceOf(ThreeDLlmProvider);
      expect(provider.getProviderName()).toBe('3D LLM');
    });

    it('should throw for an unknown provider id', () => {
      expect(() => {
        providerFactory.createProvider(model('some-random-name', 'custom:model') as any);
      }).toThrow(/unknown provider/);
    });
  });

  describe('resolveProfile', () => {
    it('should resolve a real profile for deepseek instead of the ollama fallback', () => {
      const profile = providerFactory.resolveProfile('deepseek');
      expect(profile.id).toBe('deepseek');
      expect(profile.defaultModel).toBe(DEEPSEEK_DEFAULT_MODEL);
      expect(profile.maxContextLength).toBe(DEEPSEEK_MAX_CONTEXT_LENGTH);
      // One descriptor owns both facts; there is no second switch to disagree.
      expect(getTooling(profile)).toEqual({
        functionChannel: 'native',
        wireToolShape: 'openai-functions',
      });
    });

    it('AC7: every profile is internally consistent', () => {
      // Validation runs at module load; this pins the matrix so an inconsistent
      // descriptor fails a test instead of degrading mid-turn.
      expect(validateProviderProfiles()).toEqual([]);
      for (const provider of ['mistral', 'ollama', 'deepseek', 'free-deepseek', '3dllm', 'inception', 'openai']) {
        const profile = getProviderProfile(provider);
        const tooling = getTooling(profile);
        expect(tooling.functionChannel === 'native').toBe(tooling.wireToolShape === 'openai-functions');
        if (getSearchExecutor(profile) === 'server') {
          expect(profile.capabilities?.search?.serverTools?.length).toBeGreaterThan(0);
        }
      }
    });

    it('should not rewrite proxy ids through the deepseek profile aliases', () => {
      const profile = getProviderProfile('deepseek');
      const aliases = Object.keys(profile.staleModelAliases || {});
      expect(aliases).not.toContain('deepseek-chat');
      expect(aliases).not.toContain('deepseek-reasoner');
      expect(aliases).toContain('deepseek-v4-flash');
    });
  });

  describe('DeepSeek model + option resolution', () => {
    it('should map both live ids to themselves', () => {
      expect(resolveDeepSeekSelection('deepseek-flash').model).toBe('deepseek-flash');
      expect(resolveDeepSeekSelection('deepseek-v4-pro').model).toBe('deepseek-v4-pro');
    });

    it('should normalise retired ids onto deepseek-flash', () => {
      expect(resolveDeepSeekSelection('deepseek-v4-flash').model).toBe('deepseek-flash');
      expect(resolveDeepSeekSelection('deepseek-v4-flash-vision-exp').model).toBe('deepseek-flash');
    });

    it('should never enable vision on deepseek-v4-pro', () => {
      const selection = resolveDeepSeekSelection('deepseek-v4-pro', { vision: true, thinking: true });
      expect(selection.vision).toBe(false);
      expect(selection.thinking).toBe(true);
    });

    it('should treat reasoningEffort "none" as thinking disabled', () => {
      const selection = resolveDeepSeekSelection('deepseek-flash', { reasoningEffort: 'none' });
      expect(selection.thinking).toBe(false);
    });

    it('should strip a trailing slash and /v1 from the base URL', () => {
      expect(normalizeDeepSeekBaseUrl('https://api.deepseek.com/')).toBe('https://api.deepseek.com');
      expect(normalizeDeepSeekBaseUrl('https://api.deepseek.com/v1')).toBe('https://api.deepseek.com');
    });

    it('should clamp max_tokens into the documented 1..393216 range', () => {
      expect(clampDeepSeekMaxTokens(0, 8192)).toBe(8192);
      expect(clampDeepSeekMaxTokens(1_000_000, 8192)).toBe(393216);
      expect(clampDeepSeekMaxTokens(4096, 8192)).toBe(4096);
    });
  });
});
