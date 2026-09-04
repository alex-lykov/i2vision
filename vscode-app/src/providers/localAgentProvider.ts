import { getActiveModel, isThinkingEnabled } from '../configuration/modelConfig';
import { ProviderFactory } from './providerFactory';
import { LocalI2VisionAgent } from '../agents/localI2VisionAgent';

export class LocalAgentProvider {
  createAgent(): LocalI2VisionAgent {
    const model = getActiveModel();
    if (!model) throw new Error('No model configured');
    const provider = ProviderFactory.createProvider(model);
    const thinkingEnabled = isThinkingEnabled() && model.thinkingSupported;
    return new LocalI2VisionAgent(provider, model, thinkingEnabled);
  }
}