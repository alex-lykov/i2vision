import * as vscode from 'vscode';
import { ModelConfig } from '../configuration/modelConfig';
import { LLMProvider } from '../types/provider-types';
import { getProviderProfile } from './ProviderProfile';

export class ProviderFactory {
  private outputChannel?: vscode.OutputChannel;

  constructor(outputChannel?: vscode.OutputChannel) {
    this.outputChannel = outputChannel;
  }

  private log(message: string): void {
    if (this.outputChannel) {
      this.outputChannel.appendLine(`[ProviderFactory] ${message}`);
    }
  }

  /**
   * Create a provider instance based on model configuration
   */
  createProvider(model: ModelConfig): LLMProvider {
    // For now, return a stub - actual provider implementation would go here
    this.log(`Creating provider for ${model.provider}/${model.id}`);
    throw new Error(`Provider creation not implemented for ${model.provider}`);
  }

  /**
   * Resolve provider profile by model ID or provider name
   */
  resolveProfile(modelIdOrProvider: string) {
    const profile = getProviderProfile(modelIdOrProvider);
    this.log(`Resolved profile for ${modelIdOrProvider}: ${profile.id}`);
    return profile;
  }
}